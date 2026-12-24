import { it, expect, vi, afterEach } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync } from 'node:fs'
import { testDatabase } from './mail-fixture'
import { calendarSyncRoute, syncAccount } from './calendar-sync'
import { calendarRoute, owner } from './calendar-links'
import { digest } from './http'
import { syncedConflict } from './calendar-sync-store'
import { google, parseXml } from './calendar-providers'
import { plan } from './calendar-sync-engine'
import worker from './index'
import { fakeCalDav, fakeEvent, fakeOrigin } from '../scripts/fake-caldav.mjs'

afterEach(() => vi.unstubAllGlobals())

const hour = 3600000
const at = (hours) => new Date(Math.ceil(Date.now() / hour) * hour + hours * hour).toISOString()

function setup() {
  const db = new DatabaseSync(':memory:')
  const folder = new URL('../migrations/', import.meta.url)
  for (const name of readdirSync(folder).sort()) db.exec(readFileSync(new URL(name, folder), 'utf8'))
  const env = { DB: testDatabase(db), CREDENTIALS_KEY: crypto.randomUUID(), CALDAV_ORIGINS: fakeOrigin }
  const member = {
    id: 'm1',
    name: 'Alex',
    email: 'alex@example.com',
    role: 'member',
    active: true,
    access: ['Calendar'],
  }
  db.prepare(
    'INSERT OR REPLACE INTO workspace_state (id, document, revision, updated_at, last_write) VALUES (1,?,1,?,?)',
  ).run(
    JSON.stringify({ members: [member], events: [], contacts: [], deals: [] }),
    new Date().toISOString(),
    'seed',
  )
  const fake = fakeCalDav({
    names: { work: 'Work', home: 'Home' },
    calendars: { work: {}, home: {} },
  })
  const requests = []
  vi.stubGlobal('fetch', (url, init) => {
    requests.push({ url: String(url), ...init })
    return fake.handle(url, init)
  })
  const route = async (body) =>
    (
      await calendarSyncRoute(
        new Request('https://crm.example.com/api/calendar-sync', {
          method: body ? 'POST' : 'GET',
          headers: { 'Content-Type': 'application/json' },
          body: body && JSON.stringify(body),
        }),
        env,
        { member },
      )
    ).json()
  const { work, home } = fake.store.calendars
  const choose = async (name, mode, detail = 'busy') => {
    const c = (await route()).calendars.find((x) => x.name === name)
    return route({ action: 'set', connection: c.connection, kind: c.kind, remote: c.remote, mode, detail })
  }
  const connect = () =>
    route({ action: 'caldav', server: fakeOrigin, username: 'alex', password: 'sample-password' })
  const sync = async () => syncAccount(env, await owner(member))
  return { db, env, member, fake, work, home, requests, route, choose, connect, sync }
}
const mirrors = (calendar) => Object.values(calendar).filter((ics) => ics.includes('UID:emcs0'))

it('mirrors as Busy, follows moves, keeps deletions and cascades from the source', async () => {
  const t = setup()
  t.work['a.ics'] = fakeEvent('a', 'Secret merger', at(24), at(25), [
    'LOCATION:Room 9',
    'ATTENDEE;CN=Guest:mailto:guest@example.org',
    'ORGANIZER:mailto:alex@example.org',
  ])
  await t.connect()
  expect(JSON.stringify(t.db.prepare('SELECT * FROM provider_credentials').all())).not.toContain(
    'sample-password',
  )
  await t.choose('Work', 'both')
  await t.choose('Home', 'both')
  let copy = mirrors(t.home)[0]
  expect(copy).toContain('SUMMARY:Busy')
  expect(copy).not.toMatch(/merger|Room 9|guest|ATTENDEE|ORGANIZER/i)
  await t.sync()
  expect(mirrors(t.home)).toHaveLength(1)
  expect(mirrors(t.work)).toHaveLength(0)

  await t.choose('Home', 'both', 'full')
  copy = mirrors(t.home)[0]
  expect(copy).toContain('SUMMARY:Secret merger')
  expect(copy).toContain('Guests: Guest')
  expect(copy).not.toMatch(/^(ATTENDEE|ORGANIZER)/m)

  t.work['a.ics'] = fakeEvent('a', 'Secret merger', at(30), at(31))
  await t.sync()
  expect(mirrors(t.home)).toHaveLength(1)
  expect(mirrors(t.home)[0]).toContain(at(30).replace(/[-:]|\.\d{3}/g, ''))

  for (const name of Object.keys(t.home)) delete t.home[name]
  await t.sync()
  await t.sync()
  expect(mirrors(t.home)).toHaveLength(0)

  delete t.work['a.ics']
  t.work['b.ics'] = fakeEvent('b', 'Review', at(48), at(49))
  await t.sync()
  expect(mirrors(t.home)).toHaveLength(1)
  delete t.work['b.ics']
  await t.sync()
  expect(mirrors(t.home)).toHaveLength(0)
})

