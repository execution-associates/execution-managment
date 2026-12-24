import { readSecret, seal } from './credentials'
import {
  HttpError,
  json,
  readJsonObject,
  requiredText,
  digest,
  newToken,
  readBoundedStream,
  equalDigest,
} from './http'
import { canAccess, type AuthContext, type Env } from './platform'
import { calendarText, occurrences, parseCalendar } from './ical'
import { syncedEvents } from './calendar-sync-store'
import type { Member, Workspace } from '../src/model'

export type Source = {
  id: string
  name: string
  kind: 'iCal' | 'Google' | 'File'
  url?: string
  key?: string
  count?: number
}
const maxSize = 5_000_000
export const owner = (m: Member) => digest(JSON.stringify([m.id, m.email.trim().toLowerCase()]))
const prefix = (account: string) => 'cal-link:' + account + ':'
const publication = (account: string) => 'cal-publish:' + account

export function feedAddress(raw: string, origins = '') {
  const bad = () =>
    new HttpError(400, 'Use a Google Calendar link or ask your admin to allow the HTTPS .ics feed host.')
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    throw bad()
  }
  if (u.protocol !== 'https:' || u.port || u.username || u.password || u.search || u.hash || u.href !== raw)
    throw bad()
  if (
    u.hostname === 'calendar.google.com' &&
    !/%(?:2f|5c|00|0a|0d)/i.test(u.pathname) &&
    /^\/calendar\/ical\/[\w.%+@-]+\/(?:private-[a-zA-Z0-9]+|public)\/basic\.ics$/.test(u.pathname)
  )
    return { kind: 'Google' as const, url: u.href }
  if (
    origins.split(',').some((origin) => origin.trim() === u.origin) &&
    /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname) &&
    !u.hostname.endsWith('.local') &&
    !/%(?:2f|5c|00|0a|0d)/i.test(u.pathname) &&
    /\.ics$/i.test(u.pathname)
  )
    return { kind: 'iCal' as const, url: u.href }
  throw bad()
}
export async function download(env: Env, s: Source) {
  const { url } = feedAddress(s.url!, env.CALENDAR_FEED_ORIGINS)
  const response = await fetch(url, {
    headers: { Accept: 'text/calendar' },
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(12000),
  })
  if (!response.ok) throw Error('Unavailable')
  return new TextDecoder('utf-8', { fatal: true }).decode(await readBoundedStream(response.body, maxSize))
}
export async function load(env: Env, s: Source, from: number, to: number) {
  if (s.kind !== 'File') return occurrences(await download(env, s), s.name, from, to)
  const object = await env.FILES.get(s.key!)
  if (!object) throw Error('Calendar unavailable')
  return occurrences(
    new TextDecoder().decode(await readBoundedStream(object.body, maxSize)),
    s.name,
    from,
    to,
  )
}
export async function sources(env: Env, account: string): Promise<Source[]> {
  const { results } = await env.DB.prepare(
    'SELECT name FROM provider_credentials WHERE name GLOB ? ORDER BY name',
  )
    .bind(prefix(account) + '*')
    .all<{ name: string }>()
  const list = await Promise.all(results.map((r) => readSecret(env, r.name)))
  return list.filter(Boolean).map((raw) => JSON.parse(raw!))
}
export async function calendarRoute(req: Request, env: Env, auth: AuthContext) {
  const me = auth.member
  if (!canAccess(me, 'Calendar')) throw new HttpError(403, 'Calendar access required.')
  const account = await owner(me)
  const list = await sources(env, account)
  if (req.method === 'GET') {
    const u = new URL(req.url)
    const from = Date.parse(u.searchParams.get('from') || ''),
      to = Date.parse(u.searchParams.get('to') || '')
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || to - from > 62 * 86400000)
      throw new HttpError(400, 'Choose up to two months.')
    const published = !!(await readSecret(env, publication(account)))
    const fallback = new Set<string>()
    // Prefer a live source over an identical archived occurrence.
    list.sort((a, b) => Number(a.kind === 'File') - Number(b.kind === 'File'))
    const loaded = await Promise.all(
      list.map(async (s) => {
        try {
          return await load(env, s, from, to)
        } catch {
          if (s.kind !== 'File' && s.key) {
            try {
              fallback.add(s.id)
              return await load(env, { ...s, kind: 'File' }, from, to)
            } catch {
              return null
            }
          }
          return null
        }
      }),
    )
    const events = []
    const seen = new Set<string>()
    for (const i of list.keys())
      for (const item of loaded[i] || []) {
        const identity = JSON.stringify([item.uid, item.start])
        if (seen.has(identity)) continue
        seen.add(identity)
        const { uid, recurrence, location, description, attendees, ...event } = item
        events.push({
          ...event,
          id: 'linked:' + item.start.slice(0, 10) + ':' + (await digest(identity)),
          sourceId: list[i].id,
        })
      }
    for (const item of await syncedEvents(env, account, from, to)) {
      const identity = JSON.stringify([item.uid, item.start])
      const title = JSON.stringify([item.title, item.start])
      if (seen.has(identity) || events.some((e) => JSON.stringify([e.title, e.start]) === title)) continue
      seen.add(identity)
      const { uid, ...event } = item
      events.push({
        ...event,
        notes: '',
        id: 'linked:' + item.start.slice(0, 10) + ':' + (await digest(identity)),
        sourceId: 'sync',
      })
    }
    return json({
      published,
      sources: list.map(({ id, kind, name, count }, i) => ({
        id,
        name,
        kind,
        count,
        fallback: fallback.has(id) && loaded[i] !== null,
        available: loaded[i] !== null && !fallback.has(id),
      })),
      events,
    })
  }
  if (req.method !== 'POST') throw new HttpError(405, 'Use POST.')
  const input = await readJsonObject(req, 6_000_000)
  const remove = (name: string) =>
    env.DB.prepare('DELETE FROM provider_credentials WHERE name=?').bind(name).run()
  if (input.action === 'revoke') {
    await remove(publication(account))
    return json({ ok: true })
  }
  if (input.action === 'publish' || input.action === 'copy') {
    if (!env.PUBLIC_URL)
      throw new HttpError(409, 'Ask your administrator to set PUBLIC_URL before sharing your calendar.')
    const key = publication(account)
    let secret = await readSecret(env, key)
    if (!secret && input.action === 'publish') {
      secret = JSON.stringify({ id: me.id, token: newToken() })
      await (await seal(env, key, secret)).run()
    }
    if (!secret) throw new HttpError(409, 'Create a link first.')
    return json({
      url: new URL(
        '/api/calendar-feed/' + account + '/' + JSON.parse(secret).token + '.ics',
        env.PUBLIC_URL || req.url,
      ).href,
    })
  }
  if (input.action === 'remove') {
    const s = list.find((x) => x.id === input.id)
    if (!s) throw new HttpError(404, 'Calendar not found.')
    if (
      await env.DB.prepare(
        "SELECT 1 FROM calendar_sync_calendars WHERE account=? AND kind='feed' AND remote=?",
      )
        .bind(account, s.id)
        .first()
    )
      throw new HttpError(409, 'Turn off sync for this calendar first.')
    await remove(prefix(account) + s.id)
    if (s.key) await env.FILES.delete(s.key)
    return json({ ok: true })
  }
  const name = requiredText(input.name, 'calendar name', 80)
  const now = Date.now()
  let snapshot = ''
  let s: Source
  if (input.action === 'subscribe') {
    const address = feedAddress(requiredText(input.url, 'calendar link', 2048), env.CALENDAR_FEED_ORIGINS)
    s = { ...address, name, id: await digest(address.url) }
    if (list.some((x) => x.id === s.id)) return json({ ok: true })
    if (list.length >= 10) throw new HttpError(409, 'Remove a calendar before adding another.')
    try {
      snapshot = await download(env, s)
      s.count = parseCalendar(snapshot).rows.length
      occurrences(snapshot, name, now - 86400000, now + 7 * 86400000)
      s.key = 'calendar-links/' + account + '/' + s.id + '.ics'
    } catch {
      throw new HttpError(400, 'Unable to read that calendar. Check the private link or try again later.')
    }
  } else if (input.action === 'import') {
    const text = requiredText(input.text, 'calendar file', maxSize)
    if (new TextEncoder().encode(text).length > maxSize)
      throw new HttpError(413, 'Use a calendar under 5 MB.')
    const id = await digest(text)
    if (list.some((x) => x.id === id)) return json({ ok: true })
    let count: number
    try {
      count = parseCalendar(text).rows.length
      if (!count) throw Error('No events')
      occurrences(text, name, now - 86400000, now + 31 * 86400000)
    } catch {
      throw new HttpError(400, 'Choose a complete iCalendar file with supported events.')
    }
    s = { id, name, kind: 'File', count, key: 'calendar-links/' + account + '/' + id + '.ics' }
  } else throw new HttpError(400, 'Unknown calendar action.')
  if (list.length >= 10) throw new HttpError(409, 'Remove a calendar before adding another.')
  const save = await seal(env, prefix(account) + s.id, JSON.stringify(s))
  if (s.key) await env.FILES.put(s.key, snapshot || String(input.text))
  await save.run()
  return json({ ok: true })
}
export async function serveCalendar(req: Request, env: Env, account: string, token: string) {
  const unavailable = () =>
    new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
  if (
    !['GET', 'HEAD'].includes(req.method) ||
    !env.PUBLIC_URL ||
    new URL(req.url).origin !== new URL(env.PUBLIC_URL).origin
  )
    return unavailable()
  const secret = await readSecret(env, publication(account))
  if (!secret) return unavailable()
  const record = JSON.parse(secret)
  if (!equalDigest(record.token, token)) return unavailable()
  const state = await env.DB.prepare('SELECT document,updated_at FROM workspace_state WHERE id=1').first<{
    document: string
    updated_at: string
  }>()
  if (!state) return unavailable()
  const ws: Workspace = JSON.parse(state.document)
  const me = ws.members.find((m) => m.id === record.id)
  if (!me?.active || !canAccess(me, 'Calendar') || (await owner(me)) !== account) return unavailable()
  const text = calendarText(
    ws.events.filter((e) => e.memberId === me.id),
    new Date(state.updated_at),
    new URL(env.PUBLIC_URL).hostname,
  )
  return new Response(req.method === 'HEAD' ? null : text, {
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  })
}
