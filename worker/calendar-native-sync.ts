import { HttpError, json, readJsonObject, requiredText } from './http'
import { canAccess, type AuthContext } from './platform'
import {
  deleteEvent,
  getEvent,
  listCalendars,
  listEvents,
  patchEvent,
  ProviderError,
  scheduleHash,
  type CalendarProvider,
  type Connection,
} from './calendar-native-sync-provider'
import {
  accessToken,
  beginConnect,
  calendarNativeSyncCallback,
  configured,
  ownerOf,
  providers,
  revokeAccess,
  type Account,
  type CalendarNativeEnv,
} from './calendar-native-sync-oauth'
import {
  deletionLimit,
  syncable,
  syncAccount,
  upcoming,
  type Link,
  type Seen,
} from './calendar-native-sync-engine'

export { calendarNativeSyncCallback, type CalendarNativeEnv }

const names = { google: 'Google Calendar', microsoft: 'Microsoft Calendar' }
const accountsPerTick = 2
const busy = () => new HttpError(409, 'This calendar is syncing. Try again in a minute.')
const refresh = () => new HttpError(409, 'The event changed. Refresh the calendar and review it again.')

function asHttp(e: unknown) {
  if (!(e instanceof ProviderError)) return e
  switch (e.kind) {
    case 'auth':
      return new HttpError(409, 'Sign in to this calendar again.')
    case 'gone':
    case 'stale':
      return refresh()
    case 'rejected':
      return new HttpError(422, 'The calendar rejected this change.')
    default:
      return new HttpError(502, 'The calendar did not confirm the request. Refresh before trying again.')
  }
}

const readAccount = (env: CalendarNativeEnv, member: string, provider: CalendarProvider) =>
  env.DB.prepare('SELECT * FROM calendar_native_accounts WHERE member_id=? AND provider=?')
    .bind(member, provider)
    .first<Account>()

async function connection(env: CalendarNativeEnv, account: Account): Promise<Connection> {
  try {
    return {
      provider: account.provider,
      token: await accessToken(env, account),
      calendar: account.calendar_id ?? '',
    }
  } catch (e) {
    if (e instanceof ProviderError && e.kind === 'auth')
      await env.DB.prepare(
        `UPDATE calendar_native_accounts SET status='reconnect' WHERE member_id=? AND provider=? AND ciphertext=?`,
      )
        .bind(account.member_id, account.provider, account.ciphertext)
        .run()
    throw e
  }
}

async function overview(env: CalendarNativeEnv, auth: AuthContext, from: number, to: number) {
  const me = auth.member
  const { results } = await env.DB.prepare('SELECT * FROM calendar_native_accounts WHERE member_id=?')
    .bind(me.id)
    .all<Account>()
  const saved = (
    await env.DB.prepare('SELECT * FROM calendar_native_links WHERE member_id=?')
      .bind(me.id)
      .all<Link & { provider: CalendarProvider }>()
  ).results
  const mine = new Map(auth.state.workspace.events.filter((e) => e.memberId === me.id).map((e) => [e.id, e]))
  const owner = await ownerOf(me)
  const events: unknown[] = []
  const accounts = await Promise.all(
    providers.map(async (provider) => {
      const account = results.find((a) => a.provider === provider && a.owner === owner)
      const links = saved.filter((l) => l.provider === provider)
      let available = true
      let complete = true
      if (from && account?.status === 'ok' && account.calendar_id) {
        const linked = new Set(links.map((l) => l.remote_id))
        try {
          const list = await listEvents(await connection(env, account), from, to)
          complete = list.complete
          for (const e of list.events)
            if (!linked.has(e.id))
              events.push({
                id: 'native:' + provider + ':' + e.id,
                title: e.title,
                start: e.start,
                end: e.end,
                allDay: e.allDay,
                busy: e.busy,
                source: names[provider],
                native: { provider, id: e.id, etag: e.etag, editable: !e.locked },
              })
        } catch {
          available = false
        }
      }
      const issues = links.flatMap((l) => {
        const event = mine.get(l.event_id)
        if (!event || ['synced', 'pending'].includes(l.state)) return []
        const remote: Seen | null = l.remote ? JSON.parse(l.remote) : null
        return [
          {
            eventId: l.event_id,
            state: l.state,
            etag: l.etag,
            crm: { title: event.title, start: event.start, end: event.end },
            remote,
          },
        ]
      })
      const deletions = links.filter(
        (l) => !mine.has(l.event_id) && ['synced', 'pending'].includes(l.state),
      ).length
      const linkedIds = new Set(links.map((l) => l.event_id))
      return {
        provider,
        name: names[provider],
        configured: configured(env, provider),
        connected: Boolean(account),
        status: account?.status ?? null,
        calendarId: account?.calendar_id ?? null,
        calendarName: account?.calendar_name ?? null,
        lastSync: account?.last_sync ?? null,
        error: account?.error ?? null,
        waiting: account
          ? [...mine.values()].filter((e) => !linkedIds.has(e.id) && syncable(e) && upcoming(e, Date.now()))
              .length + links.filter((l) => l.state === 'pending').length
          : 0,
        heldDeletions: deletions > deletionLimit ? deletions : 0,
        available,
        complete,
        issues,
      }
    }),
  )
  return json({ accounts, events })
}

