import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../vm/storage.mjs'
import { importSourceRoute } from './import-sources'
import { initializeWorkspace, requireWorkspace } from './platform'
import { digest, newToken } from './http'
import { handleMcp } from './mcp'
import { roleTools } from '../src/mcp-policy'
import { buildGuidePrompt, fromApiRow, Batcher } from '../src/import-csv'
import { desktopSalesforce } from './import-salesforce'
import { desktopConfig, initializeFile, prepareTransfer } from '../scripts/salesforce-import.mjs'
const crm = 'https://crm.example.org',
  origin = 'https://example.my.salesforce.com'
const credentials = { salesforceOrigin: origin, clientId: crypto.randomUUID(), key: crypto.randomUUID() }
const token = crypto.randomUUID()
const contact = {
  Id: '003000000000001AAA',
  Name: 'Sample Person',
  Email: 'sample@example.org',
  AccountId: '001000000000001AAA',
  Account: { Name: 'Example' },
  Level__c: 'Standard',
}
const opportunity = {
  Id: '006000000000001AAA',
  Name: 'Sample sale',
  StageName: 'Qualified',
  Amount: 40,
  Account: contact.Account,
  AccountId: contact.AccountId,
  OpportunityContactRoles: { records: [{ ContactId: contact.Id }] },
  Level__c: 'Plus',
}
let tmp, env, auth, requests, override, personal
const json = (value, status = 200, headers = {}) => Response.json(value, { status, headers })
const page = (records) => json({ records, done: true })
function mock(url, init) {
  const u = new URL(url)
  const query = u.searchParams.get('q') || ''
  requests.push({ url, init, query })
  const custom = override?.(u, init, query)
  if (custom) return custom
  if (u.origin !== origin) throw Error('unexpected origin')
  if (u.pathname.endsWith('/token')) return json({ access_token: token, instance_url: origin })
  if (u.pathname.endsWith('/describe'))
    return json({
      fields: [
        ...['Id', 'Name', 'Email', 'AccountId', 'Amount', 'IsConverted', 'Company'].map((name) => ({ name })),
        {
          name: 'StageName',
          picklistValues: [
            { value: 'Qualified', active: true },
            { value: 'Retired', active: false },
          ],
        },
        { name: 'Level__c', type: 'string', custom: true },
        { name: 'Consent__c', type: 'boolean', custom: true },
        { name: 'Hidden__c', type: 'string', custom: true, encrypted: true },
        { name: 'Unsafe__c,Password', type: 'string', custom: true },
      ],
    })
  if (query.includes(' FROM Contact ')) return page([contact])
  if (query.includes(' FROM Opportunity ')) return page([opportunity])
  if (query.includes(' FROM Lead '))
    return page([{ Id: '00Q000000000001AAA', Name: 'Lead', Company: 'Example' }])
  if (query.includes(' FROM Report ')) return page([{ Name: 'Regional pipeline' }])
  throw Error('unexpected URL')
}
const post = (action, extra = {}, member = auth.member) =>
  importSourceRoute(
    new Request(crm + '/api/import/source', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'salesforce', action, ...extra }),
    }),
    env,
    { ...auth, member },
  )
