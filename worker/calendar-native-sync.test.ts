import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { Miniflare } from 'miniflare'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyWorkspace, type CalendarEvent, type Member, type Workspace } from '../src/model'
import {
  calendarNativeSyncCallback,
  calendarNativeSyncRoute,
  syncNativeCalendarAccounts,
  type CalendarNativeEnv,
} from './calendar-native-sync'
import { digest, HttpError, newToken } from './http'
import { mailMigrations, testDatabase } from './mail-fixture'
import { requireWorkspace } from './platform'

const origin = 'https://crm.example.org'
const base = Date.now() + 10 * 86_400_000
const at = (hours: number) => new Date(Math.floor(base / 1000) * 1000 + hours * 3_600_000).toISOString()
const members: Member[] = ['host', 'other', 'blocked'].map((id) => ({
  id,
  name: id,
  email: id + '@example.org',
  active: true,
  quotaGB: 1,
  access: id === 'blocked' ? [] : ['Calendar'],
  role: 'member',
}))
const event: CalendarEvent = {
  id: 'appointment',
  title: 'Planning',
  notes: 'PRIVATE',
  shared: false,
  memberId: 'host',
  start: at(0),
  end: at(1),
}
vi.setConfig({ testTimeout: 20_000 })
const schema = mailMigrations
  .map((file) => readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'))
  .join('\n')
/** The shared fixture's batch has no change counts. D1 reports them, and pulls depend on them. */
function database(sqlite: DatabaseSync) {
  const d1 = testDatabase(sqlite)
  d1.batch = async (statements: D1PreparedStatement[]) => {
    const output = []
    for (const statement of statements) {
      const { results } = await statement.all()
      const { n } = sqlite.prepare('SELECT changes() AS n').get() as { n: number }
      output.push({ results, meta: { changes: n } })
    }
    return output as never
  }
  return d1
}
type ProviderName = 'google' | 'microsoft'
type Row = Record<string, any>
type Request_ = { method: string; url: URL; headers: Headers; body: string }

let env: CalendarNativeEnv, db: DatabaseSync
let store: Map<string, Row>, sent: Request_[], version: number
let intercept: ((r: Request_) => Response | 'lose-answer' | undefined) | undefined
let tokenLife: number
let provider: ProviderName

const setEvents = (events: CalendarEvent[]) =>
  db
    .prepare("UPDATE workspace_state SET document=json_set(document,'$.events',json(?)), revision=revision+1")
    .run(JSON.stringify(events))
const currentEvents = async () => (await requireWorkspace(env)).workspace.events
const links = () => db.prepare('SELECT * FROM calendar_native_links ORDER BY event_id').all() as Row[]
const account = () => db.prepare('SELECT * FROM calendar_native_accounts').get() as Row | undefined
const writes = () =>
  sent.filter((r) => r.method !== 'GET' && !/token|revoke/.test(r.url.pathname)).map((r) => r.method)
const only = () => [...store.values()][0]

/** What a member would do in Google or Microsoft directly. */
function touch(id: string, patch: Row) {
  const row = store.get(id)!
  Object.assign(row, patch)
  row[provider === 'google' ? 'etag' : '@odata.etag'] = '"v' + ++version + '"'
}
const native = (id: string, title: string, start: string, end: string, more: Row = {}): Row =>
  provider === 'google'
    ? {
        id,
        etag: '"v1"',
        summary: title,
        start: { dateTime: start },
        end: { dateTime: end },
        organizer: { self: true },
        ...more,
      }
    : {
        id,
        '@odata.etag': '"v1"',
        subject: title,
        type: 'singleInstance',
        isOrganizer: true,
        attendees: [],
        start: { dateTime: start.slice(0, 23), timeZone: 'UTC' },
        end: { dateTime: end.slice(0, 23), timeZone: 'UTC' },
        ...more,
      }
const renamed = (title: string) => (provider === 'google' ? { summary: title } : { subject: title })

function answer(r: Request_): Response {
  const { pathname, searchParams, hostname } = r.url
  if (pathname.endsWith('/token'))
    return Response.json({
      access_token: 'access-token',
      refresh_token: 'refresh-token',
      expires_in: tokenLife,
      scope:
        provider === 'google'
          ? 'https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events.owned'
          : 'https://graph.microsoft.com/Calendars.ReadWrite',
    })
  if (pathname.endsWith('/revoke')) return new Response('')
  expect(r.headers.get('Authorization')).toBe('Bearer access-token')
  expect(hostname).toBe(provider === 'google' ? 'www.googleapis.com' : 'graph.microsoft.com')
  if (pathname.endsWith('/calendarList'))
    return Response.json({
      items: [
        { id: 'work', summary: 'Work', accessRole: 'owner', primary: true },
        { id: 'second', summary: 'Second', accessRole: 'owner' },
        { id: 'team', summary: 'Team', accessRole: 'reader' },
      ],
    })
  if (pathname.endsWith('/me/calendars'))
    return Response.json({
      value: [
        { id: 'work', name: 'Work', canEdit: true, isDefaultCalendar: true, owner: { address: 'Me@x.org' } },
        { id: 'second', name: 'Second', canEdit: true, owner: { address: 'me@x.org' } },
        { id: 'boss', name: 'Boss', canEdit: true, owner: { address: 'boss@x.org' } },
      ],
    })
  expect(pathname).toMatch(/\/calendars\/(work|second)\//)
  const tag = provider === 'google' ? 'etag' : '@odata.etag'
  const id = pathname.match(/\/events\/(.+)$/)?.[1]
  if (id) {
    const row = store.get(decodeURIComponent(id))
    if (!row) return new Response('', { status: 404 })
    if (r.method === 'GET') return Response.json(row)
    if (r.headers.get('If-Match') !== row[tag]) return new Response('', { status: 412 })
    if (r.method === 'DELETE') {
      store.delete(row.id)
      return new Response(null, { status: 204 })
    }
    touch(row.id, JSON.parse(r.body))
    return Response.json(row)
  }
  if (r.method === 'POST') {
    const body = JSON.parse(r.body)
    const newId = body.id ?? 'ms-' + ++version
    if (store.has(newId)) return new Response('', { status: 409 })
    store.set(newId, { ...native(newId, '', at(0), at(1)), ...body, id: newId })
    return Response.json(store.get(newId), { status: 201 })
  }
  let found = [...store.values()]
  const privateFilter = searchParams.get('privateExtendedProperty')?.split('=')
  if (privateFilter)
    found = found.filter((x) => x.extendedProperties?.private?.[privateFilter[0]] === privateFilter[1])
  const filter = searchParams.get('$filter')
  if (filter) found = found.filter((x) => filter.includes(`'${x.singleValueExtendedProperties?.[0]?.value}'`))
  return Response.json({ items: found, value: found })
}

async function call(body?: Row, who = 0, query = '') {
  const state = await requireWorkspace(env)
  const member = state.workspace.members[who]
  try {
    const res = await calendarNativeSyncRoute(
      new Request(origin + '/api/calendar-native-sync' + query, {
        method: body ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify({ provider, ...body }) : undefined,
      }),
      env,
      { member, state, sessionHash: await digest('session-' + member.id) },
    )
    return { status: res.status, headers: res.headers, data: (await res.json()) as Row }
  } catch (e) {
    if (!(e instanceof HttpError)) throw e
    return { status: e.status, headers: new Headers(), data: { error: e.message } as Row }
  }
}
const status = async (who = 0, query = '') => {
  const { data } = await call(undefined, who, query)
  return { ...data.accounts.find((a: Row) => a.provider === provider), events: data.events } as Row
}
async function start() {
  const res = await call({ action: 'connect' })
  expect(res.status).toBe(200)
  const url = new URL(res.data.url)
  const cookie = res.headers.get('set-cookie')!
  return {
    url,
    cookie,
    back: (jar = cookie.split(';')[0], query = 'code=code&state=' + url.searchParams.get('state')) =>
      calendarNativeSyncCallback(
        new Request(origin + `/api/calendar-native-sync/${provider}/callback?` + query, {
          headers: { Cookie: jar },
        }),
        env,
      ).then((r) => r.headers.get('location')),
  }
}
async function connect() {
  expect(await (await start()).back()).toContain(provider + '-connected')
  expect((await call({ action: 'select', calendarId: 'work' })).status).toBe(200)
}
const sync = () => call({ action: 'sync' })
const syncOk = async () => expect(await sync()).toMatchObject({ status: 200 })
const issue = async () => (await status()).issues[0] as Row
const choose = async (choice: string) => {
  const i = await issue()
  return call({ action: 'resolve', eventId: i.eventId, state: i.state, etag: i.etag, choice })
}

async function seed(target: DatabaseSync) {
  const workspace: Workspace = { ...emptyWorkspace(), members, events: [event] }
  target
    .prepare('INSERT INTO workspace_state VALUES(1,?,1,?,?)')
    .run(JSON.stringify(workspace), 'fixture', new Date().toISOString())
  for (const m of members)
    target
      .prepare(
        'INSERT INTO member_sessions(token_hash,member_id,member_email,created_at,expires_at) VALUES(?,?,?,?,?)',
      )
      .run(
        await digest('session-' + m.id),
        m.id,
        m.email,
        new Date().toISOString(),
        new Date(Date.now() + 360_000).toISOString(),
      )
}

describe.each<ProviderName>(['google', 'microsoft'])('native calendar sync (%s)', (name) => {
  beforeAll(() => {
    db = new DatabaseSync(':memory:')
    db.exec(schema)
  })
  afterAll(() => db.close())
  beforeEach(async () => {
    provider = name
    store = new Map()
    sent = []
    version = 1
    tokenLife = 3600
    intercept = undefined
    for (const table of ['workspace_state', 'member_sessions', 'calendar_native_oauth'])
      db.exec('DELETE FROM ' + table)
    db.exec('DELETE FROM calendar_native_accounts; DELETE FROM calendar_native_links')
    await seed(db)
    env = {
      DB: database(db),
      PUBLIC_URL: origin,
      CREDENTIALS_KEY: newToken(),
      CALENDAR_GOOGLE_CLIENT_ID: 'client',
      CALENDAR_GOOGLE_CLIENT_SECRET: 'client-secret',
      CALENDAR_MICROSOFT_CLIENT_ID: 'client',
      CALENDAR_MICROSOFT_CLIENT_SECRET: 'client-secret',
    } as CalendarNativeEnv
    vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
      const r = {
        method: init.method ?? 'GET',
        url: new URL(input),
        headers: new Headers(init.headers),
        body: String(init.body ?? ''),
      }
      sent.push(r)
      expect(init.redirect).toBe('manual')
      const special = intercept?.(r)
      if (special instanceof Response) return special
      const normal = answer(r)
      if (special === 'lose-answer') throw new TypeError('connection lost')
      return normal
    })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('asks for calendar scopes only, uses PKCE and encrypts access', async () => {
    const { url, cookie, back } = await start()
    const scope = url.searchParams.get('scope')!
    expect(scope).toBe(
      name === 'google'
        ? 'https://www.googleapis.com/auth/calendar.events.owned https://www.googleapis.com/auth/calendar.calendarlist.readonly'
        : 'https://graph.microsoft.com/Calendars.ReadWrite offline_access',
    )
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.href).not.toContain('client-secret')
    expect(url.href).not.toContain(cookie.split(/[=;]/)[1])
    expect(cookie).toMatch(/HttpOnly; Secure; SameSite=Lax/)
    expect(await back()).toContain('-connected')
    expect(new URLSearchParams(sent[0].body).get('code_verifier')).toBe(cookie.split(/[=;]/)[1])
    expect(JSON.stringify(account())).not.toMatch(/access-token|refresh-token/)
    // Nothing syncs until the member picks a calendar.
    expect((await sync()).status).toBe(409)
    expect(writes()).toEqual([])
    const { calendars } = (await call({ action: 'calendars' })).data
    expect(calendars.map((c: Row) => c.id)).toEqual(['work', 'second'])
    const foreign = name === 'google' ? 'team' : 'boss'
    expect((await call({ action: 'select', calendarId: foreign })).status).toBe(404)
  })

  it('rejects replayed, stolen, expired and revoked sign-ins', async () => {
    const first = await start()
    expect(await first.back('')).toContain('-failed')
    expect(await first.back()).toContain('-connected')
    expect(await first.back()).toContain('-failed')
    const expired = await start()
    db.exec('UPDATE calendar_native_oauth SET expires=0')
    expect(await expired.back()).toContain('-failed')
    const denied = await start()
    const state = denied.url.searchParams.get('state')
    expect(await denied.back(undefined, 'error=access_denied&state=' + state)).toContain('-failed')
    expect(await denied.back()).toContain('-failed')
    const revoked = await start()
    db.exec("UPDATE member_sessions SET revoked_at='now'")
    expect(await revoked.back()).toContain('-failed')
    expect(sent.length).toBe(1)
  })

  it('refuses a grant without calendar access, and members without Calendar', async () => {
    intercept = () =>
      Response.json({ access_token: 'x', refresh_token: 'y', expires_in: 60, scope: 'openid email' })
    expect(await (await start()).back()).toContain('-failed')
    expect(account()).toBeUndefined()
    expect((await call(undefined, 2)).status).toBe(403)
    expect((await call({ action: 'sync' }, 1)).status).toBe(409)
    delete env.CALENDAR_GOOGLE_CLIENT_SECRET
    delete env.CALENDAR_MICROSOFT_CLIENT_SECRET
    expect((await call({ action: 'connect' })).status).toBe(503)
  })

  it('copies CRM events without notes or guests, then syncs edits both ways', async () => {
    await connect()
    expect((await sync()).status).toBe(200)
    expect(store.size).toBe(1)
    const created = sent.find((r) => r.method === 'POST' && r.url.pathname.endsWith('/events'))!
    expect(created.body).not.toMatch(/PRIVATE|attendees|conference/)
    if (name === 'google') expect(created.url.searchParams.get('sendUpdates')).toBe('none')
    expect((await sync()).status).toBe(200)
    expect(writes()).toEqual(['POST'])

    setEvents([{ ...event, title: 'Renamed in CRM' }])
    await syncOk()
    expect(only()).toMatchObject(renamed('Renamed in CRM'))
    expect(writes()).toEqual(['POST', 'PATCH'])

    touch(only().id, renamed('Renamed in calendar'))
    await syncOk()
    expect(await currentEvents()).toEqual([{ ...event, title: 'Renamed in calendar' }])
    await syncOk()
    expect(writes()).toEqual(['POST', 'PATCH'])
    // Another member sees no account or events.
    expect(await status(1)).toMatchObject({ connected: false, issues: [], events: [] })
  })

  it('never makes a second copy after a lost answer', async () => {
    await connect()
    intercept = (r) => (r.method === 'POST' && r.url.pathname.endsWith('/events') ? 'lose-answer' : undefined)
    expect((await sync()).status).toBe(409)
    expect(store.size).toBe(1)
    expect(links()[0].state).toBe('pending')
    intercept = undefined
    db.exec('UPDATE calendar_native_accounts SET next_sync=0')
    expect((await sync()).status).toBe(200)
    expect(store.size).toBe(1)
    expect(links()[0].state).toBe('synced')
    expect(writes()).toEqual(['POST'])
    // Reconnecting adopts the same copy.
    expect((await call({ action: 'disconnect' })).data).toEqual({ revoked: name === 'google' })
    expect(links()).toEqual([])
    expect(store.size).toBe(1)
    await connect()
    await syncOk()
    expect(writes()).toEqual(['POST'])
    expect(links()[0].state).toBe('synced')
  })

  it.each([
    ['crm', 'CRM side'],
    ['calendar', 'Calendar side'],
  ])('holds conflicting edits for the member (%s)', async (choice, title) => {
    await connect()
    await syncOk()
    setEvents([{ ...event, title: 'CRM side' }])
    touch(only().id, renamed('Calendar side'))
    await syncOk()
    expect(writes()).toEqual(['POST'])
    expect((await currentEvents())[0].title).toBe('CRM side')
    expect(await issue()).toMatchObject({ state: 'conflict', remote: { title: 'Calendar side' } })
    // A choice made against an older version is refused.
    const stale = { action: 'resolve', eventId: event.id, state: 'conflict', etag: 'old', choice }
    expect((await call(stale)).status).toBe(409)
    expect((await choose(choice)).status).toBe(200)
    await syncOk()
    expect((await currentEvents())[0].title).toBe(title)
    expect(only()).toMatchObject(renamed(title))
    expect(links()[0].state).toBe('synced')
  })

  it('keeps a calendar edit that lands during a CRM update', async () => {
    await connect()
    await syncOk()
    setEvents([{ ...event, title: 'CRM side' }])
    intercept = (r) => {
      if (r.method === 'PATCH') touch(only().id, renamed('Late edit'))
      return undefined
    }
    await syncOk()
    expect(only()).toMatchObject(renamed('Late edit'))
    intercept = undefined
    await syncOk()
    expect((await issue()).state).toBe('conflict')
  })

  it('discards a calendar change when the workspace moved on', async () => {
    await connect()
    await syncOk()
    touch(only().id, renamed('Calendar side'))
    intercept = (r) => {
      if (r.method === 'GET' && /calendarView|\/events$/.test(r.url.pathname))
        setEvents([{ ...event, notes: 'Saved meanwhile' }])
      return undefined
    }
    await syncOk()
    expect(await currentEvents()).toMatchObject([{ title: 'Planning', notes: 'Saved meanwhile' }])
    intercept = undefined
    await syncOk()
    expect(await currentEvents()).toMatchObject([{ title: 'Calendar side', notes: 'Saved meanwhile' }])
  })

  it('never writes to a copy that gained guests', async () => {
    await connect()
    await syncOk()
    touch(only().id, { attendees: [{ email: 'guest@example.org' }] })
    setEvents([{ ...event, title: 'CRM side' }])
    await syncOk()
    expect(await issue()).toMatchObject({ state: 'conflict', remote: { locked: true } })
    expect((await choose('crm')).status).toBe(409)
    expect((await choose('stop')).status).toBe(200)
    setEvents([])
    await syncOk()
    expect(store.size).toBe(1)
    expect(writes()).toEqual(['POST'])
  })

  it('keeps the CRM event when its copy disappears', async () => {
    await connect()
    await syncOk()
    store.clear()
    await syncOk()
    expect(await currentEvents()).toEqual([event])
    expect((await issue()).state).toBe('missing')
    expect(writes()).toEqual(['POST'])
    expect((await choose('crm')).status).toBe(200)
    await syncOk()
    expect(store.size).toBe(1)
    expect(links()[0].state).toBe('synced')
  })

  it('removes an unchanged copy, keeps an edited one and holds mass deletions', async () => {
    await connect()
    await syncOk()
    setEvents([])
    await syncOk()
    expect(store.size).toBe(0)
    setEvents([event])
    await syncOk()
    touch(only().id, renamed('Edited there'))
    setEvents([])
    await syncOk()
    expect(store.size).toBe(1)
    expect(links()).toEqual([])

    store.clear()
    setEvents(Array.from({ length: 11 }, (_, i) => ({ ...event, id: 'e' + i, title: 'Event ' + i })))
    for (let i = 0; i < 3; i++) await syncOk()
    expect(store.size).toBe(11)
    setEvents([])
    await syncOk()
    expect(store.size).toBe(11)
    expect((await status()).heldDeletions).toBe(11)
    await call({ action: 'keep_copies' })
    await syncOk()
    expect(store.size).toBe(11)
  })

  it('shows and edits other calendar events with version checks', async () => {
    await connect()
    await syncOk()
    store.set('outside', native('outside', 'Dentist', at(3), at(4)))
    store.set('meeting', native('meeting', 'Client call', at(5), at(6), { attendees: [{ email: 'a@b.c' }] }))
    const view = `?from=${at(-24)}&to=${at(24)}`
    const shown = (await status(0, view)).events as Row[]
    expect(shown.map((e) => [e.title, e.native.editable])).toEqual([
      ['Dentist', true],
      ['Client call', false],
    ])
    const change = { title: 'Dentist moved', start: at(4), end: at(5) }
    const { id, etag } = shown[0].native
    expect((await call({ action: 'update', id, etag: 'old', ...change })).status).toBe(409)
    expect((await call({ action: 'update', id, etag, ...change })).status).toBe(200)
    expect(store.get('outside')).toMatchObject(renamed('Dentist moved'))
    expect((await call({ action: 'update', id, etag, ...change })).status).toBe(409)
    const locked = shown[1].native
    expect((await call({ action: 'remove', id: locked.id, etag: locked.etag })).status).toBe(409)
    expect((await call({ action: 'remove', id: links()[0].remote_id, etag: 'x' })).status).toBe(409)
    const tag = store.get('outside')![name === 'google' ? 'etag' : '@odata.etag']
    expect((await call({ action: 'remove', id, etag: tag })).status).toBe(200)
    expect(store.has('outside')).toBe(false)
    expect(await currentEvents()).toEqual([event])
  })

  it('stops on revoked access and backs off on rate limits', async () => {
    tokenLife = 60
    await connect()
    intercept = () =>
      new Response('{"error":"private detail"}', { status: 429, headers: { 'Retry-After': '900' } })
    const limited = await sync()
    expect(limited.status).toBe(409)
    expect(JSON.stringify(limited.data)).not.toContain('private detail')
    expect(account()!.next_sync).toBeGreaterThan(Date.now() + 800_000)
    const before = sent.length
    await syncNativeCalendarAccounts(env)
    expect(sent.length).toBe(before)
    db.exec('UPDATE calendar_native_accounts SET next_sync=0')
    intercept = () => Response.json({ error: 'invalid_grant' }, { status: 400 })
    await syncNativeCalendarAccounts(env)
    expect(account()!.status).toBe('reconnect')
    expect(writes()).toEqual([])
  })

  it('runs on schedule, once at a time, and ends with Calendar access', async () => {
    await connect()
    await Promise.all([syncNativeCalendarAccounts(env), syncNativeCalendarAccounts(env)])
    expect(store.size).toBe(1)
    expect(writes()).toEqual(['POST'])
    setEvents([{ ...event, title: 'After access ended' }])
    db.prepare(
      "UPDATE workspace_state SET document=json_set(document,'$.members[0].access',json('[]'))",
    ).run()
    db.exec('UPDATE calendar_native_accounts SET next_sync=0')
    await syncNativeCalendarAccounts(env)
    expect(writes()).toEqual(['POST'])
    expect(account()).toBeUndefined()
    expect(links()).toEqual([])
  })

  it('stops before writing when the account is removed mid-run', async () => {
    await connect()
    intercept = (r) => {
      if (r.method === 'GET') db.exec('DELETE FROM calendar_native_accounts')
      return undefined
    }
    expect((await sync()).status).toBe(409)
    expect(writes()).toEqual([])
  })

  it('changing calendars starts fresh and leaves earlier copies', async () => {
    await connect()
    await syncOk()
    expect((await call({ action: 'select', calendarId: 'work' })).status).toBe(200)
    expect(links().length).toBe(1)
    expect((await call({ action: 'select', calendarId: 'second' })).status).toBe(200)
    expect(links()).toEqual([])
    expect(account()).toMatchObject({ calendar_id: 'second', status: 'ok' })
    expect(writes()).toEqual(['POST'])
  })
})

it('runs its queries on local D1', async () => {
  provider = 'google'
  store = new Map()
  sent = []
  version = 1
  tokenLife = 60
  intercept = undefined
  const local = new DatabaseSync(':memory:')
  local.exec(schema)
  await seed(local)
  const mf = new Miniflare({
    enableDevRegistry: false,
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          name: 'calendars',
          compatibilityDate: '2026-12-01',
          manifest: {
            mainModule: 'worker.js',
            modules: {
              'worker.js': { type: 'esm', contents: 'export default {fetch(){return new Response()}}' },
            },
          },
          env: { DB: { type: 'd1', id: 'calendars' } },
        },
      },
    ],
  })
  try {
    const d1 = (await mf.getD1Database('DB')) as unknown as D1Database
    // Copy the finished schema, so this does not depend on how other migrations are split.
    for (const { sql } of local
      .prepare(
        "SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND type IN ('table','index') ORDER BY type DESC",
      )
      .all() as { sql: string }[])
      await d1.prepare(sql).run()
    for (const table of ['workspace_state', 'member_sessions'])
      for (const row of local.prepare('SELECT * FROM ' + table).all())
        await d1
          .prepare(`INSERT INTO ${table}(${Object.keys(row)}) VALUES(${Object.keys(row).map(() => '?')})`)
          .bind(...Object.values(row))
          .run()
    env = {
      DB: d1,
      PUBLIC_URL: origin,
      CREDENTIALS_KEY: newToken(),
      CALENDAR_GOOGLE_CLIENT_ID: 'client',
      CALENDAR_GOOGLE_CLIENT_SECRET: 'client-secret',
    } as CalendarNativeEnv
    vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
      const r = {
        method: init.method ?? 'GET',
        url: new URL(input),
        headers: new Headers(init.headers),
        body: String(init.body ?? ''),
      }
      sent.push(r)
      return answer(r)
    })
    await connect()
    expect((await sync()).status).toBe(200)
    touch(only().id, { summary: 'From Google' })
    expect((await sync()).status).toBe(200)
    expect((await currentEvents())[0].title).toBe('From Google')
    expect((await call({ action: 'keep_copies' })).status).toBe(200)
    expect((await call({ action: 'disconnect' })).data).toEqual({ revoked: true })
  } finally {
    vi.unstubAllGlobals()
    await mf.dispose()
    local.close()
  }
}, 30_000)
