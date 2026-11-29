import Fastify, { type FastifyError } from 'fastify'
import cookie from '@fastify/cookie'
import rateLimit from '@fastify/rate-limit'
import websocket from '@fastify/websocket'
import { registerAdmin } from './admin.ts'
import { registerAuth } from './auth.ts'
import { registerChat } from './chat.ts'
import { CHAT_RULES } from '../../shared/chat.ts'
import { huashanDay } from '../../shared/huashan.ts'
import { db } from './db.ts'
import { registerGame } from './game.ts'
import { registerHealth } from './health.ts'
import { GameError, TRUST_PROXY } from './http.ts'
import { registerRaidLobby } from './raidLobby.ts'
import { freshRateBoosts } from './rates.ts'
import { registerRooms } from './rooms.ts'

const isProduction = process.env.NODE_ENV === 'production'
const databaseUrl = process.env.DATABASE_URL?.trim()
const rawOrigin = process.env.APP_ORIGIN?.trim()
if (!databaseUrl || (isProduction && !rawOrigin)) {
  const missing = [!databaseUrl && 'DATABASE_URL', isProduction && !rawOrigin && 'APP_ORIGIN'].filter(Boolean)
  console.error(`启动失败：缺少必需环境变量 ${missing.join(', ')}`)
  process.exit(1)
}

let origin: URL
try {
  origin = new URL(rawOrigin || 'http://localhost:5173')
  if (origin.protocol !== 'http:' && origin.protocol !== 'https:') {
    throw new Error('仅支持 http 或 https 协议')
  }
} catch (error) {
  console.error(`启动失败：APP_ORIGIN 无效（${error instanceof Error ? error.message : String(error)}）`)
  process.exit(1)
}

const host = process.env.HOST?.trim() || '127.0.0.1'
const port = Number(process.env.PORT || 8080)
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`启动失败：PORT 无效（${process.env.PORT}）`)
  process.exit(1)
}

const app = Fastify({ logger: true, bodyLimit: 16_384, trustProxy: TRUST_PROXY })
if (isProduction && origin.protocol !== 'https:') {
  app.log.warn({ appOrigin: origin.origin }, '生产环境建议使用 https 协议的 APP_ORIGIN，否则登录 Cookie 不会启用 Secure 属性')
}
await app.register(cookie)
const rateLimitDisabled = process.env.DISABLE_RATE_LIMIT === '1'
const rateLimitMax = Number(process.env.RATE_LIMIT_MAX) > 0 ? Number(process.env.RATE_LIMIT_MAX) : 120
await app.register(rateLimit, {
  global: !rateLimitDisabled,
  max: rateLimitMax,
  timeWindow: '1 minute',
  allowList: (request) => request.url === '/healthz' || request.url === '/readyz',
})
await app.register(websocket, { options: { maxPayload: 4_096 } })

let closing = false

app.addHook('onRequest', async (request, reply) => {
  reply.header('Cache-Control', 'no-store')
  reply.header('X-Content-Type-Options', 'nosniff')
  reply.header('X-Frame-Options', 'DENY')
  reply.header('Referrer-Policy', 'same-origin')
  if ((request.method !== 'GET' || request.headers.upgrade?.toLowerCase() === 'websocket') && request.headers.origin !== origin.origin) {
    throw new GameError(403, 'ORIGIN_NOT_ALLOWED', '请从游戏页面连接江湖')
  }
})

app.setErrorHandler<FastifyError>((error, _request, reply) => {
  if (error instanceof GameError) return reply.code(error.statusCode).send({ code: error.code, message: error.message })
  if (typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500) {
    const message = error.statusCode === 429 ? '稍等一会儿再试' : '提交的内容有误'
    return reply.code(error.statusCode).send({ code: error.code ?? 'INVALID_REQUEST', message })
  }
  app.log.error(error)
  return reply.code(500).send({ code: 'SERVER_ERROR', message: '江湖暂时连不上，请稍后再试' })
})

registerHealth(app, db, () => closing)
const rooms = registerRooms(app)
const raid = registerRaidLobby(app, rooms)
registerAuth(app, origin.protocol === 'https:', rooms.closeSession)
registerGame(app, rooms, raid)
registerChat(app, rooms)
registerAdmin(app, rooms, origin.protocol === 'https:')
db.on('error', (error) => app.log.error(error))