const connect = async (extra = {}) => (await post('connect', { ...credentials, ...extra })).json()
async function call(args, name = 'import_salesforce') {
  const r = await handleMcp(
    new Request(crm + '/mcp', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + personal, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    }),
    env,
  )
  const data = await r.json()
  if (!data.result) return { error: data.error }
  return JSON.parse(data.result.content[0].text)
}
beforeEach(async () => {
  tmp = mkdtempDisposableSync(join(tmpdir(), 'crm-sf-'))
  env = { DB: openDatabase(tmp.path), ADMIN_EMAIL: 'pilot@example.org', CREDENTIALS_KEY: newToken() }
  const state = await initializeWorkspace(env)
  auth = { member: state.workspace.members[0], state, sessionHash: 'test' }
  personal = 'exa_mcp_' + newToken()
  await env.DB.prepare('INSERT INTO member_mcp(member_id, version, grants, token_hash) VALUES (?, ?, ?, ?)')
    .bind(
      auth.member.id,
      crypto.randomUUID(),
      JSON.stringify(['import_salesforce', 'integration_setup']),
      await digest(personal),
    )
    .run()
  requests = []
  override = undefined
  vi.stubGlobal('fetch', vi.fn(mock))
})
afterEach(() => {
  vi.unstubAllGlobals()
  env.DB.close()
  tmp.remove()
})
it('only permits an active administrator and a bare Salesforce My Domain', async () => {
  for (const salesforceOrigin of [
    'https://example.my.salesforce.com.evil.org',
    'https://localhost',
    'https://x@foo.my.salesforce.com',
    'https://foo.my.salesforce.com:8081',
    'http://x.my.salesforce.com',
    'https://x.my.salesforce.com/a',
    'https://x.my.salesforce.com?token=1',
    'https://127.0.0.1',
  ])
    expect((await post('connect', { ...credentials, salesforceOrigin })).status).toBe(400)
  for (const m of [
    { role: 'member', active: true },
    { role: 'admin', active: false },
  ])
    await expect(post('status', {}, m)).rejects.toMatchObject({ status: 403 })
  expect(requests).toHaveLength(0)
  override = () => json({ access_token: token, instance_url: 'https://other.my.salesforce.com' })
  expect(
    (
      await post('connect', {
        ...credentials,
        salesforceOrigin: 'https://example--test.sandbox.my.salesforce.com',
      })
    ).status,
  ).toBe(422)
  expect(requests).toHaveLength(1)
  expect(await (await post('status')).json()).toEqual({ connected: false })
})
it('protects credentials, reads fields and active stages, and never posts business data', async () => {
  const status = await connect({ includeLeads: true })
  expect(status).toMatchObject({ connected: true, includeLeads: true, salesforceOrigin: origin })
  const stored = JSON.stringify(await env.DB.prepare('SELECT * FROM provider_credentials').all())
  for (const secret of [credentials.key, credentials.clientId, token])
    expect(stored + JSON.stringify(status)).not.toContain(secret)
  const meta = await (await post('fields', { deals: true })).json()
  expect(meta.fields.map((f) => f.object)).toEqual(['Contact', 'Lead', 'Opportunity'])
  expect(meta.fields[0].omitted).toBe(3)
  expect(await (await post('pipelines')).json()).toMatchObject({
    pipelines: [{ stages: [{ name: 'Qualified' }] }],
  })
  const first = await (await post('page')).json()
  expect(first.rows[0]).toMatchObject({
    company: 'Example',
    accountId: contact.AccountId,
    Level__c: 'Standard',
  })
  expect(first.next).not.toContain('Lead')
  const lead = await (await post('page', { cursor: first.next })).json()
  expect(lead.rows[0].tags).toBe('Salesforce lead')
  expect(requests.at(-1).query).toContain('IsConverted = false')
  expect((await post('page', { cursor: first.next, entity: 'deals' })).status).toBe(400)
  const { reports } = await (await post('reports')).json()
  const prompt = buildGuidePrompt({
    system: 'salesforce',
    method: 'api',
    entities: ['contacts'],
    columns: { contacts: meta.fields[0].columns },
    reports,
  })
  expect(prompt).toContain('Regional pipeline')
  expect(prompt).not.toContain(contact.Email)
  expect(new URLSearchParams(requests[0].init.body).get('grant_type')).toBe('client_credentials')
  for (const { init, query } of requests.slice(1)) {
    expect(init).toMatchObject({
      method: 'GET',
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + token },
    })
    expect(query).not.toMatch(/Consent__c|Hidden__c|Unsafe/)
  }
  await post('disconnect')
  expect(await (await post('status')).json()).toEqual({ connected: false })
})
it('follows only safe Salesforce nextRecordsUrl paths and binds checkpoints to a single connection', async () => {
  const { connectionId } = await connect()
  const locator = '/services/data/v64.0/query/sample-1'
  override = (u) =>
    u.pathname === locator
      ? page(
          Array.from({ length: 99 }, (_, i) => ({ ...contact, Id: '003' + String(i + 2).padStart(12, '0') })),
        )
      : json({ records: [contact], done: false, nextRecordsUrl: locator })
  const first = await (await post('page')).json()
  expect(first.rows.length).toBe(100)
  expect(first.next).not.toContain(first.rows.at(-1).externalId)
  override = () => page([])
  await post('page', { cursor: first.next })
  expect(requests.at(-1).query).toContain("Id > '003000000000100'")
  override = () => json({ done: false, records: [], nextRecordsUrl: 'https://evil.example/' })
  expect((await post('page')).status).toBe(502)
  expect(requests.every((r) => new URL(r.url).origin === origin)).toBe(true)
  override = undefined
  await connect()
  expect((await post('page', { cursor: first.next })).status).toBe(400)
  expect((await post('page', { connectionId })).status).toBe(409)
})
it('renews once, rejects an expired sign-in and redacts permission and rate errors', async () => {
  await connect()
  const expired = () => json([{ errorCode: 'INVALID_SESSION_ID', message: token }], 401)
  let n = 0
  override = (u) => (u.pathname.endsWith('/query') && n++ === 0 ? expired() : undefined)
  expect((await post('page')).status).toBe(200)
  expect(n).toBe(2)
  override = (u) => (u.pathname.endsWith('/query') ? expired() : undefined)
  expect((await post('page')).status).toBe(422)
  override = () => json([{ errorCode: 'INSUFFICIENT_ACCESS', message: token }], 403)
  const denied = await post('page')
  expect(denied.status).toEqual(422)
  expect(await denied.text()).toMatch(/permissions/)
  override = () =>
    json([{ errorCode: 'REQUEST_LIMIT_EXCEEDED', message: token }], 403, { 'retry-after': '35' })
  const limited = await post('page')
  expect(limited.status).toBe(429)
  expect(limited.headers.get('retry-after')).toBe('35')
  expect(await limited.text()).not.toContain(token)
})
it('runs an explicitly granted MCP preview and approved transfer twice, retaining links without duplicates or consent', async () => {
  expect(roleTools(auth.member)).not.toContain('import_salesforce')
  expect(await call({ provider: 'import' }, 'integration_setup')).toMatchObject({
    salesforce: { connection: crm + '/#salesforce-import' },
  })
  expect(await call({ action: 'preview' })).toMatchObject({ connected: false })
  await connect()
  for (let round = 0; round < 2; round++) {
    const preview = await call({ action: 'preview', createStages: true })
    expect(preview).toMatchObject({
      firstPageDeals: 1,
      withPrimaryContact: 1,
      contactSample: { imported: 1 - round },
    })
    expect(JSON.stringify(preview)).not.toContain(contact.Email)
    expect(await call({ action: 'apply', receipt: preview.receipt })).toHaveProperty('error')
    expect(await call({ action: 'continue', receipt: preview.receipt })).toHaveProperty('error')
    const args = { action: 'apply', receipt: preview.receipt, approved: true }
    const contacts = await call(args)
    expect(contacts).toMatchObject({
      entity: 'contacts',
      done: false,
      result: { imported: 1 - round, skipped: round },
    })
    expect(await call(args)).toMatchObject({ result: { replayed: true } })
    const deals = await call({ action: 'continue', receipt: contacts.receipt })
    expect(deals).toMatchObject({
      entity: 'deals',
      done: true,
      result: { imported: 1 - round, skipped: round },
    })
  }
  const rows = await env.DB.prepare(
    'SELECT c.data as contact,d.data as deal FROM crm_contacts c JOIN crm_deals d ON c.id=d.contact_id',
  ).all()
  expect(rows.results).toHaveLength(1)
  const record = rows.results[0]
  expect(JSON.parse(record.contact)).toMatchObject({
    customFields: { Level__c: 'Standard' },
    emailConsent: false,
    smsConsent: false,
  })
  const deal = JSON.parse(record.deal)
  expect(deal.notes).toContain('Level__c: Plus')
  expect((await requireWorkspace(env)).workspace.stages.find((s) => s.id === deal.stageId).name).toEqual(
    'Qualified',
  )
  expect(requests.some((r) => r.query.includes('FROM Report'))).toBe(false)
})
it('rejects a changed connection, revoked admin grant and unrecognized inputs', async () => {
  await connect()
  const { receipt } = await call({ action: 'preview' })
  await connect()
  expect(await call({ action: 'apply', receipt, approved: true })).toHaveProperty('error')
  expect(await call({ action: 'preview', secret: token })).toHaveProperty('error')
  await env.DB.prepare("UPDATE member_mcp SET grants='[]'").run()
  expect(await call({ action: 'preview' })).toHaveProperty('error')
  expect(await env.DB.prepare('SELECT id FROM crm_contacts').first()).toBeNull()
})
it('loads a selected local env file as data and sends only approved rows to the CRM', async () => {
  const path = join(tmp.path, '.env.local')
  await initializeFile(path)
  expect(readFileSync(path, 'utf8').split('\n')).toContain('SALESFORCE_ACCESS_TOKEN=')
  await expect(initializeFile(path)).rejects.toThrow()
  writeFileSync(
    path,
    'SF_INSTANCE_URL=' +
      origin +
      '\nSF_ACCESS_TOKEN=' +
      token +
      '\nCRM_ADMIN_TOKEN=untrusted\nNODE_OPTIONS=untrusted',
  )
  const local = await desktopConfig(path, {})
  expect(local.CRM_ADMIN_TOKEN).toBeUndefined()
  expect(local.NODE_OPTIONS).toBeUndefined()
  override = (u, init) => {
    if (u.origin !== crm) return
    if (u.pathname === '/api/login')
      return json({}, 200, { 'set-cookie': 'execution_session=fixture; Secure' })
    return json({ imported: 1, invalid: 0, skipped: 0 })
  }
  const form = new URLSearchParams({
    contacts: 'on',
    deals: 'on',
    stages: 'on',
    email: 'admin@example.org',
    passphrase: 'fixture',
  })
  const preview = await prepareTransfer(crm, form, { desktopSalesforce, Batcher, fromApiRow }, local)
  expect(requests.every((r) => r.init.method === 'GET' && new URL(r.url).origin === origin)).toBe(true)
  expect(preview.summary).not.toContain(contact.Email)
  expect(await preview.apply()).toMatchObject({ contacts: { imported: 1 }, deals: { imported: 1 } })
  const calls = requests.filter((r) => new URL(r.url).origin === crm)
  expect(calls.map((r) => new URL(r.url).pathname)).toEqual([
    '/api/login',
    '/api/import',
    '/api/import',
    '/api/logout',
  ])
  expect(JSON.stringify(calls)).not.toContain(token)
  expect(calls[2].init.body).not.toContain('Level__c')
  expect(await env.DB.prepare('SELECT * FROM provider_credentials').first()).toBeNull()
})

