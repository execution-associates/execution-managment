import { type AuthContext, type Env } from './platform'
import { HttpError, isObject, json, readJsonObject, requireSameOrigin } from './http'
import { readSecret, seal } from './credentials'

// Read-only API import sources for GoHighLevel (LeadConnector), HubSpot and Twenty.
// See docs/import-sources.md for the documented contract, scopes and limits.

export type ImportSource = 'highlevel' | 'hubspot' | 'twenty'
type Entity = 'contacts' | 'deals'
type Row = Record<string, string>
type SourceEnv = Env & { TWENTY_IMPORT_ALLOWED_ORIGINS?: string }
type Connection = { key: string; locationId?: string; twentyOrigin?: string }
type Pipeline = { id: string; name: string; stages: { id: string; name: string }[] }
type Page = { rows: Row[]; next?: string }

const origins: Record<ImportSource, string> = {
  highlevel: 'https://services.leadconnectorhq.com',
  hubspot: 'https://api.hubapi.com',
  twenty: 'https://api.twenty.com',
}
const labels: Record<ImportSource, string> = { highlevel: 'GoHighLevel', hubspot: 'HubSpot', twenty: 'Twenty' }
// Stored in the existing encrypted provider_credentials table. These names are not in the list that
// withCredentials() loads, so a stored key never reaches the Worker environment or any other module.
const secretNames: Record<ImportSource, string> = {
  highlevel: 'IMPORT_SOURCE_HIGHLEVEL',
  hubspot: 'IMPORT_SOURCE_HUBSPOT',
  twenty: 'IMPORT_SOURCE_TWENTY',
}
const scopes = {
  highlevel: { contacts: 'contacts.readonly', deals: 'opportunities.readonly' },
  hubspot: { contacts: 'crm.objects.contacts.read', deals: 'crm.objects.deals.read' },
} as const
// The current GoHighLevel reference says to send `v3` for these endpoints. The Private Integration
// guide still shows 2021-07-28. If GoHighLevel rejects `v3`, change this one constant.
const highlevelVersion = 'v3'
const pageSize = 100
const maxResponseBytes = 1024 * 1024
const timeoutMs = 15_000

export const importSourceSetup = {
  highlevel: {
    label: 'GoHighLevel',
    fields: ['key', 'locationId'],
    scopes: ['contacts.readonly', 'opportunities.readonly'],
    steps: [
      'In GoHighLevel open the sub-account you want to import from, then Settings > Private Integrations. If it is missing, enable Private Integrations in Labs.',
      'Click Create new integration, name it, and tick only the read-only scopes contacts.readonly and opportunities.readonly. Do not tick any write scope.',
      'Copy the token now. GoHighLevel shows it once. Rotate it every 90 days.',
      'Copy the Location ID of the same sub-account. It is the ID after /location/ in the sub-account address bar.',
      'Paste the token and the Location ID here. Without opportunities.readonly, contacts still import but deals and pipelines are unavailable.',
    ],
  },
  hubspot: {
    label: 'HubSpot',
    fields: ['key'],
    scopes: ['crm.objects.contacts.read', 'crm.objects.deals.read', 'crm.schemas.deals.read'],
    steps: [
      'You need a HubSpot super admin, or a user with Developer tools access.',
      'HubSpot closed creation of new legacy private apps on October 26, 2026. In HubSpot open Development > Keys > Service keys, click Create service key, and add only the read scopes crm.objects.contacts.read, crm.objects.deals.read and crm.schemas.deals.read.',
      'An existing legacy private app still works: Development > Legacy apps > your app > Auth > Show token.',
      'Copy the key (it starts with pat-) and paste it here. Never grant a write scope.',
      'Without the deals scopes, contacts still import but deals and pipelines are unavailable.',
    ],
  },
  twenty: {
    label: 'Twenty',
    fields: ['key', 'twentyOrigin'],
    scopes: ['People read', 'Opportunities read'],
    steps: [
      'In Twenty, go to Settings > Developers > API and create an API key.',
      'Assign a role with read access to People and, for deals, Opportunities.',
      'Copy the key when it is shown. For a self-hosted workspace, enter its HTTPS origin after the server operator has approved it.',
      'If you cannot create a suitably scoped key, export People and Opportunities as CSV instead.',
    ],
  },
} as const

