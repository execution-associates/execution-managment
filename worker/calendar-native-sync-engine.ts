import type { CalendarEvent } from '../src/model'
import { digest, newToken } from './http'
import { canAccess, requireWorkspace, writeWorkspace } from './platform'
import {
  deleteEvent,
  findCopy,
  getEvent,
  insertEvent,
  listEvents,
  patchEvent,
  ProviderError,
  scheduleHash,
  type CalendarProvider,
  type Connection,
  type RemoteEvent,
} from './calendar-native-sync-provider'
import { accessToken, ownerOf, type Account, type CalendarNativeEnv } from './calendar-native-sync-oauth'

export type Link = {
  event_id: string
  attempt: string
  remote_id: string | null
  etag: string | null
  base: string
  state: 'pending' | 'synced' | 'conflict' | 'missing' | 'blocked' | 'ignored'
  remote: string | null
  checked_at: number
}
/** What the member sees when both sides differ. */
export type Seen = { title: string; start: string; end: string; locked: boolean; plain: boolean }

const day = 86_400_000
export const horizon = 180 * day
const lease = 120_000
const writesPerRun = 4
const readsPerRun = 4
/** More CRM deletions than this at once wait for the member instead of emptying a calendar. */
export const deletionLimit = 10
const linkKey = 'member_id=? AND provider=? AND event_id=?'
const held =
  'EXISTS(SELECT 1 FROM calendar_native_accounts WHERE member_id=? AND provider=? AND lease=? AND locked_until>?)'

export function syncable(e: CalendarEvent) {
  const start = Date.parse(e.start)
  const end = Date.parse(e.end)
  return Boolean(e.title.trim()) && e.title.length <= 255 && start < end
}
export const upcoming = (e: CalendarEvent, now: number) =>
  Date.parse(e.end) > now && Date.parse(e.start) < now + horizon
export const seen = (r: RemoteEvent): Seen => ({
  title: r.title,
  start: r.start,
  end: r.end,
  locked: r.locked,
  plain: r.plain,
})
const memberMarker = (env: CalendarNativeEnv, member: string) =>
  digest(JSON.stringify(['calendar-native', env.PUBLIC_URL?.replace(/\/$/, ''), member]))
const eventMarker = (env: CalendarNativeEnv, member: string, event: string) =>
  digest(JSON.stringify(['calendar-native', env.PUBLIC_URL?.replace(/\/$/, ''), member, event]))

class LeaseLost extends Error {}

