// Run against a restored SQLite copy, never a live binding. The compiled readers
// use the application's schemas and credential decoder, not a second JSON model.
import { build } from 'esbuild'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

async function readers() {
  const bundle = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      contents: `
        import { Effect, Result, Schema } from 'effect'
        import { Workspace, Contact, Deal } from './src/model'
        import { StoredMail } from './worker/stored'
        import { verifyCredentialKey } from './worker/credentials'
        const valid = schema => {
          const decode = Schema.decodeUnknownResult(Schema.fromJsonString(schema), { onExcessProperty: 'error' })
          return text => Result.isSuccess(decode(text))
        }
        export const checks = {
          workspace_state: valid(Workspace), crm_contacts: valid(Contact),
          crm_deals: valid(Deal), mailbox: valid(StoredMail),
        }
        export const credentials = (key, rows) => Effect.runPromise(verifyCredentialKey(key, rows))
      `,
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
  })
  return import(
    'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64')
  )
}

export async function checkStorage(path, secret) {
  const { checks, credentials } = await readers()
  const db = new DatabaseSync(path, { readOnly: true })
  const counts = {}
  const problems = []
  try {
    db.exec('PRAGMA query_only=ON; BEGIN')
    for (const [table, column] of Object.entries({
      workspace_state: 'document',
      crm_contacts: 'data',
      crm_deals: 'data',
      mailbox: 'message',
    })) {
      let count = 0,
        invalid = 0
      const rows = db.prepare(`SELECT ${column} AS payload FROM ${table} ORDER BY rowid`)
      for (const { payload } of rows.iterate()) {
        count++
        if (!checks[table](payload)) invalid++
      }
      counts[table] = count
      if (invalid) problems.push(`${table}: ${invalid} invalid of ${count}`)
    }
    if (counts.workspace_state !== 1) problems.push('expected one workspace')
    counts.provider_credentials = db.prepare('SELECT count(*) AS n FROM provider_credentials').get().n
    if (counts.provider_credentials) {
      try {
        await credentials(secret, db.prepare('SELECT name,iv,ciphertext FROM provider_credentials').iterate())
      } catch {
        problems.push('provider_credentials: cannot verify CREDENTIALS_KEY against all sealed rows')
      }
    }
    return { counts, problems }
  } finally {
    db.close()
  }
}

if (import.meta.main) {
  if (process.argv.length !== 3) {
    console.error('Usage: npm run check:storage -- /path/to/restored-copy.sqlite')
    process.exitCode = 2
  } else {
    try {
      const report = await checkStorage(process.argv[2], process.env.CREDENTIALS_KEY)
      console.log(JSON.stringify(report))
      if (report.problems.length) process.exitCode = 1
    } catch {
      console.error('Storage check failed. Use a readable restored CRM database with all required tables.')
      process.exitCode = 1
    }
  }
}
