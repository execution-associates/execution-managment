import { type Env } from './platform'
import { HttpError, isObject } from './http'
import { decryptCredential, encryptCredential, seal } from './credentials'
import { ImportError, readBounded } from './import-http'

const credentialName = 'IMPORT_SOURCE_SALESFORCE'
const api = '/services/data/v64.0'
const pipeline = 'Salesforce Opportunities'
const pageSize = 100
const idPattern = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/
const prefixes = { Contact: '003', Lead: '00Q', Opportunity: '006' }
type ObjectName = keyof typeof prefixes
type RecordData = Record<string, unknown>
type Schema = { columns: string[]; custom: string[]; stages: string[]; omitted: number }
type Connection = {
  origin: string
  clientId: string
  secret: string
  token: string
  includeLeads: boolean
  id: string
  schema: Partial<Record<ObjectName, Schema>>
}
type Stored = { name: string; iv: string; ciphertext: string }
type Session = { conn: Connection; changed: boolean; refreshed: boolean }
const invalidResponse = () =>
  new ImportError(
    'Salesforce returned an unexpected or oversized response. Check field access or use a smaller CSV export.',
    502,
  )
const reconnect = () =>
  new ImportError(
    'Salesforce sign-in failed or expired. Check the My Domain URL, consumer key, secret and Run As user, then reconnect.',
    422,
  )
const badCursor = () =>
  new ImportError(
    'Salesforce import position does not match this connection or record type. Restart from the first page.',
    400,
  )
const text = (v: unknown) =>
  typeof v === 'string' ? v.trim() : typeof v === 'boolean' || typeof v === 'number' ? String(v) : ''

// Only accept a bare organization My Domain origin. Never follow a provider-supplied host.
function domain(input: unknown) {
  const raw = text(input).toLowerCase()
  if (!/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.sandbox)?\.my\.salesforce\.com\/?$/.test(raw))
    throw new ImportError(
      'Enter the HTTPS Salesforce My Domain URL, such as https://example.my.salesforce.com. Do not include a path.',
      400,
    )
  return new URL(raw).origin
}

async function request(conn: Connection, path: string, login = false) {
  const url = new URL(path, domain(conn.origin))
  if (url.origin !== conn.origin) throw invalidResponse()
  let response: Response, data: unknown
  try {
    response = await fetch(url.href, {
      ...(login
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
            body: new URLSearchParams({
              grant_type: 'client_credentials',
              client_id: conn.clientId,
              client_secret: conn.secret,
            }).toString(),
          }
        : { method: 'GET', headers: { Authorization: 'Bearer ' + conn.token, Accept: 'application/json' } }),
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    })
    data = await readBounded(response, login ? 32_768 : 4 * 1024 * 1024)
  } catch {
    throw new ImportError('Salesforce did not respond. Retry this page.', 502)
  }
  const error = Array.isArray(data) ? data[0] : data
  const code = isObject(error) ? error.errorCode : undefined
  if (response.status === 429 || code === 'REQUEST_LIMIT_EXCEEDED') {
    const header = Number(response.headers.get('retry-after'))
    const delay = Number.isFinite(header) && header > 0 ? Math.min(86400, Math.ceil(header)) : undefined
    throw new ImportError(
      'Salesforce API limit reached. Check usage in Salesforce Setup and resume this page when capacity returns.',
      429,
      delay,
    )
  }
  if (response.status >= 500 || response.status === 408)
    throw new ImportError('Salesforce is temporarily unavailable. Retry this page.', 502)
  if (!response.ok && login) throw reconnect()
  if (response.status === 401 || code === 'INVALID_SESSION_ID') return null
  if (code === 'INVALID_QUERY_LOCATOR')
    throw new ImportError('Salesforce query expired. Retry this page to request a new batch.', 502)
  if (!response.ok)
    throw new ImportError(
      'Salesforce could not read this data. Check API Enabled, object and field read permissions, including related Accounts and primary contact roles for deals. Reconnect after changing access.',
      422,
    )
  if (!isObject(data)) throw invalidResponse()
  return data
}

async function authorize(conn: Connection) {
  const result = await request(conn, '/services/oauth2/token', true)
  if (
    !result ||
    typeof result.access_token !== 'string' ||
    !/^[\x21-\x7e]{8,4096}$/.test(result.access_token) ||
    typeof result.instance_url !== 'string' ||
    result.instance_url.toLowerCase().replace(/\/$/, '') !== conn.origin
  )
    throw reconnect()
  conn.token = result.access_token
}

