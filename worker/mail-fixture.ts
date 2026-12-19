import { readdirSync } from 'node:fs'
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'

// Test-only helpers shared by the Inbox suites. Not imported by the worker.

/** Every migration, in order, so fixtures follow schema changes elsewhere. */
export const mailMigrations = readdirSync(new URL('../migrations/', import.meta.url))
  .filter((name) => /^\d{4}_.+\.sql$/.test(name))
  .sort()

export function testDatabase(sqlite: DatabaseSync): D1Database {
  return {
    prepare(sql: string) {
      const statement = sqlite.prepare(sql)
      const bind = (...values: SQLInputValue[]) => ({
        first: async () => statement.get(...values) ?? null,
        all: async () => ({ results: statement.all(...values) }),
        run: async () => ({ meta: { changes: Number(statement.run(...values).changes) } }),
      })
      return { ...bind(), bind }
    },
    async batch(statements: { all(): Promise<unknown> }[]) {
      return Promise.all(statements.map((statement) => statement.all()))
    },
  } as unknown as D1Database
}