// 报表的在线人数：每 5 分钟留一个点，保留 35 天
const onlineSampler = setInterval(() => {
  const now = Date.now()
  db.query('INSERT INTO online_samples (at, online) VALUES ($1, $2) ON CONFLICT DO NOTHING', [now, rooms.onlineCount()])
    .then(() => db.query('DELETE FROM online_samples WHERE at < $1', [now - 35 * 86_400_000]))
    .catch((error) => app.log.error(error))
}, 5 * 60_000)
onlineSampler.unref()

// 聊天留档 180 天、删除的角色转存 30 天、幂等回执留 30 天、过期会话与旧冷却记录，每 6 小时清理一次
const maintenancePruner = setInterval(() => {
  const now = Date.now()
  db.query('DELETE FROM chat_messages WHERE created_at < $1', [now - CHAT_RULES.retentionDays * 86_400_000])
    .then(() => db.query('DELETE FROM deleted_players WHERE purge_after < $1', [now]))
    .then(() => db.query("DELETE FROM player_actions WHERE created_at < NOW() - INTERVAL '30 days'"))
    .then(() => db.query("DELETE FROM admin_actions WHERE created_at < NOW() - INTERVAL '30 days'"))
    .then(() => db.query('DELETE FROM sessions WHERE expires_at < NOW()'))
    .then(() => db.query('DELETE FROM admin_sessions WHERE expires_at < NOW()'))
    .then(() => db.query('DELETE FROM player_activity_limits WHERE day < $1', [huashanDay(now) - 7]))
    .then(() => db.query('DELETE FROM player_match_cooldowns WHERE last_at < $1', [now - 86_400_000]))
    .catch((error) => app.log.error(error))
}, 6 * 3_600_000)
maintenancePruner.unref()

app.addHook('preClose', async () => {
  closing = true
})
app.addHook('onClose', async () => {
  clearInterval(onlineSampler)
  clearInterval(maintenancePruner)
  await db.end()
})

let shuttingDown = false
async function shutdown(signal: string) {
  if (shuttingDown) return
  shuttingDown = true
  closing = true
  app.log.info({ signal }, 'starting graceful shutdown')
  const forceTimer = setTimeout(() => {
    app.log.error('graceful shutdown timed out, forcing exit')
    process.exit(1)
  }, Number(process.env.SHUTDOWN_TIMEOUT_MS) || 15_000)
  forceTimer.unref()
  try {
    await app.close()
  } catch (error) {
    app.log.error(error, 'error during shutdown')
    process.exitCode = 1
  } finally {
    clearTimeout(forceTimer)
  }
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void shutdown(signal))
}
process.on('unhandledRejection', (reason) => {
  app.log.error({ err: reason }, 'unhandledRejection')
})
process.on('uncaughtException', (error) => {
  app.log.fatal({ err: error }, 'uncaughtException')
  void shutdown('uncaughtException')
})

try {
  await db.query('SELECT co_cultivation_id, shaoshi_clears, chongyang_clears, juxian_clears FROM players LIMIT 0')
  await db.query('SELECT chapter FROM chapter_one_statue LIMIT 0')
  await db.query('SELECT 1 FROM sect_contest_entries, sect_contest_results LIMIT 0')
  await db.query('SELECT closed_war FROM xiangyang_settlement LIMIT 0')
  await db.query('SELECT 1 FROM admin_accounts, mails, mail_claims, announcements LIMIT 0')
  await db.query('SELECT 1 FROM rate_boosts, shop_goods, shop_purchases, player_activity_days, online_samples LIMIT 0')
  await db.query('SELECT 1 FROM chat_messages, chat_blocks, chat_banned_words, deleted_players LIMIT 0')
  await db.query('SELECT created_at FROM player_actions LIMIT 0')
  await db.query('SELECT 1 FROM admin_actions, player_activity_limits, player_match_cooldowns LIMIT 0')
  await freshRateBoosts()
  await app.listen({ host, port })
} catch (error) {
  app.log.error(error)
  await app.close()
  process.exitCode = 1
}
