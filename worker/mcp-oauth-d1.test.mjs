import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Miniflare } from 'miniflare'
import { vi } from 'vitest'
import { signInSuite } from './mcp-oauth-suite.mjs'

// Every D1 query crosses into another process.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 })
let runtime, DB
signInSuite('Cloudflare D1', {
  start: async () => {
    runtime = new Miniflare({
      enableDevRegistry: false,
      telemetry: { enabled: false },
      workers: [
        {
          config: {
            name: 'oauth-test',
            compatibilityDate: '2026-12-01',
            manifest: {
              mainModule: 'worker.js',
              modules: {
                'worker.js': { type: 'esm', contents: 'export default { fetch: () => new Response() }' },
              },
            },
            env: { DB: { type: 'd1', id: 'oauth-test' } },
          },
        },
      ],
    })
    DB = await runtime.getD1Database('DB')
    const files = readdirSync('migrations')
      .filter((f) => f.endsWith('.sql'))
      .sort()
    for (const file of files) {
      const sql = readFileSync(join('migrations', file), 'utf8').replace(/^\s*--.*$/gm, '')
      await DB.batch(splitSql(sql).map((statement) => DB.prepare(statement)))
    }
  },
  open: async () => {
    const { results } = await DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND (name LIKE 'mcp_oauth_%' OR name LIKE 'member_%' OR name IN ('workspace_state','login_attempts'))",
    ).all()
    await DB.batch(results.map(({ name }) => DB.prepare('DELETE FROM ' + name)))
    return DB
  },
  close: async () => {},
  stop: () => runtime?.dispose(),
})
// Split on semicolons outside strings and trigger bodies.
function splitSql(sql) {
  const statements = []
  let current = ''
  for (const part of sql.split(/(;)/)) {
    current += part
    if (part !== ';') continue
    const quotes = (current.match(/'/g) ?? []).length
    const trigger = /^\s*CREATE\s+(TEMP\s+)?TRIGGER/i.test(current) && !/\bEND\s*;$/i.test(current)
    if (quotes % 2 || trigger) continue
    if (current.trim() !== ';') statements.push(current.trim())
    current = ''
  }
  if (current.trim()) statements.push(current.trim())
  return statements
}