// A failure that is safe to show. Provider text is never put in the message.
class ImportError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfter?: number,
  ) {
    super(message)
  }
}

const isSource = (value: unknown): value is ImportSource =>
  value === 'highlevel' || value === 'hubspot' || value === 'twenty'

function text(value: unknown, max = 500) {
  const raw = typeof value === 'string' ? value : typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max)
}

// Canonical keys are always present. Extra fields appear only when the provider returned a value.
function row(canonical: Row, extra: Row): Row {
  const result: Row = { ...canonical }
  for (const [name, value] of Object.entries(extra)) if (value && !(name in result)) result[name] = value
  return result
}

function wait(seconds: number) {
  if (seconds < 90) return `${seconds} second${seconds === 1 ? '' : 's'}`
  if (seconds < 5400) return `${Math.ceil(seconds / 60)} minutes`
  return `${Math.ceil(seconds / 3600)} hours`
}

async function readBounded(response: Response): Promise<unknown> {
  if (Number(response.headers.get('content-length')) > maxResponseBytes) return null
  const reader = response.body?.getReader()
  if (!reader) return null
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxResponseBytes) {
      await reader.cancel().catch(() => undefined)
      return null
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    return null
  }
}

const number = (value: string | null) =>
  value !== null && value.trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : undefined
const clampSeconds = (value: number) => Math.min(86_400, Math.max(1, Math.ceil(value)))

function rateLimited(source: ImportSource, headers: Headers, body: unknown): ImportError {
  const label = labels[source]
  if (source === 'highlevel') {
    // GoHighLevel sends no Retry-After. Its documented X-RateLimit-* headers carry the numbers.
    const dailyLeft = number(headers.get('x-ratelimit-daily-remaining'))
    const reset = number(headers.get('x-ratelimit-daily-reset'))
    if (dailyLeft === 0) {
      const seconds = reset === undefined ? undefined : clampSeconds(reset / 1000)
      return new ImportError(
        `${label}'s daily API limit for this sub-account is used up.` +
          (seconds ? ` Resume the import from the same page in about ${wait(seconds)}.` : ' Resume the import from the same page tomorrow.'),
        429,
        seconds,
      )
    }
    const interval = number(headers.get('x-ratelimit-interval-milliseconds'))
    const seconds = clampSeconds((interval ?? 10_000) / 1000)
    return new ImportError(
      `${label}'s burst limit (100 requests per 10 seconds) was reached. Wait ${wait(seconds)} and retry the same page.`,
      429,
      seconds,
    )
  }
  const policy = source === 'hubspot' && isObject(body) ? body.policyName : undefined
  if (policy === 'DAILY')
    return new ImportError(
      `${label}'s daily API limit for this account is used up. It resets at midnight in the account's time zone. Resume the import from the same page after that.`,
      429,
    )
  const header = number(headers.get('retry-after'))
  const seconds = clampSeconds(header ?? 10)
  return new ImportError(
    `${label}'s request limit was reached. Wait ${wait(seconds)} and retry the same page.`,
    429,
    seconds,
  )
}

async function send(
  source: ImportSource,
  key: string,
  path: string,
  options: { query?: Record<string, string>; body?: object; need: string; origin?: string },
): Promise<Record<string, unknown>> {
  const label = labels[source]
  const origin = options.origin ?? origins[source]
  const url = new URL(path, origin)
  if (url.origin !== origin) throw new ImportError('Import request was blocked.', 400)
  for (const [name, value] of Object.entries(options.query ?? {})) if (value) url.searchParams.set(name, value)
  let response: Response
  let data: unknown
  try {
    response = await fetch(url.href, {
      method: options.body ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + key,
        Accept: 'application/json',
        ...(source === 'highlevel' ? { Version: highlevelVersion } : {}),
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    })
    data = await readBounded(response)
  } catch {
    throw new ImportError(`${label} did not respond. Try again; the import continues from the same page.`, 502)
  }
  if (!response.ok) {
    const { status } = response
    if (status === 429) throw rateLimited(source, response.headers, data)
    if (status === 401)
      throw new ImportError(
        `${label} rejected the key. Check that it is correct, active and not expired, and that it has the ${options.need} permission.`,
        422,
      )
    if (status === 403)
      throw new ImportError(`${label} denied access. Give the key the read-only ${options.need} permission.`, 422)
    if (status >= 500 || status === 408)
      throw new ImportError(`${label} is unavailable right now (HTTP ${status}). Try again; the import continues from the same page.`, 502)
    throw new ImportError(
      `${label} rejected the request (HTTP ${status}). Check the key, its permissions${source === 'highlevel' ? ' and the Location ID' : ''}.`,
      422,
    )
  }
  if (!isObject(data)) throw new ImportError(`${label} returned an unreadable response. Try again later.`, 502)
  return data
}