async function get(s: Session, path: string) {
  const first = await request(s.conn, path)
  if (first) return first
  if (s.refreshed) throw reconnect()
  if (!s.conn.clientId)
    throw new ImportError(
      'The local Salesforce token expired. Renew it privately and restart the preview.',
      422,
    )
  await authorize(s.conn)
  s.changed = s.refreshed = true
  const second = await request(s.conn, path)
  if (!second) throw reconnect()
  return second
}

const expected = {
  Contact: [
    'Id',
    'Name',
    'Email',
    'Phone',
    'MobilePhone',
    'AccountId',
    'Description',
    'Title',
    'MailingCity',
  ],
  Lead: ['Id', 'Name', 'Email', 'Phone', 'MobilePhone', 'Company', 'Description', 'Title', 'Status'],
  Opportunity: [
    'Id',
    'Name',
    'StageName',
    'Amount',
    'AccountId',
    'Description',
    'CloseDate',
    'CurrencyIsoCode',
  ],
}
const scalarTypes = new Set([
  'string',
  'textarea',
  'email',
  'url',
  'phone',
  'boolean',
  'currency',
  'double',
  'int',
  'percent',
  'date',
  'datetime',
  'time',
  'picklist',
  'multipicklist',
  'reference',
])
async function describe(s: Session, obj: ObjectName): Promise<Schema> {
  const cached = s.conn.schema[obj]
  if (cached) return cached
  const data = await get(s, api + '/sobjects/' + obj + '/describe')
  if (!Array.isArray(data.fields) || data.queryable === false) throw invalidResponse()
  const fields = data.fields.filter(isObject)
  const names = new Set(fields.map((f) => f.name))
  const columns = expected[obj].filter((name) => names.has(name))
  if (
    !names.has('Id') ||
    !names.has('Name') ||
    (obj === 'Opportunity' && !names.has('StageName')) ||
    (obj === 'Lead' && !names.has('IsConverted'))
  )
    throw new ImportError('Grant read access to ' + obj + ' and its standard fields before importing.', 422)
  const extras = fields.filter((f) => f.custom === true)
  const custom = extras
    .filter((f) => f.encrypted !== true && !f.deprecatedAndHidden && scalarTypes.has(text(f.type)))
    .map((f) => text(f.name))
    .filter(
      (n) =>
        !/(?:consent|opt_?(?:out|in)|do_?not_?(?:call|email)|unsubscribe)/i.test(n) &&
        /^[A-Za-z][A-Za-z0-9_]{0,76}__c$/.test(n),
    )
    .sort()
    .slice(0, 50)
  const options = fields.find((f) => f.name === 'StageName')?.picklistValues
  const stages = Array.isArray(options)
    ? options
        .filter(isObject)
        .filter((o) => o.active !== false)
        .map((o) => text(o.value))
        .filter(Boolean)
    : []
  if (obj === 'Opportunity' && !stages.length)
    throw new ImportError('No active Salesforce opportunity stages were visible. Check Stage access.', 422)
  s.changed = true
  return (s.conn.schema[obj] = { columns, custom, stages, omitted: extras.length - custom.length })
}

// CRM checkpoints contain a connection-bound ID, never a Salesforce URL or locator.
// A short provider page is drained before returning the next durable checkpoint.
async function query(s: Session, soql: string, limit: number) {
  let path = api + '/query?q=' + encodeURIComponent(soql)
  const rows: RecordData[] = []
  const visited = new Set<string>()
  for (;;) {
    if (visited.has(path) || visited.size >= 12) throw invalidResponse()
    visited.add(path)
    const data = await get(s, path)
    if (!Array.isArray(data.records) || typeof data.done !== 'boolean') throw invalidResponse()
    for (const r of data.records) {
      if (!isObject(r) || rows.length >= limit) throw invalidResponse()
      rows.push(r)
    }
    if (data.done) return rows
    const next = data.nextRecordsUrl
    if (
      typeof next !== 'string' ||
      !next.startsWith(api + '/query/') ||
      !/^[a-zA-Z0-9_-]{1,200}$/.test(next.slice((api + '/query/').length))
    )
      throw invalidResponse()
    path = next
  }
}

