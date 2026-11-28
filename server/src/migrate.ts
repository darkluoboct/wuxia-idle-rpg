import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type pg from 'pg'

const MIGRATION_LOCK_KEY = 839

/** 按顶层分号拆分多条 SQL 语句（用于 CONCURRENTLY / no-transaction 迁移，避免 PG 简单查询协议将其包成隐式事务块） */
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = []
  let start = 0
  let hasCode = false
  let i = 0
  while (i < sql.length) {
    const ch = sql[i]
    const next = sql[i + 1]
    if (ch === '-' && next === '-') {
      i += 2
      while (i < sql.length && sql[i] !== '\n') i++
      continue
    }
    if (ch === '/' && next === '*') {
      let depth = 1
      i += 2
      while (i < sql.length && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') { depth++; i += 2 }
        else if (sql[i] === '*' && sql[i + 1] === '/') { depth--; i += 2 }
        else i++
      }
      continue
    }
    if (ch === "'") {
      hasCode = true
      i++
      while (i < sql.length) {
        if (sql[i] === "'" && sql[i + 1] === "'") { i += 2; continue }
        if (sql[i] === "'") { i++; break }
        i++
      }
      continue
    }
    if (ch === '"') {
      hasCode = true
      i++
      while (i < sql.length) {
        if (sql[i] === '"' && sql[i + 1] === '"') { i += 2; continue }
        if (sql[i] === '"') { i++; break }
        i++
      }
      continue
    }
    if (ch === '$') {
      const match = /^\$[A-Za-z_0-9]*\$/.exec(sql.slice(i))
      if (match) {
        hasCode = true
        const tag = match[0]
        const end = sql.indexOf(tag, i + tag.length)
        i = end === -1 ? sql.length : end + tag.length
        continue
      }
    }
    if (ch === ';') {
      if (hasCode) {
        const stmt = sql.slice(start, i).trim()
        if (stmt) statements.push(stmt)
      }
      start = i + 1
      hasCode = false
      i++
      continue
    }
    if (!/\s/.test(ch)) hasCode = true
    i++
  }
  if (hasCode) {
    const tail = sql.slice(start).trim()
    if (tail) statements.push(tail)
  }
  return statements
}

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
        for (const statement of splitSqlStatements(sql)) {
          await client.query(statement)
        }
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