// Cursors are opaque to the UI and carry only paging markers from the provider.
const base64 = (value: unknown) => {
  const bytes = new TextEncoder().encode(JSON.stringify(value))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const badCursor = () => new ImportError('The import position is not valid. Restart from the first page.', 400)
function readCursor(cursor: string | undefined): unknown {
  if (!cursor) return undefined
  try {
    const padded = cursor.replace(/-/g, '+').replace(/_/g, '/')
    const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4))
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, (c) => c.charCodeAt(0))))
  } catch {
    throw badCursor()
  }
}
const marker = (value: unknown): value is string | number =>
  (typeof value === 'string' && value.length > 0 && value.length <= 200) ||
  (typeof value === 'number' && Number.isFinite(value))

function ghlContactCursor(cursor: string | undefined): (string | number)[] | undefined {
  const value = readCursor(cursor)
  if (value === undefined) return undefined
  if (!isObject(value) || value.e !== 'c' || !Array.isArray(value.a) || !value.a.length || value.a.length > 4 || !value.a.every(marker))
    throw badCursor()
  return value.a as (string | number)[]
}
function ghlDealCursor(cursor: string | undefined): { startAfter: string | number; startAfterId: string } | undefined {
  const value = readCursor(cursor)
  if (value === undefined) return undefined
  if (!isObject(value) || value.e !== 'd' || !marker(value.a) || typeof value.i !== 'string' || !marker(value.i))
    throw badCursor()
  return { startAfter: value.a, startAfterId: value.i }
}
function hubspotCursor(cursor: string | undefined) {
  if (cursor !== undefined && !/^[\w.:-]{1,200}$/.test(cursor)) throw badCursor()
  return cursor
}

const list = (value: unknown, label: string, source: ImportSource) => {
  if (!Array.isArray(value))
    throw new ImportError(`${labels[source]} returned an unexpected ${label} list. Try again later.`, 502)
  return value.filter(isObject)
}
const joined = (value: unknown) =>
  Array.isArray(value) ? value.map((item) => text(item, 80)).filter(Boolean).slice(0, 50).join(', ') : ''
const fullName = (...parts: string[]) => parts.filter(Boolean).join(' ')

// ---------------------------------------------------------------- GoHighLevel

function ghlContact(c: Record<string, unknown>): Row | undefined {
  const externalId = text(c.id, 100)
  if (!externalId) return
  const first = text(c.firstName, 120)
  const last = text(c.lastName, 120)
  const email = text(c.email, 320)
  const company = text(c.companyName, 300) || text(c.businessName, 300)
  return row(
    {
      externalId,
      name: text(c.contactName, 300) || fullName(first, last) || company || email,
      company,
      phone: text(c.phone, 60),
      email,
      // The search endpoint returns no notes. Notes are a separate per-contact endpoint, so reading
      // them would need one request per contact.
      notes: '',
      tags: joined(c.tags),
    },
    {
      firstName: first,
      lastName: last,
      source: text(c.source, 120),
      address: text(c.address, 300),
      city: text(c.city, 120),
      state: text(c.state, 120),
      postalCode: text(c.postalCode, 40),
      country: text(c.country, 60),
      website: text(c.website, 300),
      timezone: text(c.timezone, 80),
      additionalEmails: Array.isArray(c.additionalEmails) ? joined(c.additionalEmails) : '',
      additionalPhones: Array.isArray(c.additionalPhones) ? joined(c.additionalPhones) : '',
      ownerId: text(c.assignedTo, 100),
      dateAdded: text(c.dateAdded, 60),
      dateUpdated: text(c.dateUpdated, 60),
    },
  )
}