async function reconcile(env: CalendarNativeEnv, account: Account, token: string) {
  const { member_id: id, provider } = account
  const started = Date.now()
  const state = await requireWorkspace(env)
  const member = state.workspace.members.find((m) => m.id === id)
  if (!member || !canAccess(member, 'Calendar') || (await ownerOf(member)) !== account.owner) {
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM calendar_native_links WHERE member_id=? AND provider=? AND ${held}`).bind(
        id,
        provider,
        id,
        provider,
        token,
        started,
      ),
      env.DB.prepare(
        'DELETE FROM calendar_native_accounts WHERE member_id=? AND provider=? AND lease=?',
      ).bind(id, provider, token),
    ])
    throw new LeaseLost()
  }
  const c: Connection = {
    provider,
    token: await accessToken(env, account),
    calendar: account.calendar_id!,
  }
  const owner = await memberMarker(env, id)
  const events = new Map(state.workspace.events.filter((e) => e.memberId === id).map((e) => [e.id, e]))
  const links = (
    await env.DB.prepare(
      'SELECT * FROM calendar_native_links WHERE member_id=? AND provider=? ORDER BY checked_at',
    )
      .bind(id, provider)
      .all<Link>()
  ).results
  const listed = await listEvents(c, started - day, started + horizon, owner)
  const copies = new Map(listed.events.map((e) => [e.id, e]))
  let writes = writesPerRun
  let reads = readsPerRun
  let more = false

  // Losing Calendar access or disconnecting deletes the account row, which also ends the lease.
  async function alive() {
    const row = await env.DB.prepare('SELECT 1 AS ok WHERE ' + held)
      .bind(id, provider, token, Date.now() + 15_000)
      .first()
    if (!row) throw new LeaseLost()
  }
  const save = (link: Link, patch: Partial<Link>) => {
    const next = { ...link, ...patch }
    return env.DB.prepare(
      `UPDATE calendar_native_links SET remote_id=?,etag=?,base=?,state=?,remote=?,checked_at=?
       WHERE ${linkKey} AND ${held}`,
    )
      .bind(
        next.remote_id,
        next.etag,
        next.base,
        next.state,
        next.remote,
        Date.now(),
        id,
        provider,
        link.event_id,
        id,
        provider,
        token,
        Date.now(),
      )
      .run()
  }
  const drop = (link: Link) =>
    env.DB.prepare(`DELETE FROM calendar_native_links WHERE ${linkKey} AND ${held}`)
      .bind(id, provider, link.event_id, id, provider, token, Date.now())
      .run()
  const conflict = (link: Link, remote: RemoteEvent) =>
    save(link, {
      remote_id: remote.id,
      etag: remote.etag,
      state: 'conflict',
      remote: JSON.stringify(seen(remote)),
    })
  const synced = (link: Link, remote: RemoteEvent, base: string) =>
    save(link, { remote_id: remote.id, etag: remote.etag, base, state: 'synced', remote: null })

  async function create(link: Link, event: CalendarEvent, local: string) {
    const marker = await eventMarker(env, id, event.id)
    const settle = async (found: RemoteEvent) =>
      (await scheduleHash(found)) === local ? synced(link, found, local) : conflict(link, found)
    const found = await findCopy(c, marker)
    if (found) return settle(found)
    await alive()
    try {
      return await synced(link, await insertEvent(c, event, link.attempt, marker, owner), local)
    } catch (e) {
      if (!(e instanceof ProviderError)) throw e
      if (e.kind === 'rejected') return save(link, { state: 'blocked', base: local })
      if (e.kind !== 'duplicate' || provider !== 'google') throw e
    }
    // Google already holds this attempt's id. Adopt the event, or report that it was removed there.
    try {
      return await settle(await getEvent(c, link.attempt))
    } catch (e) {
      if (e instanceof ProviderError && e.kind === 'gone') return save(link, { state: 'missing' })
      throw e
    }
  }

  async function removeCopy(link: Link) {
    // A copy that changed since the last sync, gained guests or repeats stays in the calendar.
    try {
      const remote = link.remote_id
        ? await getEvent(c, link.remote_id)
        : await findCopy(c, await eventMarker(env, id, link.event_id))
      if (remote && !remote.locked && (await scheduleHash(remote)) === link.base) {
        await alive()
        await deleteEvent(c, remote.id, remote.etag)
      }
    } catch (e) {
      if (!(e instanceof ProviderError) || !['gone', 'stale', 'rejected'].includes(e.kind)) throw e
    }
    await drop(link)
  }

  const orphans = links.filter((l) => !events.has(l.event_id))
  const holdDeletes = orphans.filter((l) => ['synced', 'pending'].includes(l.state)).length > deletionLimit
  const pulls: { link: Link; remote: RemoteEvent; base: string }[] = []

  for (const link of links) {
    // Leave room for the longest single step, so provider calls never outlive the lease.
    if (Date.now() - started > 45_000) {
      more = true
      break
    }
    const event = events.get(link.event_id)
    if (!event) {
      if (!['synced', 'pending'].includes(link.state)) await drop(link)
      else if (!holdDeletes) {
        if (writes-- > 0) await removeCopy(link)
        else more = true
      }
      continue
    }
    if (Date.parse(event.end) < started - 7 * day) {
      await drop(link)
      continue
    }
    if (link.state === 'ignored' || link.state === 'missing' || !syncable(event)) continue
    const local = await scheduleHash(event)
    if (!link.remote_id) {
      if (link.state === 'blocked' && link.base === local) continue
      if (writes-- > 0) await create(link, event, local)
      else more = true
      continue
    }
    let remote = copies.get(link.remote_id)
    if (!remote) {
      if (reads-- <= 0) {
        more = true
        continue
      }
      try {
        remote = await getEvent(c, link.remote_id)
      } catch (e) {
        if (!(e instanceof ProviderError) || e.kind !== 'gone') throw e
        // Never delete a CRM event because its copy disappeared. The member decides.
        await save(link, { state: 'missing', remote: null })
        continue
      }
    }
    const away = await scheduleHash(remote)
    if (local === away) {
      if (link.base !== local || link.etag !== remote.etag || link.state !== 'synced')
        await synced(link, remote, local)
      continue
    }
    if (link.state === 'conflict') {
      if (link.etag !== remote.etag) await conflict(link, remote)
      continue
    }
    if (away === link.base) {
      if (remote.locked) {
        await conflict(link, remote)
        continue
      }
      if (writes-- <= 0) {
        more = true
        continue
      }
      try {
        // Read again right before writing. If-Match then covers the remaining gap.
        const fresh = await getEvent(c, remote.id)
        if (fresh.locked || (await scheduleHash(fresh)) !== away) {
          more = true
          continue
        }
        await alive()
        await synced(link, await patchEvent(c, fresh.id, fresh.etag, event), local)
      } catch (e) {
        if (!(e instanceof ProviderError) || !['gone', 'stale', 'rejected'].includes(e.kind)) throw e
        if (e.kind === 'rejected') await conflict(link, remote)
        else more = true
      }
    } else if (local === link.base && remote.plain) pulls.push({ link, remote, base: away })
    else await conflict(link, remote)
  }

  const known = new Set(links.map((l) => l.event_id))
  const waiting = [...events.values()]
    .filter((e) => !known.has(e.id) && syncable(e) && upcoming(e, started))
    .sort((a, b) => a.start.localeCompare(b.start))
  for (const event of waiting) {
    if (writes-- <= 0 || Date.now() - started > 45_000) {
      more = true
      break
    }
    const local = await scheduleHash(event)
    const link: Link = {
      event_id: event.id,
      attempt: crypto.randomUUID().replaceAll('-', ''),
      remote_id: null,
      etag: null,
      base: local,
      state: 'pending',
      remote: null,
      checked_at: started,
    }
    const claim = await env.DB.prepare(
      `INSERT OR IGNORE INTO calendar_native_links(member_id,provider,event_id,attempt,base,state,checked_at)
       SELECT ?,?,?,?,?,'pending',? WHERE ${held}`,
    )
      .bind(id, provider, event.id, link.attempt, local, started, id, provider, token, Date.now())
      .run()
    if (!claim.meta.changes) throw new LeaseLost()
    await create(link, event, local)
  }

  if (pulls.length) {
    const changes = new Map(pulls.map((p) => [p.link.event_id, p.remote]))
    // The revision check rejects the whole batch if anyone saved since this run started.
    const saved = await writeWorkspace(
      env,
      state,
      {
        ...state.workspace,
        events: state.workspace.events.map((e) => {
          const r = e.memberId === id ? changes.get(e.id) : undefined
          return r ? { ...e, title: r.title, start: r.start, end: r.end } : e
        }),
      },
      {
        condition: { sql: held, params: [id, provider, token, Date.now()] },
        writes: (writeId) =>
          pulls.map((p) =>
            env.DB.prepare(
              `UPDATE calendar_native_links SET base=?,etag=?,remote=NULL,checked_at=? WHERE ${linkKey}
               AND EXISTS(SELECT 1 FROM workspace_state WHERE id=1 AND last_write=?)`,
            ).bind(p.base, p.remote.etag, Date.now(), id, provider, p.link.event_id, writeId),
          ),
      },
    )
    if (!saved) more = true
  }
  return more
}

const messages: Partial<Record<ProviderError['kind'], string>> = {
  auth: 'Sign in again to continue syncing.',
  gone: 'The selected calendar is unavailable. Choose a calendar again.',
}

/** Runs one bounded pass. Returns false when the account is busy, paused or not due. */
export async function syncAccount(
  env: CalendarNativeEnv,
  member: string,
  provider: CalendarProvider,
  manual = false,
) {
  const token = newToken()
  const now = Date.now()
  const account = await env.DB.prepare(
    `UPDATE calendar_native_accounts SET lease=?,locked_until=? WHERE member_id=? AND provider=?
     AND status='ok' AND calendar_id IS NOT NULL AND locked_until<=?
     AND (next_sync<=? ${manual ? 'OR failures=0' : ''}) RETURNING *`,
  )
    .bind(token, now + lease, member, provider, now, now)
    .first<Account>()
  if (!account) return false
  let status: Account['status'] = 'ok'
  let error: string | null = null
  let failures = 0
  let next = 5 * 60_000
  try {
    if (await reconcile(env, account, token)) next = 60_000
  } catch (e) {
    if (e instanceof LeaseLost) return false
    const kind = e instanceof ProviderError ? e.kind : 'busy'
    if (!(e instanceof ProviderError))
      console.error('Calendar sync failed.', e instanceof Error ? e.name : 'Unknown error')
    if (kind === 'auth') status = 'reconnect'
    if (kind === 'gone') status = 'choose'
    error = messages[kind] ?? 'The last sync did not finish. It will try again.'
    failures = Math.min(account.failures + 1, 10)
    const wait = e instanceof ProviderError ? e.retryAfter * 1000 : 0
    next = Math.max(Math.min(2 ** failures * 60_000, 3_600_000), Math.min(wait, 6 * 3_600_000))
  }
  await env.DB.prepare(
    `UPDATE calendar_native_accounts SET lease=NULL,locked_until=0,status=?,error=?,failures=?,next_sync=?,
     last_sync=CASE WHEN ? THEN ? ELSE last_sync END WHERE member_id=? AND provider=? AND lease=?`,
  )
    .bind(status, error, failures, Date.now() + next, error ? 0 : 1, Date.now(), member, provider, token)
    .run()
  return !error
}
