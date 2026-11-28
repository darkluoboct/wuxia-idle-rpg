import { setTimeout as delay } from 'node:timers/promises'
import pg, { type PoolClient } from 'pg'

const connectionString = process.env.DATABASE_URL
if (!connectionString) throw new Error('请先设置 DATABASE_URL')

function envInt(name: string, fallback: number, min: number, max: number) {
  const raw = process.env[name]
  if (!raw) return fallback
  const value = Number(raw)
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback
}

export const db = new pg.Pool({
  connectionString,
  max: envInt('PG_POOL_MAX', 25, 2, 200),
  connectionTimeoutMillis: envInt('PG_CONNECT_TIMEOUT_MS', 5_000, 500, 60_000),
  idleTimeoutMillis: envInt('PG_IDLE_TIMEOUT_MS', 30_000, 1_000, 300_000),
  statement_timeout: envInt('PG_STATEMENT_TIMEOUT_MS', 15_000, 1_000, 300_000),
  lock_timeout: envInt('PG_LOCK_TIMEOUT_MS', 5_000, 500, 60_000),
})

export function pgPoolStats() {
  return { total: db.totalCount, idle: db.idleCount, waiting: db.waitingCount }
}

const DEADLOCK_MAX_RETRIES = 3

function isDeadlock(error: unknown) {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === '40P01'
}

export async function transaction<T>(run: (client: PoolClient) => Promise<T>, readOnly = false): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const client = await db.connect()
    let destroy = false
    try {
      await client.query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN')
      const value = await run(client)
      await client.query('COMMIT')
      return value
    } catch (error) {
      try {
        await client.query('ROLLBACK')
      } catch {
        destroy = true
      }
      if (!readOnly && isDeadlock(error) && attempt < DEADLOCK_MAX_RETRIES - 1) {
        await delay(15 + Math.floor(Math.random() * 30))
        continue
      }
      throw error
    } finally {
      client.release(destroy)
    }
  }
}

export const withTx = transaction

export async function serverTime(client: PoolClient) {
  const { rows } = await client.query<{ ms: string }>(
    'SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS ms',
  )
  return Number(rows[0].ms)
}