async function highlevelPipelines(conn: Connection): Promise<Pipeline[]> {
  const data = await send('highlevel', conn.key, '/opportunities/pipelines', {
    query: { locationId: conn.locationId ?? '' },
    need: scopes.highlevel.deals,
  })
  const byPosition = (a: Record<string, unknown>, b: Record<string, unknown>) =>
    (typeof a.position === 'number' ? a.position : 0) - (typeof b.position === 'number' ? b.position : 0)
  return list(data.pipelines, 'pipeline', 'highlevel')
    .sort(byPosition)
    .slice(0, 200)
    .flatMap((p) => {
      const id = text(p.id, 100)
      if (!id) return []
      const stages = (Array.isArray(p.stages) ? p.stages.filter(isObject) : []).sort(byPosition).slice(0, 200)
      return [
        {
          id,
          name: text(p.name, 200) || id,
          stages: stages.flatMap((s) => {
            const stageId = text(s.id, 100)
            return stageId ? [{ id: stageId, name: text(s.name, 200) || stageId }] : []
          }),
        },
      ]
    })
}

async function highlevelContacts(conn: Connection, cursor: string | undefined): Promise<Page> {
  const searchAfter = ghlContactCursor(cursor)
  // POST /contacts/search is a read. GoHighLevel's plain GET /contacts list is deprecated.
  const data = await send('highlevel', conn.key, '/contacts/search', {
    body: { locationId: conn.locationId, pageLimit: pageSize, ...(searchAfter ? { searchAfter } : {}) },
    need: scopes.highlevel.contacts,
  })
  const contacts = list(data.contacts, 'contact', 'highlevel')
  const rows = contacts.flatMap((c) => {
    const item = ghlContact(c)
    return item ? [item] : []
  })
  // Without a count to rely on, keep paging until an empty page. That costs one extra request but can
  // never stop early if GoHighLevel returns fewer rows than asked for.
  const last = contacts.at(-1)
  const after = last && Array.isArray(last.searchAfter) ? last.searchAfter : undefined
  const next = after && after.length && after.length <= 4 && after.every(marker) ? base64({ e: 'c', a: after }) : undefined
  return next ? { rows, next } : { rows }
}

async function highlevelDeals(conn: Connection, cursor: string | undefined): Promise<Page> {
  const position = ghlDealCursor(cursor)
  const data = await send('highlevel', conn.key, '/opportunities/search', {
    query: {
      locationId: conn.locationId ?? '',
      limit: String(pageSize),
      status: 'all',
      startAfter: position ? String(position.startAfter) : '',
      startAfterId: position?.startAfterId ?? '',
    },
    need: scopes.highlevel.deals,
  })
  const opportunities = list(data.opportunities, 'opportunity', 'highlevel')
  // Names are a convenience. Any failure except a rate limit falls back to the IDs.
  let names = new Map<string, Pipeline>()
  if (opportunities.length)
    try {
      names = new Map((await highlevelPipelines(conn)).map((p) => [p.id, p]))
    } catch (error) {
      if (error instanceof ImportError && error.status === 429) throw error
    }
  const rows = opportunities.flatMap((o) => {
    const externalId = text(o.id, 100)
    if (!externalId) return []
    const pipelineId = text(o.pipelineId, 100)
    const stageId = text(o.pipelineStageId, 100)
    const pipeline = names.get(pipelineId)
    const contact = isObject(o.contact) ? o.contact : {}
    return [
      row(
        {
          externalId,
          contactExternalId: text(o.contactId, 100) || text(contact.id, 100),
          title: text(o.name, 300),
          pipeline: pipeline?.name ?? pipelineId,
          stage: pipeline?.stages.find((s) => s.id === stageId)?.name ?? stageId,
          value: text(o.monetaryValue, 40),
          notes: '',
        },
        {
          pipelineId,
          stageId,
          status: text(o.status, 40),
          source: text(o.source, 120),
          ownerId: text(o.assignedTo, 100),
          createdAt: text(o.createdAt, 60),
          updatedAt: text(o.updatedAt, 60),
        },
      ),
    ]
  })
  const meta = isObject(data.meta) ? data.meta : {}
  // The nextPageUrl is never followed. Only its paging markers are reused, against the fixed origin.
  const more = typeof meta.nextPageUrl === 'string' && meta.nextPageUrl !== '' && opportunities.length > 0
  const next =
    more && marker(meta.startAfter) && typeof meta.startAfterId === 'string' && marker(meta.startAfterId)
      ? base64({ e: 'd', a: meta.startAfter, i: meta.startAfterId })
      : undefined
  return next ? { rows, next } : { rows }
}