it('does not double the same meeting, spares edited copies and guarded failures', async () => {
  const t = setup()
  t.work['a.ics'] = fakeEvent('same', 'Board', at(24), at(25))
  t.home['b.ics'] = fakeEvent('same', 'Board', at(24), at(25))
  t.work['free.ics'] = fakeEvent('free', 'FYI', at(26), at(27), ['TRANSP:TRANSPARENT'])
  t.work['solo.ics'] = fakeEvent('solo', 'Solo', at(28), at(29))
  await t.connect()
  await t.choose('Work', 'both')
  await t.choose('Home', 'both')
  expect(mirrors(t.home)).toHaveLength(1)
  expect(mirrors(t.work)).toHaveLength(0)

  // A source that cannot be read keeps its copies.
  const saved = t.fake.handle
  t.fake.handle = (url, init) =>
    init.method === 'REPORT' && String(url).includes('/work/')
      ? Promise.resolve(new Response(null, { status: 500 }))
      : saved(url, init)
  await t.sync()
  expect(mirrors(t.home)).toHaveLength(1)
  t.fake.handle = saved

  // A copy someone added guests to is never deleted, so nobody gets a cancellation.
  const [name] = Object.entries(t.home).find(([, ics]) => ics.includes('UID:emcs0'))
  t.home[name] = t.home[name].replace('END:VEVENT', 'ATTENDEE:mailto:x@example.org\r\nEND:VEVENT')
  delete t.work['solo.ics']
  await t.sync()
  expect(t.home[name]).toContain('ATTENDEE')
})

it('copies only in the chosen direction, blocks booking and removes copies when turned off', async () => {
  const t = setup()
  t.work['a.ics'] = fakeEvent('a', 'Work thing', at(24), at(25))
  t.home['b.ics'] = fakeEvent('b', 'Home thing', at(40), at(41))
  await t.connect()
  await t.choose('Work', 'from')
  await t.choose('Home', 'to')
  expect(mirrors(t.home)).toHaveLength(1)
  expect(mirrors(t.work)).toHaveLength(0)
  const account = await owner(t.member)
  expect(await syncedConflict(t.env, account, at(24), at(24.5))).toBe(true)
  expect(await syncedConflict(t.env, account, at(40), at(41))).toBe(false)
  const view = await (
    await calendarRoute(
      new Request(`https://crm.example.com/api/calendar-links?from=${at(0)}&to=${at(200)}`),
      t.env,
      { member: t.member },
    )
  ).json()
  expect(view.events.map((e) => e.title)).toEqual(['Work thing'])

  await t.choose('Work', 'off')
  expect(mirrors(t.home)).toHaveLength(0)
  expect(t.db.prepare('SELECT count(*) AS n FROM calendar_sync_calendars').get().n).toBe(1)
  expect(await syncedConflict(t.env, account, at(24), at(24.5))).toBe(false)

  const [connection] = (await t.route()).connections
  await t.route({ action: 'disconnect', connection: connection.id })
  expect((await t.route()).connections).toEqual([])
  expect(t.db.prepare('SELECT count(*) AS n FROM calendar_sync_calendars').get().n).toBe(0)
})

it('handles repeating events one occurrence at a time', async () => {
  const t = setup()
  t.work['r.ics'] = fakeEvent('r', 'Standup', at(24), at(25), ['RRULE:FREQ=DAILY;COUNT=3'])
  await t.connect()
  await t.choose('Work', 'from')
  await t.choose('Home', 'to')
  expect(mirrors(t.home)).toHaveLength(3)
  await t.sync()
  expect(mirrors(t.home)).toHaveLength(3)
})

it('refuses unapproved servers and never follows a redirect to one with the password', async () => {
  const t = setup()
  await expect(
    t.route({ action: 'caldav', server: 'https://internal.example.net', username: 'a', password: 'b' }),
  ).rejects.toThrow('CALDAV_ORIGINS')
  const seen = []
  vi.stubGlobal('fetch', async (url) => {
    seen.push(String(url))
    return new Response(null, { status: 302, headers: { Location: 'https://elsewhere.example.net/' } })
  })
  await expect(t.connect()).rejects.toThrow()
  expect(seen.every((url) => url.startsWith(fakeOrigin))).toBe(true)
})

