import { load, owner, sources } from './calendar-links'
import {
  address,
  busyTitle,
  mirrorPrefix,
  plan,
  type Calendar,
  type Change,
  type Link,
  type SyncEvent,
} from './calendar-sync-engine'
import { calDav, calDavOrigin, google, type Provider, type RemoteCalendar } from './calendar-providers'
import { readSecret, seal } from './credentials'
import { googleTokens, urlSafe } from './gmail'
import { digest, HttpError, json, newToken, readJsonObject, requiredText } from './http'
import { canAccess, readWorkspace, type AuthContext, type Env } from './platform'
import type { Workspace } from '../src/model'

type SyncEnv = Env & { GOOGLE_CLIENT_ID?: string; GOOGLE_CLIENT_SECRET?: string; CALDAV_ORIGINS?: string }
type Connection = { id: string; label: string; calendars: RemoteCalendar[] } & (
  { type: 'caldav'; server: string; username: string; password: string } | { type: 'google'; refresh: string }
)
type Row = {
  id: string
  account: string
  member_id: string
  kind: 'caldav' | 'google' | 'feed' | 'crm'
  connection: string
  remote: string
  name: string
  reads: number
  writes: number
  detail: 'busy' | 'full'
  removing: number
  error: string | null
}

const day = 86400000
// Sync covers yesterday through the next two months.
const ahead = 60 * day
const interval = 10 * 60000
// Keeps one run inside a Worker's request limit. The rest follows on the next run.
const writeLimit = 40
const callback = '/api/calendar-sync/google/callback'
const scopes =
  'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly'

const secretName = (account: string, id: string) => 'cal-sync:' + account + ':' + id
async function connections(env: Env, account: string): Promise<Connection[]> {
  const { results } = await env.DB.prepare(
    'SELECT name FROM provider_credentials WHERE name GLOB ? ORDER BY name',
  )
    .bind(secretName(account, '*'))
    .all<{ name: string }>()
  const list = await Promise.all(results.map((r) => readSecret(env, r.name)))
  return list.filter(Boolean).map((raw) => JSON.parse(raw!))
}
const save = async (env: Env, account: string, c: Connection) =>
  (await seal(env, secretName(account, c.id), JSON.stringify(c))).run()

const rows = async (env: Env, account: string) =>
  (
    await env.DB.prepare('SELECT * FROM calendar_sync_calendars WHERE account=? ORDER BY rowid')
      .bind(account)
      .all<Row>()
  ).results

function provider(env: SyncEnv, connection: Connection) {
  if (connection.type === 'caldav') return calDav(connection, env.CALDAV_ORIGINS)
  let token = ''
  return google(async () => {
    if (token) return token
    const result = await googleTokens({
      grant_type: 'refresh_token',
      refresh_token: connection.refresh,
      client_id: env.GOOGLE_CLIENT_ID!,
      client_secret: env.GOOGLE_CLIENT_SECRET!,
    })
    token = result.access_token
    return token
  })
}

// CRM events and subscribed .ics feeds are sources only.
function readOnly(env: Env, account: string, workspace: Workspace, row: Row) {
  return async (from: number, to: number): Promise<SyncEvent[]> => {
    if (row.kind === 'crm')
      return workspace.events
        .filter((e) => e.memberId === row.member_id)
        .flatMap((e) => {
          const start = Date.parse(e.start)
          if (!Number.isFinite(start)) return []
          const end = Math.max(Date.parse(e.end) || 0, start + 60000)
          if (start >= to || end <= from) return []
          return [
            {
              key: e.id,
              uid: e.id,
              start: new Date(start).toISOString(),
              end: new Date(end).toISOString(),
              allDay: false,
              title: e.title,
              location: '',
              notes: e.notes || '',
              busy: true,
              mirror: false,
              remote: '',
            },
          ]
        })
    const source = (await sources(env, account)).find((s) => s.id === row.remote)
    if (!source) throw Error('Calendar link removed')
    return (await load(env, source, from, to)).map((item) => {
      const zone = item.allDay ? 'T00:00:00.000Z' : ''
      return {
        key: item.recurrence ? item.uid + '|' + item.recurrence : item.uid,
        uid: item.uid,
        start: item.start + zone,
        end: item.end + zone,
        allDay: item.allDay,
        title: item.title,
        location: item.location,
        notes: item.description,
        busy: item.busy,
        mirror: item.uid.startsWith(mirrorPrefix),
        remote: '',
      }
    })
  }
}