// -------------------------------------------------------------------- HubSpot

const hubspotContactProperties = [
  'firstname', 'lastname', 'email', 'phone', 'mobilephone', 'company', 'jobtitle', 'website', 'address',
  'city', 'state', 'zip', 'country', 'lifecyclestage', 'hs_lead_status', 'hubspot_owner_id', 'createdate',
  'lastmodifieddate',
].join(',')
const hubspotDealProperties = [
  'dealname', 'amount', 'pipeline', 'dealstage', 'closedate', 'description', 'dealtype', 'hubspot_owner_id',
  'createdate', 'hs_lastmodifieddate',
].join(',')

const properties = (record: Record<string, unknown>) => (isObject(record.properties) ? record.properties : {})
const nextAfter = (data: Record<string, unknown>) => {
  const paging = isObject(data.paging) ? data.paging : {}
  const next = isObject(paging.next) ? paging.next : {}
  const after = typeof next.after === 'string' ? next.after : typeof next.after === 'number' ? String(next.after) : ''
  return /^[\w.:-]{1,200}$/.test(after) ? after : undefined
}

async function hubspotPipelines(conn: Connection): Promise<Pipeline[]> {
  const data = await send('hubspot', conn.key, '/crm/v3/pipelines/deals', { need: scopes.hubspot.deals })
  const byOrder = (a: Record<string, unknown>, b: Record<string, unknown>) =>
    (typeof a.displayOrder === 'number' ? a.displayOrder : 0) - (typeof b.displayOrder === 'number' ? b.displayOrder : 0)
  return list(data.results, 'pipeline', 'hubspot')
    .sort(byOrder)
    .slice(0, 200)
    .flatMap((p) => {
      const id = text(p.id, 100)
      if (!id) return []
      const stages = (Array.isArray(p.stages) ? p.stages.filter(isObject) : []).sort(byOrder).slice(0, 200)
      return [
        {
          id,
          name: text(p.label, 200) || id,
          stages: stages.flatMap((s) => {
            const stageId = text(s.id, 100)
            return stageId ? [{ id: stageId, name: text(s.label, 200) || stageId }] : []
          }),
        },
      ]
    })
}

async function hubspotContacts(conn: Connection, cursor: string | undefined): Promise<Page> {
  const data = await send('hubspot', conn.key, '/crm/v3/objects/contacts', {
    query: { limit: String(pageSize), properties: hubspotContactProperties, after: hubspotCursor(cursor) ?? '' },
    need: scopes.hubspot.contacts,
  })
  const rows = list(data.results, 'contact', 'hubspot').flatMap((c) => {
    const externalId = text(c.id, 100)
    if (!externalId) return []
    const p = properties(c)
    const email = text(p.email, 320)
    const phone = text(p.phone, 60)
    const mobile = text(p.mobilephone, 60)
    return [
      row(
        {
          externalId,
          name: fullName(text(p.firstname, 120), text(p.lastname, 120)) || email,
          company: text(p.company, 300),
          phone: phone || mobile,
          email,
          // HubSpot notes are separate engagement records, not contact properties.
          notes: '',
          tags: '',
        },
        {
          firstName: text(p.firstname, 120),
          lastName: text(p.lastname, 120),
          mobilePhone: phone && mobile !== phone ? mobile : '',
          jobTitle: text(p.jobtitle, 200),
          website: text(p.website, 300),
          address: text(p.address, 300),
          city: text(p.city, 120),
          state: text(p.state, 120),
          postalCode: text(p.zip, 40),
          country: text(p.country, 60),
          lifecycleStage: text(p.lifecyclestage, 60),
          leadStatus: text(p.hs_lead_status, 60),
          ownerId: text(p.hubspot_owner_id, 100),
          createdAt: text(p.createdate, 60) || text(c.createdAt, 60),
          updatedAt: text(p.lastmodifieddate, 60) || text(c.updatedAt, 60),
        },
      ),
    ]
  })
  const next = nextAfter(data)
  return next ? { rows, next } : { rows }
}