async function resolve(
  env: CalendarNativeEnv,
  auth: AuthContext,
  provider: CalendarProvider,
  input: Record<string, unknown>,
) {
  const event = auth.state.workspace.events.find(
    (e) => e.id === input.eventId && e.memberId === auth.member.id,
  )
  const link =
    event &&
    (await env.DB.prepare(
      'SELECT * FROM calendar_native_links WHERE member_id=? AND provider=? AND event_id=?',
    )
      .bind(auth.member.id, provider, event.id)
      .first<Link>())
  if (!event || !link) throw new HttpError(404, 'Calendar event unavailable.')
  // The choice only counts for the version the member was looking at.
  if (link.state !== input.state || link.etag !== (input.etag ?? null)) throw refresh()
  const where = `WHERE member_id=? AND provider=? AND event_id=? AND state=? AND etag IS ?
    AND NOT EXISTS(SELECT 1 FROM calendar_native_accounts WHERE member_id=? AND provider=? AND locked_until>?)`
  const args = [
    auth.member.id,
    provider,
    event.id,
    link.state,
    link.etag,
    auth.member.id,
    provider,
    Date.now(),
  ]
  const remote: Seen | null = link.remote ? JSON.parse(link.remote) : null
  let change: D1PreparedStatement
  if (input.choice === 'stop' && link.state !== 'ignored')
    change = env.DB.prepare(`UPDATE calendar_native_links SET state='ignored',remote=NULL ${where}`).bind(
      ...args,
    )
  else if (input.choice === 'crm' && link.state !== 'conflict')
    // Start over. The next pass first looks for an existing copy.
    change = env.DB.prepare('DELETE FROM calendar_native_links ' + where).bind(...args)
  else if (link.state === 'conflict' && remote && input.choice === 'crm' && !remote.locked)
    // Accept the calendar version as the starting point, so only the CRM side counts as changed.
    change = env.DB.prepare(
      `UPDATE calendar_native_links SET base=?,state='synced',remote=NULL ${where}`,
    ).bind(await scheduleHash(remote), ...args)
  else if (link.state === 'conflict' && remote?.plain && input.choice === 'calendar')
    change = env.DB.prepare(
      `UPDATE calendar_native_links SET base=?,state='synced',remote=NULL ${where}`,
    ).bind(await scheduleHash(event), ...args)
  else throw new HttpError(409, 'That choice is unavailable for this event.')
  if (!(await change.run()).meta.changes) throw busy()
  await env.DB.prepare(
    'UPDATE calendar_native_accounts SET next_sync=0 WHERE member_id=? AND provider=? AND failures=0',
  )
    .bind(auth.member.id, provider)
    .run()
  return json({ ok: true })
}