export async function syncAccount(env: SyncEnv, account: string, now = Date.now()) {
  await env.DB.prepare('INSERT OR IGNORE INTO calendar_sync_accounts (account) VALUES (?)')
    .bind(account)
    .run()
  const lock = await env.DB.prepare(
    'UPDATE calendar_sync_accounts SET locked_until=? WHERE account=? AND locked_until<?',
  )
    .bind(now + 5 * 60000, account, now)
    .run()
  if (!lock.meta.changes) return false
  try {
    await run(env, account, now)
    return true
  } finally {
    await env.DB.prepare('UPDATE calendar_sync_accounts SET locked_until=0, synced_at=? WHERE account=?')
      .bind(now, account)
      .run()
  }
}

async function run(env: SyncEnv, account: string, now: number) {
  const list = await rows(env, account)
  if (!list.length) return
  const workspace = (await readWorkspace(env))!.workspace
  const connected = new Map((await connections(env, account)).map((c) => [c.id, c]))
  const providers = new Map<string, Provider>()
  for (const c of connected.values()) providers.set(c.id, provider(env, c))
  const from = now - day,
    to = now + ahead
  const read = new Map<string, SyncEvent[]>()
  await Promise.all(
    list
      .filter((row) => !row.removing)
      .map(async (row) => {
        let error: string | null = null
        try {
          const events =
            row.kind === 'crm' || row.kind === 'feed'
              ? await readOnly(env, account, workspace, row)(from, to)
              : await providers.get(row.connection)!.list(row.remote, from, to)
          if (events.length > 3000) throw Error('Too many events')
          read.set(row.id, events)
        } catch {
          error = 'Could not read this calendar. Its copies are left as they are.'
        }
        await env.DB.prepare('UPDATE calendar_sync_calendars SET error=? WHERE id=?')
          .bind(error, row.id)
          .run()
      }),
  )

  const calendars: Calendar[] = list.map((r) => ({
    id: r.id,
    reads: !!r.reads,
    writes: !!r.writes,
    detail: r.detail,
    removing: !!r.removing,
  }))
  const links = (
    await env.DB.prepare(
      'SELECT target, source, source_key AS sourceKey, remote, sig, state, ends FROM calendar_sync_links WHERE account=?',
    )
      .bind(account)
      .all<Link>()
  ).results
  const changes = plan(calendars, read, links, now)
  const byId = new Map(list.map((r) => [r.id, r]))
  const where = 'target=? AND source=? AND source_key=?'
  const forget = (l: Link) =>
    env.DB.prepare('DELETE FROM calendar_sync_links WHERE ' + where)
      .bind(l.target, l.source, l.sourceKey)
      .run()
  for (const link of changes.forget) await forget(link)

  // Cache busy times for the CRM calendar and booking checks. Mirrors are left out.
  for (const row of list) {
    const events = read.get(row.id)
    if (!events) continue
    const mirrors = new Set(links.filter((l) => l.target === row.id).map((l) => address(l.remote)))
    const kept =
      row.reads && row.kind !== 'crm'
        ? events.filter((e) => !e.mirror && !mirrors.has(address(e.remote)))
        : []
    await env.DB.batch([
      env.DB.prepare('DELETE FROM calendar_sync_events WHERE calendar=?').bind(row.id),
      ...kept.map((e) =>
        env.DB.prepare('INSERT OR REPLACE INTO calendar_sync_events VALUES (?,?,?,?,?,?,?,?)').bind(
          row.id,
          e.key,
          e.uid,
          e.start,
          e.end,
          e.allDay ? 1 : 0,
          (e.title || busyTitle).slice(0, 500),
          e.busy ? 1 : 0,
        ),
      ),
    ])
  }

  let budget = writeLimit
  const failed = new Map<string, number>()
  const attempt = async (calendar: string, action: () => Promise<void>) => {
    // One failing calendar must not use up the whole run.
    if ((failed.get(calendar) || 0) >= 5 || budget <= 0) return
    budget--
    try {
      await action()
    } catch {
      failed.set(calendar, (failed.get(calendar) || 0) + 1)
      await env.DB.prepare('UPDATE calendar_sync_calendars SET error=? WHERE id=?')
        .bind('Could not write to this calendar. The sync will try again.', calendar)
        .run()
    }
  }
  const access = (id: string) => {
    const row = byId.get(id)!
    return { remote: row.remote, api: providers.get(row.connection)! }
  }

  for (const link of changes.missing)
    await attempt(link.target, async () => {
      const { remote, api } = access(link.target)
      // Asked for directly, so a copy that was only moved or left out of a listing is not lost.
      if (!(await api.exists(remote, link.remote)))
        await env.DB.prepare("UPDATE calendar_sync_links SET state='suppressed' WHERE " + where)
          .bind(link.target, link.source, link.sourceKey)
          .run()
    })

  for (const link of changes.deletes)
    await attempt(link.target, async () => {
      const { remote, api } = access(link.target)
      // A link that never reached the calendar may still have written before stopping.
      await api.remove(remote, link.remote)
      await forget(link)
    })

  const write = (change: Change) =>
    attempt(change.target, async () => {
      const { remote, api } = access(change.target)
      const id =
        mirrorPrefix +
        (await digest(JSON.stringify([change.target, change.source, change.sourceKey]))).slice(0, 40)
      const at = change.link?.state === 'active' ? change.link.remote : undefined
      const expected =
        at ||
        (byId.get(change.target)!.kind === 'google'
          ? id
          : new URL(id + '.ics', remote.replace(/\/?$/, '/')).href)
      // Recorded before the write, so an interrupted run is never read as a deletion.
      if (!at)
        await env.DB.prepare('INSERT OR REPLACE INTO calendar_sync_links VALUES (?,?,?,?,?,?,?,?)')
          .bind(
            account,
            change.target,
            change.source,
            change.sourceKey,
            expected,
            '',
            'pending',
            change.event.end,
          )
          .run()
      const written = await api.put(remote, id, change.event, at)
      await env.DB.prepare(
        "UPDATE calendar_sync_links SET remote=?, sig=?, state='active', ends=? WHERE " + where,
      )
        .bind(written, change.sig, change.event.end, change.target, change.source, change.sourceKey)
        .run()
    })
  for (const change of [...changes.updates, ...changes.creates].sort(
    (a, b) => Date.parse(a.event.start) - Date.parse(b.event.start),
  ))
    await write(change)

  for (const row of list.filter((r) => r.removing)) {
    const left = await env.DB.prepare('SELECT 1 FROM calendar_sync_links WHERE target=? OR source=? LIMIT 1')
      .bind(row.id, row.id)
      .first()
    if (!left) await drop(env, row.id)
  }
}