async function hubspotDeals(conn: Connection, cursor: string | undefined): Promise<Page> {
  const data = await send('hubspot', conn.key, '/crm/v3/objects/deals', {
    query: {
      limit: String(pageSize),
      properties: hubspotDealProperties,
      associations: 'contacts',
      after: hubspotCursor(cursor) ?? '',
    },
    need: scopes.hubspot.deals,
  })
  const deals = list(data.results, 'deal', 'hubspot')
  let names = new Map<string, Pipeline>()
  if (deals.length)
    try {
      names = new Map((await hubspotPipelines(conn)).map((p) => [p.id, p]))
    } catch (error) {
      if (error instanceof ImportError && error.status === 429) throw error
    }
  const rows = deals.flatMap((d) => {
    const externalId = text(d.id, 100)
    if (!externalId) return []
    const p = properties(d)
    const pipelineId = text(p.pipeline, 100)
    const stageId = text(p.dealstage, 100)
    const pipeline = names.get(pipelineId)
    const associations = isObject(d.associations) ? d.associations : {}
    const contacts = isObject(associations.contacts) && Array.isArray(associations.contacts.results)
      ? associations.contacts.results.filter(isObject).map((c) => text(c.id, 100)).filter(Boolean)
      : []
    return [
      row(
        {
          externalId,
          contactExternalId: contacts[0] ?? '',
          title: text(p.dealname, 300),
          pipeline: pipeline?.name ?? pipelineId,
          stage: pipeline?.stages.find((s) => s.id === stageId)?.name ?? stageId,
          value: text(p.amount, 40),
          notes: text(p.description, 2000),
        },
        {
          pipelineId,
          stageId,
          contactExternalIds: contacts.length > 1 ? contacts.slice(0, 20).join(', ') : '',
          closeDate: text(p.closedate, 60),
          dealType: text(p.dealtype, 60),
          ownerId: text(p.hubspot_owner_id, 100),
          createdAt: text(p.createdate, 60) || text(d.createdAt, 60),
          updatedAt: text(p.hs_lastmodifieddate, 60) || text(d.updatedAt, 60),
        },
      ),
    ]
  })
  const next = nextAfter(data)
  return next ? { rows, next } : { rows }
}

// ---------------------------------------------------------------------- Twenty

// The operator controls the exact HTTPS DNS origins. Check again before each read
// so removing an origin also revokes access for existing stored connections.
function twentyOrigin(env: SourceEnv, input: unknown): string {
  if (input === undefined || input === '') return origins.twenty
  if (typeof input === 'string') {
    const candidate = input.trim().toLowerCase().replace(/\/$/, '')
    if (candidate === origins.twenty) return candidate
    const url = URL.parse(candidate)
    const bareDnsOrigin = url && url.origin === candidate &&
      /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(candidate)
    const allowed = env.TWENTY_IMPORT_ALLOWED_ORIGINS?.split(',').some((entry) => entry.trim() === candidate)
    if (bareDnsOrigin && allowed) return candidate
  }
  throw new ImportError('Use Twenty Cloud or an HTTPS origin approved by your server operator.', 400)
}

const twentyPipeline = 'Twenty Opportunities'
const twentyStages = new Map([
  ['NEW', 'New'],
  ['SCREENING', 'Screening'],
  ['MEETING', 'Meeting'],
  ['PROPOSAL', 'Proposal'],
  ['CUSTOMER', 'Customer'],
])

function twentyContact(person: Record<string, unknown>, externalId: string) {
  const name = isObject(person.name) ? person.name : {}
  const emails = isObject(person.emails) ? person.emails : {}
  const phones = isObject(person.phones) ? person.phones : {}
  const firstName = text(name.firstName, 120)
  const lastName = text(name.lastName, 120)
  const email = text(emails.primaryEmail, 320)
  const phone = text(phones.primaryPhoneNumber, 60)
  const callingCode = text(phones.primaryPhoneCallingCode, 8)
  return row({
    externalId, name: fullName(firstName, lastName) || email,
    company: '', phone: phone && !phone.startsWith('+') ? callingCode + phone : phone,
    email, notes: '', tags: '',
  }, {
    firstName, lastName, jobTitle: text(person.jobTitle, 120), city: text(person.city, 120),
    companyId: text(person.companyId, 100), additionalEmails: joined(emails.additionalEmails),
    createdAt: text(person.createdAt, 60), updatedAt: text(person.updatedAt, 60),
  })
}