it('retains unlinked opportunities and excludes optional custom values on request', async () => {
  await connect({ entity: 'deals' })
  override = () => page([{ ...opportunity, OpportunityContactRoles: null }])
  const result = await (await post('page', { entity: 'deals' })).json()
  const mapped = fromApiRow(result.rows[0], 'deals', false, true)
  expect(mapped.contactExternalId).toBeUndefined()
  expect(mapped.notes).toContain('Account: Example')
  expect(mapped.notes).not.toContain('Level__c')
})
it('never sends local credentials from another file or renews a standalone token', async () => {
  const path = join(tmp.path, 'env.local')
  writeFileSync(path, 'SF_ACCESS_TOKEN=' + token)
  await expect(desktopConfig(path, { SALESFORCE_ORIGIN: origin })).rejects.toThrow(/same file/)
  const read = await desktopSalesforce({ salesforceOrigin: origin, accessToken: token })
  override = () => json([{ errorCode: 'INVALID_SESSION_ID' }], 401)
  await expect(read({ action: 'page' })).rejects.toMatchObject({ status: 422 })
  expect(requests.map((r) => r.init.method)).toEqual(['GET'])
})
it('rejects revocation between fetching an approved page and committing it', async () => {
  await connect()
  const { receipt } = await call({ action: 'preview' })
  override = async () => {
    await env.DB.prepare('DELETE FROM member_mcp').run()
    return page([contact])
  }
  expect(await call({ action: 'apply', approved: true, receipt })).toHaveProperty('error')
  expect(await env.DB.prepare('SELECT id FROM crm_contacts').first()).toBeNull()
})
