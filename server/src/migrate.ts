import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type pg from 'pg'

const MIGRATION_LOCK_KEY = 839

export async function runMigrations(pool: pg.Pool, directory = new URL('../migrations/', import.meta.url)) {
  const files = (await readdir(directory)).filter((name) => /^\d+_.*\.sql$/.test(name)).sort()
  const client = await pool.connect()
  let locked = false
  try {
    await client.query('SET statement_timeout = 0')
    await client.query('SELECT pg_advisory_lock($1, 0)', [MIGRATION_LOCK_KEY])
    locked = true
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT NOW()
      )
    `)
    const { rows } = await client.query<{ version: string; checksum: string }>(
      'SELECT version, checksum FROM schema_migrations',
    )
    const applied = new Map(rows.map((row) => [row.version, row.checksum]))
    const executed: string[] = []

    for (const file of files) {
      const sql = await readFile(new URL(file, directory), 'utf8')
      const checksum = createHash('sha256').update(sql).digest('hex')
      const recorded = applied.get(file)
      if (recorded) {
        if (recorded !== checksum) {
          throw new Error(`迁移脚本校验和不一致：${file}（已执行过，不应直接修改历史迁移）`)
        }
        continue
      }

      const concurrent = /\bCONCURRENTLY\b/i.test(sql) || /^--\s*no-transaction\b/i.test(sql)
      if (concurrent) {
        await client.query(sql)
        await client.query(
          'INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2) ON CONFLICT (version) DO NOTHING',
          [file, checksum],
        )
      } else {
        await client.query('BEGIN')
        try {
          await client.query(sql)
          await client.query(
            'INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)',
            [file, checksum],
          )
          await client.query('COMMIT')
        } catch (error) {
          await client.query('ROLLBACK').catch(() => {})
          throw error
        }
      }
      executed.push(file)
    }
    return executed
  } finally {
    if (locked) await client.query('SELECT pg_advisory_unlock($1, 0)', [MIGRATION_LOCK_KEY]).catch(() => {})
    client.release(true)
  }
}

const isEntrypoint = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isEntrypoint) {
  const { db } = await import('./db.ts')
  try {
    const applied = await runMigrations(db)
    console.log(applied.length ? `问道武林数据库已就绪（新执行 ${applied.length} 份迁移）` : '问道武林数据库已是最新')
  } finally {
    await db.end()
  }
}