function twentyDeal(opportunity: Record<string, unknown>, externalId: string) {
  const amount = isObject(opportunity.amount) ? opportunity.amount : {}
  const micros = text(amount.amountMicros, 40)
  const stage = text(opportunity.stage, 100)
  const parts = /^(-?)(\d+)$/.exec(micros)
  const digits = parts?.[2].padStart(7, '0') ?? ''
  const value = parts ? parts[1] + digits.slice(0, -6) + '.' + digits.slice(-6) : ''
  return row({
    externalId, contactExternalId: text(opportunity.pointOfContactId, 100), title: text(opportunity.name, 300),
    pipeline: twentyPipeline, stage: twentyStages.get(stage) ?? stage, value, notes: '',
  }, {
    stageId: stage, currencyCode: text(amount.currencyCode, 10),
    closeDate: text(opportunity.closeDate, 60), companyId: text(opportunity.companyId, 100),
    createdAt: text(opportunity.createdAt, 60), updatedAt: text(opportunity.updatedAt, 60),
  })
}

const twentyId = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
const twentyMarker = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9+/=_-]{1,320}$/.test(value)

async function twentyPage(env: SourceEnv, conn: Connection, entity: Entity, cursor?: string, limit = pageSize): Promise<Page> {
  const position = readCursor(cursor)
  if (position !== undefined && (!isObject(position) || position.e !== entity || !twentyMarker(position.a)))
    throw badCursor()
  const after = isObject(position) ? String(position.a) : ''
  const contacts = entity === 'contacts'
  const collection = contacts ? 'people' : 'opportunities'
  const origin = twentyOrigin(env, conn.twentyOrigin)
  const data = await send('twenty', conn.key, '/rest/' + collection, {
    origin,
    query: {
      limit: String(limit), order_by: 'id[AscNullsLast]', starting_after: after, depth: '0',
      fields: contacts
        ? 'id,name,emails,phones,jobTitle,city,company,createdAt,updatedAt'
        : 'id,name,stage,amount,closeDate,pointOfContact,company,createdAt,updatedAt',
    },
    need: contacts ? 'People read' : 'Opportunities read',
  })
  const payload = isObject(data.data) ? data.data : {}
  const records = list(payload[collection], collection, 'twenty')
  const info = isObject(data.pageInfo) ? data.pageInfo : {}
  const end = info.endCursor
  if (typeof info.hasNextPage !== 'boolean' || (info.hasNextPage && (!records.length || !twentyMarker(end) || end === after)))
    throw new ImportError('Twenty returned an invalid import position. Try again or use a CSV export.', 502)
  const map = contacts ? twentyContact : twentyDeal
  const rows = records.slice(0, limit).flatMap((record) => twentyId(record.id) ? [map(record, record.id)] : [])
  return info.hasNextPage ? { rows, next: base64({ e: entity, a: end }) } : { rows }
}

// --------------------------------------------------------------------- storage

async function load(env: SourceEnv, source: ImportSource): Promise<Connection | null> {
  let stored: string | null
  try {
    stored = await readSecret(env, secretNames[source])
  } catch (error) {
    // A missing CREDENTIALS_KEY is the operator's to fix. An unreadable row is treated as not connected.
    if (error instanceof HttpError) throw error
    return null
  }
  if (!stored) return null
  try {
    const value: unknown = JSON.parse(stored)
    if (isObject(value) && typeof value.key === 'string' && value.key)
      return {
        key: value.key,
        ...(typeof value.locationId === 'string' ? { locationId: value.locationId } : {}),
        ...(typeof value.twentyOrigin === 'string' ? { twentyOrigin: value.twentyOrigin } : {}),
      }
  } catch {
    // Fall through to not connected.
  }
  return null
}

const status = (conn: Connection | null) => ({
  connected: Boolean(conn),
  ...(conn?.locationId ? { locationId: conn.locationId } : {}),
  ...(conn?.twentyOrigin ? { twentyOrigin: conn.twentyOrigin } : {}),
})