function mapped(obj: ObjectName, schema: Schema, r: RecordData) {
  const externalId = text(r.Id)
  if (!idPattern.test(externalId) || !externalId.startsWith(prefixes[obj])) throw invalidResponse()
  const account = isObject(r.Account) ? text(r.Account.Name) : ''
  const extras = Object.fromEntries(schema.custom.map((k) => [k, text(r[k])]))
  if (obj !== 'Opportunity')
    return {
      externalId,
      name: text(r.Name),
      email: text(r.Email),
      phone: text(r.Phone) || text(r.MobilePhone),
      company: account || text(r.Company),
      notes: text(r.Description),
      tags: obj === 'Lead' ? 'Salesforce lead' : '',
      accountId: text(r.AccountId),
      jobTitle: text(r.Title),
      city: text(r.MailingCity),
      leadStatus: text(r.Status),
      ...extras,
    }
  const roles = r.OpportunityContactRoles === null ? { records: [] } : r.OpportunityContactRoles
  if (!isObject(roles) || !Array.isArray(roles.records)) throw invalidResponse()
  const primary = roles.records[0]
  const contactExternalId = isObject(primary) ? text(primary.ContactId) : ''
  if (primary && (!idPattern.test(contactExternalId) || !contactExternalId.startsWith('003')))
    throw invalidResponse()
  const note = [
    text(r.Description),
    account && 'Account: ' + account,
    r.AccountId && 'Account ID: ' + text(r.AccountId),
    r.CloseDate && 'Close date: ' + text(r.CloseDate),
    r.CurrencyIsoCode && 'Currency: ' + text(r.CurrencyIsoCode),
  ]
    .filter(Boolean)
    .join('\n')
  return {
    externalId,
    contactExternalId,
    title: text(r.Name),
    pipeline,
    stage: text(r.StageName),
    value: text(r.Amount),
    notes: note,
    ...extras,
  }
}

async function page(s: Session, input: RecordData) {
  const deal = input.entity === 'deals'
  if (!deal && input.entity !== undefined && input.entity !== 'contacts')
    throw new HttpError(400, 'Import contacts or deals.')
  let obj: ObjectName = deal ? 'Opportunity' : 'Contact'
  let after = ''
  if (input.cursor !== undefined && input.cursor !== '') {
    if (typeof input.cursor !== 'string' || input.cursor.length > 120) throw badCursor()
    const [id, kind, position, ...rest] = input.cursor.split(':')
    if (id !== s.conn.id || rest.length || position === undefined) throw badCursor()
    if (kind === 'Lead' && s.conn.includeLeads && !deal) obj = 'Lead'
    if (
      kind !== obj ||
      (!position && obj !== 'Lead') ||
      (position && (!idPattern.test(position) || !position.startsWith(prefixes[obj])))
    )
      throw badCursor()
    after = position
  }
  const schema = await describe(s, obj)
  const fields = [...schema.columns, ...schema.custom]
  if (fields.includes('AccountId')) fields.push('Account.Name')
  if (deal) fields.push('(SELECT ContactId FROM OpportunityContactRoles WHERE IsPrimary = true LIMIT 1)')
  const where = [obj === 'Lead' ? 'IsConverted = false' : '', after ? "Id > '" + after + "'" : ''].filter(
    Boolean,
  )
  const soql =
    'SELECT ' +
    fields.join(',') +
    ' FROM ' +
    obj +
    (where.length ? ' WHERE ' + where.join(' AND ') : '') +
    ' ORDER BY Id LIMIT ' +
    pageSize
  const records = await query(s, soql, pageSize)
  const rows = records.map((r) => mapped(obj, schema, r))
  const last = rows.at(-1)?.externalId
  if (last && last === after) throw invalidResponse()
  const next =
    rows.length === pageSize
      ? s.conn.id + ':' + obj + ':' + last
      : obj === 'Contact' && s.conn.includeLeads
        ? s.conn.id + ':Lead:'
        : undefined
  return { rows, next }
}

function status(c?: Connection) {
  if (!c) return { connected: false }
  return { connected: true, salesforceOrigin: c.origin, includeLeads: c.includeLeads, connectionId: c.id }
}
async function run(s: Session, input: RecordData) {
  if (input.action === 'page') return page(s, input)
  if (input.action === 'pipelines') {
    const schema = await describe(s, 'Opportunity')
    return {
      pipelines: [
        {
          id: 'salesforce-opportunities',
          name: pipeline,
          stages: schema.stages.map((name) => ({ name, id: name })),
        },
      ],
    }
  }
  if (input.action === 'reports') {
    const reports = await query(s, 'SELECT Name FROM Report ORDER BY Name LIMIT 50', 50)
    return { reports: reports.map((r) => text(r.Name)).filter(Boolean) }
  }
  if (input.action === 'fields') {
    const objects: ObjectName[] = []
    if (input.contacts !== false) {
      objects.push('Contact')
      if (s.conn.includeLeads) objects.push('Lead')
    }
    if (input.deals === true) objects.push('Opportunity')
    const fields = []
    for (const object of objects) {
      const schema = await describe(s, object)
      fields.push({ object, columns: [...schema.columns, ...schema.custom], omitted: schema.omitted })
    }
    return { fields }
  }
  throw new HttpError(400, 'Unknown import action.')
}