export async function calendarNativeSyncRoute(request: Request, env: CalendarNativeEnv, auth: AuthContext) {
  if (!canAccess(auth.member, 'Calendar')) throw new HttpError(403, 'Calendar access required.')
  const id = auth.member.id
  const { origin, searchParams } = new URL(request.url)
  if (request.method === 'GET') {
    if (!searchParams.has('from')) return overview(env, auth, 0, 0)
    const from = Date.parse(searchParams.get('from') ?? '')
    const to = Date.parse(searchParams.get('to') ?? '')
    if (!(from > 0 && to > from && to - from <= 62 * 86_400_000))
      throw new HttpError(400, 'Choose up to two months.')
    return overview(env, auth, from, to)
  }
  if (request.method !== 'POST') throw new HttpError(405, 'Use GET or POST.')
  const input = await readJsonObject(request, 16_384)
  const provider = providers.find((p) => p === input.provider)
  if (!provider) throw new HttpError(400, 'Choose Google or Microsoft.')
  if (input.action === 'connect') return beginConnect(env, auth, origin, provider)
  const account = await readAccount(env, id, provider)
  if (input.action === 'disconnect') {
    if (!account) return json({ revoked: false })
    const [removed] = await env.DB.batch([
      env.DB.prepare(
        'DELETE FROM calendar_native_accounts WHERE member_id=? AND provider=? AND locked_until<=? RETURNING member_id',
      ).bind(id, provider, Date.now()),
      env.DB.prepare(
        `DELETE FROM calendar_native_links WHERE member_id=? AND provider=?
         AND NOT EXISTS(SELECT 1 FROM calendar_native_accounts WHERE member_id=? AND provider=?)`,
      ).bind(id, provider, id, provider),
    ])
    if (!removed.results.length) throw busy()
    return json({ revoked: await revokeAccess(env, account) })
  }
  if (!account || account.owner !== (await ownerOf(auth.member)))
    throw new HttpError(409, 'Connect this calendar first.')
  if (input.action === 'resolve') return resolve(env, auth, provider, input)
  if (input.action === 'keep_copies') {
    // Forget copies of deleted CRM events without touching the calendar.
    const ids = JSON.stringify(auth.state.workspace.events.filter((e) => e.memberId === id).map((e) => e.id))
    await env.DB.prepare(
      `DELETE FROM calendar_native_links WHERE member_id=? AND provider=?
       AND event_id NOT IN (SELECT value FROM json_each(?))
       AND NOT EXISTS(SELECT 1 FROM calendar_native_accounts WHERE member_id=? AND provider=? AND locked_until>?)`,
    )
      .bind(id, provider, ids, id, provider, Date.now())
      .run()
    return json({ ok: true })
  }
  if (account.status === 'reconnect') throw new HttpError(409, 'Sign in to this calendar again.')
  if (input.action === 'sync') {
    if (account.status !== 'ok') throw new HttpError(409, 'Choose a calendar first.')
    if (await syncAccount(env, id, provider, true)) return json({ ok: true })
    const now = await readAccount(env, id, provider)
    throw new HttpError(409, now?.error ?? 'This calendar is already syncing. Try again in a minute.')
  }
  try {
    const c = await connection(env, account)
    if (input.action === 'calendars') return json({ calendars: await listCalendars(provider, c.token) })
    if (input.action === 'select') {
      const chosen = (await listCalendars(provider, c.token)).find((row) => row.id === input.calendarId)
      if (!chosen) throw new HttpError(404, 'Choose a calendar you own.')
      // Prove the granted scope can read events here before turning sync on.
      await listEvents({ ...c, calendar: chosen.id }, Date.now(), Date.now() + 86_400_000)
      const free = 'locked_until<=?'
      const [, updated] = await env.DB.batch([
        env.DB.prepare(
          `DELETE FROM calendar_native_links WHERE member_id=? AND provider=? AND EXISTS(
           SELECT 1 FROM calendar_native_accounts WHERE member_id=? AND provider=? AND ${free}
           AND calendar_id IS NOT ?)`,
        ).bind(id, provider, id, provider, Date.now(), chosen.id),
        env.DB.prepare(
          `UPDATE calendar_native_accounts SET calendar_id=?,calendar_name=?,status='ok',next_sync=0,
           failures=0,error=NULL WHERE member_id=? AND provider=? AND ${free} AND status!='reconnect'
           RETURNING member_id`,
        ).bind(chosen.id, chosen.name, id, provider, Date.now()),
      ])
      if (!updated.results.length) throw busy()
      return json({ ok: true })
    }
    if (input.action === 'update' || input.action === 'remove') {
      if (account.status !== 'ok' || !account.calendar_id)
        throw new HttpError(409, 'Choose a calendar first.')
      const remoteId = requiredText(input.id, 'event', 1024)
      const etag = requiredText(input.etag, 'event version', 1024)
      const linked = await env.DB.prepare(
        `SELECT 1 FROM calendar_native_links WHERE member_id=? AND provider=? AND remote_id=? AND state!='ignored'`,
      )
        .bind(id, provider, remoteId)
        .first()
      if (linked) throw new HttpError(409, 'Edit the CRM event instead.')
      const next = {
        id: '',
        title: typeof input.title === 'string' ? input.title.trim() : '',
        start: typeof input.start === 'string' ? input.start : '',
        end: typeof input.end === 'string' ? input.end : '',
        memberId: id,
        shared: false,
        notes: '',
      }
      if (input.action === 'update' && !syncable(next))
        throw new HttpError(400, 'Enter a title up to 255 characters and an end time after the start time.')
      const current = await getEvent(c, remoteId)
      if (current.etag !== etag) throw refresh()
      if (current.locked)
        throw new HttpError(
          409,
          'Change events with guests, repeats or all-day dates in the original calendar.',
        )
      if (input.action === 'update') await patchEvent(c, remoteId, etag, next)
      else await deleteEvent(c, remoteId, etag)
      return json({ ok: true })
    }
  } catch (e) {
    throw asHttp(e)
  }
  throw new HttpError(400, 'Unknown calendar action.')
}

/** Every minute: at most two due accounts, one after the other, each with its own bounded pass. */
export async function syncNativeCalendarAccounts(env: CalendarNativeEnv) {
  const ready = providers.filter((p) => configured(env, p))
  if (!ready.length) return
  const now = Date.now()
  await env.DB.prepare('DELETE FROM calendar_native_oauth WHERE expires<=?').bind(now).run()
  const { results } = await env.DB.prepare(
    `SELECT member_id,provider FROM calendar_native_accounts WHERE status='ok' AND calendar_id IS NOT NULL
     AND next_sync<=? AND locked_until<=? AND provider IN (SELECT value FROM json_each(?))
     ORDER BY next_sync LIMIT ?`,
  )
    .bind(now, now, JSON.stringify(ready), accountsPerTick)
    .all<Pick<Account, 'member_id' | 'provider'>>()
  for (const row of results) {
    try {
      await syncAccount(env, row.member_id, row.provider)
    } catch (e) {
      // One account must never stop other scheduled work.
      console.error('Calendar sync failed.', e instanceof Error ? e.name : 'Unknown error')
    }
  }
}
