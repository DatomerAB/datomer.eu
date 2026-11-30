import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const migrationsDir = fileURLToPath(new URL('../../migrations/', import.meta.url))

function normalize(values) {
  return values.map((value) => (value === undefined ? null : value))
}

function plain(row) {
  return row ? { ...row } : null
}

// Minimal D1 binding over an in-memory SQLite database with the real migrations applied.
export function createSqliteD1() {
  const sqlite = new DatabaseSync(':memory:')
  for (const file of readdirSync(migrationsDir).filter((name) => name.endsWith('.sql')).sort()) {
    sqlite.exec(readFileSync(`${migrationsDir}${file}`, 'utf8'))
  }

  const execute = (statement, mode) => {
    const prepared = sqlite.prepare(statement.sql)
    if (mode === 'first') return plain(prepared.get(...statement.values))
    if (mode === 'all') return { results: prepared.all(...statement.values).map(plain) }
    const result = prepared.run(...statement.values)
    return { meta: { changes: Number(result.changes) } }
  }

  const db = {
    sqlite,
    prepare(sql) {
      const statement = {
        sql,
        values: [],
        bind(...values) {
          statement.values = normalize(values)
          return statement
        },
        first: async () => execute(statement, 'first'),
        all: async () => execute(statement, 'all'),
        run: async () => execute(statement, 'run'),
      }
      return statement
    },
    async batch(statements) {
      sqlite.exec('BEGIN')
      try {
        const results = statements.map((statement) => (
          /^\s*SELECT/i.test(statement.sql) ? execute(statement, 'all') : execute(statement, 'run')
        ))
        sqlite.exec('COMMIT')
        return results
      } catch (error) {
        sqlite.exec('ROLLBACK')
        throw error
      }
    },
  }
  return db
}