async function connect(input: RecordData) {
  const conn: Connection = {
    origin: domain(input.salesforceOrigin),
    clientId: text(input.clientId),
    secret: text(input.key),
    includeLeads: input.includeLeads === true,
    id: crypto.randomUUID(),
    token: '',
    schema: {},
  }
  if (![conn.clientId, conn.secret].every((v) => /^[\x21-\x7e]{16,1024}$/.test(v)))
    throw new ImportError('Enter the Salesforce consumer key and secret.', 400)
  await authorize(conn)
  const session = { conn, changed: false, refreshed: true }
  await describe(session, input.entity === 'deals' ? 'Opportunity' : 'Contact')
  if (conn.includeLeads) await describe(session, 'Lead')
  return conn
}

// The desktop helper shares the exact same field selection and OAuth path.
// Its secrets and cursor live only for the lifetime of the local process.
export async function desktopSalesforce(input: RecordData) {
  const token = text(input.accessToken)
  if (token && !/^[\x21-\x7e]{8,4096}$/.test(token)) throw reconnect()
  const conn: Connection = token
    ? {
        origin: domain(input.salesforceOrigin),
        clientId: '',
        secret: '',
        token,
        includeLeads: input.includeLeads === true,
        id: crypto.randomUUID(),
        schema: {},
      }
    : await connect(input)
  return (args: RecordData) => run({ conn, changed: false, refreshed: false }, args)
}

export async function salesforceAction(env: Env, input: RecordData) {
  if (input.action === 'connect') {
    if ((env.CREDENTIALS_KEY?.length ?? 0) < 32)
      throw new HttpError(503, 'Configure CREDENTIALS_KEY before connecting Salesforce.')
    const conn = await connect(input)
    await (await seal(env, credentialName, JSON.stringify(conn))).run()
    return status(conn)
  }
  const previous = await env.DB.prepare('SELECT name,iv,ciphertext FROM provider_credentials WHERE name=?')
    .bind(credentialName)
    .first<Stored>()
  if (!previous) {
    if (input.action === 'status' || input.action === 'disconnect') return status()
    throw new ImportError('Connect Salesforce first.', 409)
  }
  const conn: Connection = JSON.parse(await decryptCredential(env, previous))
  domain(conn.origin)
  if (input.action === 'status') return status(conn)
  if (input.connectionId !== undefined && input.connectionId !== conn.id)
    throw new ImportError('The Salesforce connection changed. Preview the new connection first.', 409)
  if (input.action === 'disconnect') {
    const deleted = await env.DB.prepare('DELETE FROM provider_credentials WHERE name=? AND iv=?')
      .bind(credentialName, previous.iv)
      .run()
    if (!deleted.meta.changes) throw new ImportError('Connection changed. Reload first.', 409)
    return status()
  }
  const session = { conn, changed: false, refreshed: false }
  const cursorName = credentialName + ':cursor:' + conn.id
  if (input.action === 'page' && input.cursor) {
    if (typeof input.cursor !== 'string' || input.cursor.length > 240) throw badCursor()
    const [iv, ciphertext, ...rest] = input.cursor.split('.')
    if (!ciphertext || rest.length) throw badCursor()
    try {
      input = { ...input, cursor: await decryptCredential(env, { name: cursorName, iv, ciphertext }) }
    } catch {
      throw badCursor()
    }
  }
  const result = await run(session, input)
  if ('next' in result && result.next) {
    const row = await encryptCredential(env, cursorName, result.next)
    result.next = row.iv + '.' + row.ciphertext
  }
  if (session.changed) {
    const encrypted = await encryptCredential(env, credentialName, JSON.stringify(conn))
    // Never recreate a disconnected credential or overwrite another admin's replacement.
    const saved = await env.DB.prepare(
      'UPDATE provider_credentials SET iv=?,ciphertext=? WHERE name=? AND iv=?',
    )
      .bind(encrypted.iv, encrypted.ciphertext, credentialName, previous.iv)
      .run()
    if (!saved.meta.changes) throw new ImportError('Salesforce connection changed. Reload the preview.', 409)
  }
  return result
}
