import { parseEnv } from 'node:util'
import { readFile, writeFile, lstat } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
// Run from the trusted checkout. No customer data, OAuth secrets or cookies are written to disk.
import { createServer } from 'node:http'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { build } from 'esbuild'

async function sharedCode() {
  const result = await build({
    stdin: {
      contents:
        "export { desktopSalesforce } from './worker/import-salesforce'; export { Batcher, fromApiRow } from './src/import-csv';export { salesforceSetup } from './src/salesforce-setup'",
      resolveDir: fileURLToPath(new URL('../', import.meta.url)),
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
    treeShaking: true,
  })
  return import(
    'data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64')
  )
}
export async function prepareTransfer(crm, form, code, env = process.env) {
  const { desktopSalesforce, fromApiRow, Batcher } = code
  if (
    (env.SALESFORCE_ACCESS_TOKEN || env.SALESFORCE_CLIENT_ID || env.SALESFORCE_CLIENT_SECRET) &&
    !env.SALESFORCE_ORIGIN
  )
    throw Error('Configure a matching Salesforce origin.')
  const contacts = form.has('contacts'),
    deals = form.has('deals'),
    keep = form.has('extras'),
    stages = form.has('stages') && deals
  if (!contacts && !deals) throw Error('Select contacts or deals.')
  const read = await desktopSalesforce({
    salesforceOrigin: env.SALESFORCE_ORIGIN || form.get('origin'),
    accessToken: env.SALESFORCE_ACCESS_TOKEN,
    clientId: env.SALESFORCE_CLIENT_ID || form.get('client'),
    key: env.SALESFORCE_CLIENT_SECRET || form.get('secret'),
    entity: contacts ? 'contacts' : 'deals',
    includeLeads: contacts && form.has('leads'),
  })
  const fields = await read({ action: 'fields', contacts, deals })
  const pipelines = deals ? (await read({ action: 'pipelines' })).pipelines : []
  const entities = [...(contacts ? ['contacts'] : []), ...(deals ? ['deals'] : [])]
  const first = {}
  for (const entity of entities) first[entity] = await read({ action: 'page', entity })
  const summary =
    entities.map((e) => e + ' sampled: ' + first[e].rows.length).join(', ') +
    '. All visible records in the selected groups will be imported from ' +
    (env.SALESFORCE_ORIGIN || form.get('origin')) +
    (contacts && form.has('leads') ? ', including unconverted leads. ' : '. ') +
    fields.fields
      .map((f) => f.object + ' (' + f.omitted + ' omitted custom fields): ' + f.columns.join(', '))
      .join(' / ') +
    (stages
      ? ' / Stages to create if missing: ' + pipelines.flatMap((p) => p.stages.map((s) => s.name)).join(', ')
      : deals
        ? ' / Deals go to Imported.'
        : '') +
    (keep
      ? ' / Extra contact fields and opportunity details in notes included.'
      : ' / Extra fields excluded.')
  const login = env.CRM_ADMIN_TOKEN
    ? { token: env.CRM_ADMIN_TOKEN }
    : {
        email: env.CRM_ADMIN_EMAIL || form.get('email'),
        passphrase: env.CRM_ADMIN_PASSPHRASE || form.get('passphrase'),
      }
  let cookie
  async function post(path, body) {
    const response = await fetch(crm + '/api/' + path, {
      method: 'POST',
      redirect: 'error',
      headers: { Origin: crm, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(90000),
    })
    if (!response.ok) throw Error('CRM ' + path + ' failed (HTTP ' + response.status + ').')
    return response
  }
  async function apply() {
    const r = await post('login', login)
    cookie = r.headers.get('set-cookie')?.split(';')[0]
    await r.body?.cancel()
    if (!cookie?.startsWith('execution_session=')) throw Error('CRM login failed.')
    try {
      const totals = {}
      for (const entity of entities) {
        const runId = crypto.randomUUID()
        let batch = 0,
          page = first[entity]
        const total = (totals[entity] = { imported: 0, skipped: 0, invalid: 0 })
        const send = async (rows) => {
          const result = await (
            await post('import', {
              action: 'batch',
              source: 'salesforce',
              entity,
              batch,
              runId,
              rows,
              pipelines: entity === 'deals' && stages && batch === 0 ? pipelines : undefined,
              holdDeals: entity === 'deals' && !stages,
            })
          ).json()
          for (const k of Object.keys(total)) total[k] += result[k]
          batch++
        }
        for (;;) {
          const b = new Batcher()
          for (const [i, row] of page.rows.entries()) {
            const full = b.add(fromApiRow(row, entity, keep, true), i)
            if (full) await send(full.rows)
          }
          if (b.size) await send(b.take().rows)
          if (!page.next) break
          page = await read({ action: 'page', entity, cursor: page.next })
        }
      }
      return totals
    } finally {
      await post('logout', {}).catch(() => {})
    }
  }
  return { summary, apply }
}

export async function launch(address, env = process.env) {
  const url = new URL(address)
  if (url.protocol !== 'https:' || url.href !== url.origin + '/')
    throw Error('Specify only the verified HTTPS CRM origin.')
  const crm = url.origin
  const code = await sharedCode()
  const nonce = crypto.randomUUID()
  let local,
    transfer,
    busy = false
  const escape = (s) =>
    String(s)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
  const input = (label, key, kind = 'password') =>
    '<label>' + label + '<input type="' + kind + '" name="' + key + '" required autocomplete="off"></label>'
  const check = (label, key, on = true) =>
    '<label><input type="checkbox" name="' + key + '" ' + (on ? 'checked' : '') + '>' + label + '</label>'
  const form =
    '<details><summary>Salesforce setup</summary><ol>' +
    code.salesforceSetup.steps.map((s) => '<li>' + escape(s) + '</li>').join('') +
    '</ol></details>' +
    '<form method="post" autocomplete="off"><h2>Read from Salesforce</h2>' +
    (env.SALESFORCE_ORIGIN ? escape(env.SALESFORCE_ORIGIN) : input('My Domain URL', 'origin', 'url')) +
    (env.SALESFORCE_ACCESS_TOKEN
      ? 'Using local Salesforce session.'
      : env.SALESFORCE_CLIENT_ID
        ? ''
        : input('Consumer key', 'client')) +
    (env.SALESFORCE_ACCESS_TOKEN || env.SALESFORCE_CLIENT_SECRET ? '' : input('Consumer secret', 'secret')) +
    check('Contacts', 'contacts') +
    check('Unconverted leads', 'leads', false) +
    check('Opportunities', 'deals') +
    check('Create missing stages', 'stages') +
    check('Keep extra fields', 'extras') +
    '<h2>CRM administrator</h2><p>Login is sent only to ' +
    escape(crm) +
    ' after you approve. Salesforce credentials go only to Salesforce.</p>' +
    (env.CRM_ADMIN_TOKEN
      ? ''
      : (env.CRM_ADMIN_EMAIL ? escape(env.CRM_ADMIN_EMAIL) : input('Work email', 'email', 'email')) +
        (env.CRM_ADMIN_PASSPHRASE ? '' : input('CRM password', 'passphrase'))) +
    '<button>Preview transfer</button></form>'
  const server = createServer(async (req, res) => {
    const reply = (body, status = 200) => {
      res.writeHead(status, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'same-origin',
        'Content-Security-Policy':
          "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; style-src 'unsafe-inline'",
      })
      res.end(
        '<meta name="viewport" content="width=device-width"><title>Salesforce import</title><style>body{max-width:40rem;margin:4vh auto;padding:1rem;font:17px/1.5 system-ui;color:#222139;overflow-wrap:anywhere}label{display:block;margin:.6rem 0}input:not([type=checkbox]){display:block;width:96%;padding:.6rem}button{background:#47207e;color:white;font:inherit;padding:.6rem 1rem;border:none;border-radius:.6rem;margin-top:1rem}</style><h1>Salesforce import</h1><p>Local desktop session · Destination <b>' +
          escape(crm) +
          '</b></p>' +
          body,
      )
    }
    if (req.headers.host !== new URL(local).host || req.url !== '/' + nonce) return reply('Unavailable', 404)
    if (busy) return reply('Transfer in progress.', 409)
    if (req.method === 'GET') return reply(form)
    if (
      req.method !== 'POST' ||
      req.headers.origin !== local ||
      req.headers['content-type'] !== 'application/x-www-form-urlencoded'
    )
      return reply('Unavailable', 403)
    busy = true
    try {
      let body = ''
      for await (const chunk of req) {
        body += chunk
        if (body.length > 12000) return reply('Form too large.', 413)
      }
      const data = new URLSearchParams(body)
      if (data.has('approve')) {
        if (!transfer || data.get('approve') !== transfer.id) return reply('Preview again.', 409)
        const current = transfer
        transfer = undefined
        const totals = await current.apply()
        console.log(JSON.stringify(totals))
        reply(
          '<h2>Import complete</h2><p>' +
            escape(JSON.stringify(totals)) +
            '</p>Review totals, rejected rows and stage outcomes in the CRM. Revoke temporary access.',
        )
        server.close()
        return
      }
      transfer = undefined
      const result = await prepareTransfer(crm, data, code, env)
      transfer = { ...result, id: crypto.randomUUID() }
      reply(
        '<h2>Review before importing</h2><p>' +
          escape(result.summary) +
          '</p><p>Existing records are skipped. New contacts have marketing consent off. No automations run. Linked deals without a matching contact are rejected. Completed batches cannot be undone automatically.</p><form method="post"><button name="approve" value="' +
          transfer.id +
          '">Approve and import</button></form>',
      )
    } catch (e) {
      // Only fixed, curated integration errors can be shown. Never include provider output.
      const message =
        e.status || /^(CRM |Select contacts or deals)/.test(e.message)
          ? e.message
          : 'Check your credentials and connection.'
      reply(
        '<p>' + escape(message) + ' Already saved batches are retained. Retry to skip duplicates.</p>' + form,
        400,
      )
    } finally {
      busy = false
    }
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  local = 'http://127.0.0.1:' + server.address().port
  const timer = setTimeout(() => server.close(), 30 * 60 * 1000)
  timer.unref()
  server.on('close', () => clearTimeout(timer))
  return { server, link: local + '/' + nonce }
}

// Parse an explicitly selected file as data. Never source it, expose values,
// inject process options, or combine a stored secret with an unrelated host.
export async function desktopConfig(path, env = process.env) {
  let input = env
  if (path) {
    const stat = await lstat(path)
    if (!stat.isFile() || stat.size > 65536) throw Error('Choose a small local file.')
    input = parseEnv(await readFile(path, 'utf8'))
  }
  const settings = {
    SALESFORCE_ORIGIN: input.SALESFORCE_ORIGIN || input.SALESFORCE_INSTANCE_URL || input.SF_INSTANCE_URL,
    SALESFORCE_CLIENT_ID: input.SALESFORCE_CLIENT_ID,
    SALESFORCE_CLIENT_SECRET: input.SALESFORCE_CLIENT_SECRET,
    SALESFORCE_ACCESS_TOKEN: input.SALESFORCE_ACCESS_TOKEN || input.SF_ACCESS_TOKEN,
  }
  if (!settings.SALESFORCE_ORIGIN && Object.values(settings).some(Boolean))
    throw Error('Set the matching instance URL in the same file.')
  return {
    ...settings,
    CRM_ADMIN_EMAIL: env.CRM_ADMIN_EMAIL,
    CRM_ADMIN_PASSPHRASE: env.CRM_ADMIN_PASSPHRASE,
    CRM_ADMIN_TOKEN: env.CRM_ADMIN_TOKEN,
  }
}
export async function initializeFile(path) {
  if (!['env.local', '.env.local'].includes(basename(path))) throw Error('Choose env.local or .env.local.')
  await writeFile(
    resolve(path),
    '# Private Salesforce migration. Do not commit, upload or share.\nSALESFORCE_ORIGIN=\n# Fill an existing access token OR both app credentials.\nSALESFORCE_ACCESS_TOKEN=\nSALESFORCE_CLIENT_ID=\nSALESFORCE_CLIENT_SECRET=\n',
    { flag: 'wx', mode: 0o600 },
  )
}
async function main([command, flag, path, ...extra]) {
  if (command === '--init' && flag && !path) return initializeFile(flag)
  if (extra.length || (flag !== undefined && (flag !== '--env-file' || !path))) throw Error('Invalid flags.')
  const config = await desktopConfig(path)
  if (command === '--check') {
    console.log(
      config.SALESFORCE_ACCESS_TOKEN
        ? 'Local session configured'
        : config.SALESFORCE_CLIENT_ID && config.SALESFORCE_CLIENT_SECRET
          ? 'Local app credentials configured'
          : 'Setup needed',
    )
    return
  }
  if (
    (config.CRM_ADMIN_TOKEN || config.CRM_ADMIN_PASSPHRASE || config.CRM_ADMIN_EMAIL) &&
    process.env.CRM_URL !== new URL(command).origin
  ) {
    // Ignore login details for a different destination. Ask on the private form instead.
    delete config.CRM_ADMIN_TOKEN
    delete config.CRM_ADMIN_PASSPHRASE
    delete config.CRM_ADMIN_EMAIL
  }
  const { link } = await launch(command, config)
  console.log('Open this private local form: ' + link)
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(() => {
    console.error(
      'Check docs/salesforce.md. Verify the CRM origin, matching Salesforce URL and local file permissions. Existing files are never overwritten.',
    )
    process.exitCode = 1
  })
}