async function connect(env: SourceEnv, source: ImportSource, input: Record<string, unknown>) {
  if ((env.CREDENTIALS_KEY?.length ?? 0) < 32)
    throw new HttpError(503, 'Set CREDENTIALS_KEY to a random secret of at least 32 characters on your server.')
  const key = typeof input.key === 'string' ? input.key.trim() : ''
  if (!/^[\x21-\x7e]{16,2048}$/.test(key))
    throw new ImportError(`Paste the ${labels[source]} key exactly as shown, without spaces or line breaks.`, 400)
  let locationId: string | undefined
  if (source === 'highlevel') {
    locationId = typeof input.locationId === 'string' ? input.locationId.trim() : ''
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(locationId)) throw new ImportError('Enter the GoHighLevel Location ID.', 400)
  }
  const origin = source === 'twenty' ? twentyOrigin(env, input.twentyOrigin) : undefined
  const conn: Connection = { key, ...(locationId ? { locationId } : {}), ...(origin ? { twentyOrigin: origin } : {}) }
  // One read-only request proves the key (and Location ID) before anything is stored.
  if (source === 'highlevel')
    await send('highlevel', key, '/contacts/search', {
      body: { locationId, pageLimit: 1 },
      need: scopes.highlevel.contacts,
    })
  else if (source === 'twenty')
    await twentyPage(env, conn, 'contacts', undefined, 1)
  else
    await send('hubspot', key, '/crm/v3/objects/contacts', {
      query: { limit: '1' },
      need: scopes.hubspot.contacts,
    })
  await (await seal(env, secretNames[source], JSON.stringify(conn))).run()
  return status(conn)
}

async function action(env: SourceEnv, input: Record<string, unknown>) {
  const source = input.source
  if (!isSource(source)) throw new HttpError(400, 'Choose GoHighLevel, HubSpot or Twenty.')
  const name = input.action
  if (name === 'connect') return connect(env, source, input)
  if (name === 'disconnect') {
    await env.DB.prepare('DELETE FROM provider_credentials WHERE name=?').bind(secretNames[source]).run()
    return status(null)
  }
  if (name === 'status') return status(await load(env, source))
  if (name !== 'page' && name !== 'pipelines') throw new HttpError(400, 'Unknown import action.')

  const conn = await load(env, source)
  if (!conn) throw new ImportError(`Connect ${labels[source]} first.`, 409)
  if (input.locationId !== undefined && input.locationId !== null && input.locationId !== '' && input.locationId !== conn.locationId)
    throw new ImportError('The Location ID does not match the connected account.', 400)
  if (name === 'pipelines' && source === 'twenty') {
    twentyOrigin(env, conn.twentyOrigin)
    return {
      pipelines: [{ id: 'twenty-opportunities', name: twentyPipeline,
        stages: Array.from(twentyStages, ([id, name]) => ({ id, name })),
      }],
    }
  }
  if (name === 'pipelines')
    return { pipelines: source === 'highlevel' ? await highlevelPipelines(conn) : await hubspotPipelines(conn) }

  const entity: Entity | undefined =
    input.entity === undefined || input.entity === 'contacts' ? 'contacts' : input.entity === 'deals' ? 'deals' : undefined
  if (!entity) throw new HttpError(400, 'Import contacts or deals.')
  if (input.cursor !== undefined && (typeof input.cursor !== 'string' || input.cursor.length > 600)) throw badCursor()
  const cursor = typeof input.cursor === 'string' && input.cursor ? input.cursor : undefined
  if (source === 'twenty') return twentyPage(env, conn, entity, cursor)
  if (source === 'highlevel')
    return entity === 'contacts' ? highlevelContacts(conn, cursor) : highlevelDeals(conn, cursor)
  return entity === 'contacts' ? hubspotContacts(conn, cursor) : hubspotDeals(conn, cursor)
}

export async function importSourceRoute(request: Request, env: Env, auth: AuthContext): Promise<Response> {
  requireSameOrigin(request)
  if (new URL(request.url).pathname !== '/api/import/source') throw new HttpError(404, 'Endpoint not found.')
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST.')
  if (auth.member.role !== 'admin') throw new HttpError(403, 'Administrator access required.')
  const input = await readJsonObject(request, 4096)
  try {
    return json(await action(env as SourceEnv, input))
  } catch (error) {
    if (!(error instanceof ImportError)) throw error
    // The client's own cursor is returned with retryable failures so the import can resume exactly there.
    const cursor = typeof input.cursor === 'string' && input.cursor.length <= 600 ? input.cursor : undefined
    const retryable = error.status === 429 || error.status === 502
    return json(
      {
        error: error.message,
        ...(error.retryAfter ? { retryAfter: error.retryAfter } : {}),
        ...(retryable && cursor ? { cursor } : {}),
      },
      error.status,
      error.retryAfter ? { 'Retry-After': String(error.retryAfter) } : undefined,
    )
  }
}