it('writes Google events without guests or notifications, and revives a removed copy', async () => {
  const calls = []
  const api = google(async () => 'token')
  let status = 409
  vi.stubGlobal('fetch', async (url, init) => {
    calls.push({ url: String(url), ...init })
    if (init.method === 'POST') return new Response('{}', { status })
    return new Response(
      JSON.stringify({
        items: [
          {
            id: 'x_1',
            iCalUID: 'x@google.com',
            recurringEventId: 'x',
            originalStartTime: { dateTime: '2027-01-01T10:00:00-08:00' },
            summary: 'Real',
            start: { dateTime: '2027-01-02T10:00:00-08:00' },
            end: { dateTime: '2027-01-02T11:00:00-08:00' },
          },
          { id: 'emcs0abc', summary: 'Busy', start: { date: '2027-01-02' }, end: { date: '2027-01-03' } },
          {
            id: 'n',
            start: { date: '2027-01-04' },
            end: { date: '2027-01-05' },
            attendees: [{ self: true, responseStatus: 'declined' }],
          },
        ],
      }),
    )
  })
  const events = await api.list('me@example.com', 0, Date.now())
  expect(events.map((e) => [e.key, e.mirror, e.busy])).toEqual([
    ['x@google.com|2027-01-01T18:00:00.000Z', false, true],
    ['emcs0abc', true, true],
    ['n', false, false],
  ])
  const mirror = { title: 'Busy', location: '', notes: '', start: at(1), end: at(2), allDay: false }
  await api.put('me@example.com', 'emcs0abc', mirror)
  const writes = calls.filter((c) => c.method !== 'GET')
  expect(writes.map((c) => c.method)).toEqual(['POST', 'PATCH'])
  for (const c of writes) {
    expect(c.url).toContain('sendUpdates=none')
    expect(c.body).not.toContain('attendees')
    expect(c.body).toContain('"status":"confirmed"')
  }
  status = 200
  await api.put('me@example.com', 'emcs0def', mirror)
  expect(calls.at(-1).method).toBe('POST')
})

it('concludes nothing from an unread calendar and reads XML with prefixes and CDATA', () => {
  expect(
    JSON.stringify(parseXml('<D:a xmlns:D="DAV:"><D:b><![CDATA[x<y]]></D:b><c name="VEVENT"/></D:a>')),
  ).toContain('"attribute":"VEVENT"')
  const events = [1, 2].map((i) => ({
    key: 'k' + i,
    uid: 'u' + i,
    start: at(i * 10),
    end: at(i * 10 + 1),
    title: 't' + i,
    location: '',
    notes: '',
    busy: true,
    mirror: false,
    remote: 'r' + i,
    allDay: false,
  }))
  const calendar = (id) => ({ id, reads: true, writes: true, detail: 'busy', removing: false })
  const result = plan([calendar('a'), calendar('b')], new Map([['a', events]]), [], Date.now())
  expect(result.creates).toEqual([])
})

it('lets an agent run the sync through /mcp but not connect an account', async () => {
  const t = setup()
  t.work['a.ics'] = fakeEvent('a', 'Work thing', at(24), at(25))
  await t.connect()
  const origin = 'https://crm.example.com'
  const call = async (path, body, headers) =>
    (
      await worker.fetch(
        new Request(origin + path, {
          method: body ? 'POST' : 'GET',
          headers: { 'Content-Type': 'application/json', origin, ...headers },
          body: body && JSON.stringify(body),
        }),
        t.env,
        {},
      )
    ).json()
  const session = 's'.repeat(43)
  t.db
    .prepare(
      'INSERT INTO member_sessions (token_hash,member_id,member_email,created_at,expires_at) VALUES (?,?,?,?,?)',
    )
    .run(await digest(session), t.member.id, t.member.email, at(0), at(2))
  const cookie = { cookie: 'execution_session=' + session }
  // A member gets the list tool by default. Choosing and removing are selected by someone.
  const { defaults } = await call('/api/mcp-access', null, cookie)
  expect(defaults).toContain('list_calendar_sync')
  expect(defaults).not.toContain('set_calendar_sync')
  const admin = JSON.parse(t.db.prepare('SELECT document FROM workspace_state').get().document)
  admin.members[0].role = 'admin'
  t.db.prepare('UPDATE workspace_state SET document=?').run(JSON.stringify(admin))
  const { version } = await call('/api/mcp-access', null, cookie)
  const issued = await call('/api/mcp-access', { action: 'issue', version }, cookie)
  const rpc = async (method, params) =>
    call('/mcp', { jsonrpc: '2.0', id: 1, method, params }, { Authorization: 'Bearer ' + issued.token })
  const use = async (name, args = {}) => {
    const reply = await rpc('tools/call', { name, arguments: args })
    if (!reply.result) throw Error(name + ': ' + JSON.stringify(reply))
    return JSON.parse(reply.result.content[0].text)
  }

  const work = (await use('list_calendar_sync')).calendars.find((c) => c.name === 'Work')
  const home = (await use('list_calendar_sync')).calendars.find((c) => c.name === 'Home')
  const choose = ({ connection, kind, remote }, mode) =>
    use('set_calendar_sync', { connection, kind, remote, mode, detail: 'busy' })
  await choose(work, 'from')
  await choose(home, 'to')
  expect(mirrors(t.home)).toHaveLength(1)
  t.work['b.ics'] = fakeEvent('b', 'Later', at(48), at(49))
  // An extra argument cannot turn one tool into another.
  const extra = await rpc('tools/call', { name: 'sync_calendars_now', arguments: { action: 'caldav' } })
  expect(extra.error.message).toBe('Unexpected tool argument.')
  await use('sync_calendars_now')
  expect(mirrors(t.home)).toHaveLength(2)
  const [connection] = (await use('list_calendar_sync')).connections
  expect(JSON.stringify(await use('list_calendar_sync'))).not.toContain('sample-password')
  await use('disconnect_calendar_account', { connection: connection.id })
  expect(mirrors(t.home)).toHaveLength(0)
})