async function drop(env: Env, id: string) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM calendar_sync_links WHERE target=? OR source=?').bind(id, id),
    env.DB.prepare('DELETE FROM calendar_sync_events WHERE calendar=?').bind(id),
    env.DB.prepare('DELETE FROM calendar_sync_calendars WHERE id=?').bind(id),
  ])
}

// Called every minute. Each member is synced about every ten minutes.
export async function syncCalendars(env: SyncEnv, now = Date.now()) {
  if (!env.CREDENTIALS_KEY) return
  const { results } = await env.DB.prepare(
    `SELECT c.account, c.member_id FROM calendar_sync_calendars c
    LEFT JOIN calendar_sync_accounts a ON a.account = c.account
    WHERE coalesce(a.synced_at, 0) <= ? GROUP BY c.account ORDER BY coalesce(a.synced_at, 0) LIMIT 2`,
  )
    .bind(now - interval)
    .all<{ account: string; member_id: string }>()
  if (!results.length) return
  const workspace = (await readWorkspace(env))?.workspace
  for (const next of results) {
    const member = workspace?.members.find((m) => m.id === next.member_id)
    if (member?.active && canAccess(member, 'Calendar') && (await owner(member)) === next.account)
      await syncAccount(env, next.account, now).catch(() => console.error('Calendar sync failed.'))
    else
      await env.DB.prepare(
        'INSERT INTO calendar_sync_accounts (account,synced_at) VALUES (?,?) ON CONFLICT(account) DO UPDATE SET synced_at=excluded.synced_at',
      )
        .bind(next.account, now)
        .run()
  }
}

