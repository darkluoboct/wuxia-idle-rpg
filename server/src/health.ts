import type { FastifyInstance } from 'fastify'
import type pg from 'pg'

export function registerHealth(app: FastifyInstance, pool: pg.Pool, isClosing: () => boolean) {
  app.get('/healthz', async () => ({
    ok: true,
    uptime: Math.floor(process.uptime()),
  }))

  app.get('/readyz', async (_request, reply) => {
    if (isClosing()) {
      return reply.code(503).send({ ok: false, status: 'closing' })
    }
    try {
      await pool.query('SELECT 1')
      return {
        ok: true,
        db: 'up',
        pool: { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount },
      }
    } catch {
      return reply.code(503).send({ ok: false, db: 'down' })
    }
  })
}