async function state(env: SyncEnv, account: string) {
  const [list, saved, feeds, synced] = await Promise.all([
    rows(env, account),
    connections(env, account),
    sources(env, account),
    env.DB.prepare('SELECT synced_at FROM calendar_sync_accounts WHERE account=?')
      .bind(account)
      .first<{ synced_at: number }>(),
  ])
  const view = (connection: string, kind: Row['kind'], remote: string, name: string, writable: boolean) => {
    const row = list.find((r) => r.kind === kind && r.connection === connection && r.remote === remote)
    return {
      connection,
      kind,
      remote,
      name,
      writable,
      mode: !row || row.removing ? 'off' : row.reads && row.writes ? 'both' : row.reads ? 'from' : 'to',
      detail: row?.detail ?? 'busy',
      removing: !!row?.removing,
      error: row?.error ?? null,
    }
  }
  return {
    google: !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
    syncedAt: synced?.synced_at || null,
    connections: saved.map(({ id, label, type }) => ({ id, label, type })),
    calendars: [
      view('', 'crm', 'crm', 'CRM calendar', false),
      ...saved.flatMap((c) => c.calendars.map((r) => view(c.id, c.type, r.remote, r.name, r.writable))),
      ...feeds.map((f) => view('', 'feed', f.id, f.name, false)),
    ],
  }
}

export async function calendarSyncRoute(request: Request, env: SyncEnv, auth: AuthContext) {
  const me = auth.member
  if (!canAccess(me, 'Calendar')) throw new HttpError(403, 'Calendar access required.')
  const account = await owner(me)
  if (request.method === 'GET') return json(await state(env, account))
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST.')
  if (!env.CREDENTIALS_KEY)
    throw new HttpError(503, 'Set CREDENTIALS_KEY on your server before connecting calendars.')
  const input = await readJsonObject(request, 16_384)
  const saved = await connections(env, account)

  if (input.action === 'caldav') {
    const server = calDavOrigin(requiredText(input.server, 'server address', 512), env.CALDAV_ORIGINS).href
    const username = requiredText(input.username, 'username', 256)
    const password = requiredText(input.password, 'app password', 512)
    const id = (await digest(JSON.stringify([server, username.toLowerCase()]))).slice(0, 24)
    if (saved.length >= 5 && !saved.some((c) => c.id === id))
      throw new HttpError(409, 'Disconnect an account before adding another.')
    let calendars: RemoteCalendar[]
    try {
      calendars = await calDav({ server, username, password }, env.CALDAV_ORIGINS).discover()
    } catch (error) {
      if (error instanceof HttpError) throw error
      throw new HttpError(400, 'Could not reach a calendar account there. Check the server address.')
    }
    if (!calendars.length) throw new HttpError(400, 'That account has no event calendars.')
    await save(env, account, { id, type: 'caldav', server, username, password, label: username, calendars })
    return json(await state(env, account))
  }

  if (input.action === 'google') {
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET)
      throw new HttpError(409, 'Ask your administrator to set up the Google OAuth client.')
    const url = new URL(request.url)
    const stateToken = newToken(),
      verifier = newToken()
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
    await env.DB.prepare('DELETE FROM oauth_requests WHERE expires_at <= ?').bind(Date.now()).run()
    await env.DB.prepare('INSERT INTO oauth_requests VALUES (?,?,?,?)')
      .bind(await digest('calendar:' + stateToken), auth.sessionHash, Date.now() + 600000, verifier)
      .run()
    const params = new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      redirect_uri: url.origin + callback,
      scope: scopes,
      response_type: 'code',
      access_type: 'offline',
      prompt: 'consent',
      state: stateToken,
      code_challenge: urlSafe(btoa(String.fromCharCode(...hash))),
      code_challenge_method: 'S256',
    })
    const secure = url.protocol === 'https:' ? '; Secure' : ''
    return json({ url: 'https://accounts.google.com/o/oauth2/v2/auth?' + params }, 200, {
      'Set-Cookie': `em_calsync=${stateToken}; HttpOnly; SameSite=Lax; Max-Age=600; Path=${callback}${secure}`,
    })
  }

  if (input.action === 'set') {
    const view = (await state(env, account)).calendars.find(
      (c) => c.connection === input.connection && c.kind === input.kind && c.remote === input.remote,
    )
    if (!view) throw new HttpError(404, 'Calendar not found.')
    const mode = String(input.mode),
      detail = String(input.detail)
    if (!['off', 'from', 'to', 'both'].includes(mode) || !['busy', 'full'].includes(detail))
      throw new HttpError(400, 'Choose how this calendar syncs.')
    if (!view.writable && (mode === 'to' || mode === 'both'))
      throw new HttpError(400, 'This calendar can only be read.')
    const match = 'account=? AND kind=? AND connection=? AND remote=?'
    const key = [account, view.kind, view.connection, view.remote]
    if (mode === 'off')
      await env.DB.prepare('UPDATE calendar_sync_calendars SET removing=1 WHERE ' + match)
        .bind(...key)
        .run()
    else {
      const count = (await rows(env, account)).length
      if (view.mode === 'off' && count >= 10)
        throw new HttpError(409, 'Turn off a calendar before adding another.')
      await env.DB.prepare(
        `INSERT INTO calendar_sync_calendars (id,account,member_id,kind,connection,remote,name,reads,writes,detail)
        VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(account,kind,connection,remote) DO UPDATE SET
        name=excluded.name, reads=excluded.reads, writes=excluded.writes, detail=excluded.detail, removing=0`,
      )
        .bind(
          crypto.randomUUID(),
          account,
          me.id,
          view.kind,
          view.connection,
          view.remote,
          view.name.slice(0, 120),
          mode === 'from' || mode === 'both' ? 1 : 0,
          mode === 'to' || mode === 'both' ? 1 : 0,
          detail,
        )
        .run()
    }
    await syncAccount(env, account)
    return json(await state(env, account))
  }

  if (input.action === 'sync') {
    if (!(await syncAccount(env, account))) throw new HttpError(409, 'A sync is already running.')
    return json(await state(env, account))
  }

  if (input.action === 'disconnect') {
    const connection = saved.find((c) => c.id === input.connection)
    if (!connection) throw new HttpError(404, 'Account not found.')
    await env.DB.prepare('UPDATE calendar_sync_calendars SET removing=1 WHERE account=? AND connection=?')
      .bind(account, connection.id)
      .run()
    // Copies are deleted first, while the password still works.
    await syncAccount(env, account)
    const left = (await rows(env, account)).filter((r) => r.connection === connection.id)
    if (left.length && input.force !== true)
      throw new HttpError(
        409,
        'Some copies could not be deleted yet. Try again shortly, or disconnect and leave the copies in place.',
      )
    for (const row of left) await drop(env, row.id)
    await env.DB.prepare('DELETE FROM provider_credentials WHERE name=?')
      .bind(secretName(account, connection.id))
      .run()
    return json(await state(env, account))
  }
  throw new HttpError(400, 'Unknown calendar action.')
}

export async function calendarOAuthCallback(request: Request, env: SyncEnv) {
  const url = new URL(request.url)
  const stateToken = url.searchParams.get('state')
  const code = url.searchParams.get('code')
  const cookie = request.headers
    .get('cookie')
    ?.split(';')
    .map((x) => x.trim())
    .find((x) => x.startsWith('em_calsync='))
  const back = (result: string) => Response.redirect(url.origin + '/?calendar=' + result + '#Calendar', 303)
  if (
    !stateToken ||
    cookie !== 'em_calsync=' + stateToken ||
    !code ||
    !env.GOOGLE_CLIENT_ID ||
    !env.GOOGLE_CLIENT_SECRET
  )
    return back('failed')
  const request_ = await env.DB.prepare(
    'DELETE FROM oauth_requests WHERE state_hash=? AND expires_at>? RETURNING verifier,session_hash',
  )
    .bind(await digest('calendar:' + stateToken), Date.now())
    .first<{ verifier: string; session_hash: string }>()
  if (!request_) return back('failed')
  const session = await env.DB.prepare(
    'SELECT member_id, member_email FROM member_sessions WHERE token_hash=? AND revoked_at IS NULL AND expires_at>?',
  )
    .bind(request_.session_hash, new Date().toISOString())
    .first<{ member_id: string; member_email: string }>()
  const member = (await readWorkspace(env))?.workspace.members.find(
    (m) => m.id === session?.member_id && m.email.trim().toLowerCase() === session?.member_email,
  )
  if (!member?.active || !canAccess(member, 'Calendar')) return back('failed')
  const token = await googleTokens({
    code,
    grant_type: 'authorization_code',
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
    redirect_uri: url.origin + callback,
    code_verifier: request_.verifier,
  }).catch(() => null)
  if (!token?.refresh_token) return back('failed')
  const connection: Connection = {
    id: '',
    type: 'google',
    refresh: token.refresh_token,
    label: 'Google',
    calendars: [],
  }
  try {
    connection.calendars = await (provider(env, connection) as ReturnType<typeof google>).discover()
  } catch {
    return back('failed')
  }
  // The primary calendar comes first, and its id is the account's address.
  connection.label = connection.calendars[0]?.remote || 'Google'
  connection.id = (await digest('google:' + connection.label)).slice(0, 24)
  await save(env, await owner(member), connection)
  return back('connected')
}
