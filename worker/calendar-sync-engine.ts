// Decides what mirroring has to change. No I/O, so every rule here is testable on plain data.

export type SyncEvent = {
  // Stable for one occurrence, even when it is moved.
  key: string
  uid: string
  start: string
  end: string
  allDay: boolean
  title: string
  location: string
  notes: string
  busy: boolean
  // Written by this sync. A mirror is never a source.
  mirror: boolean
  // Where the provider keeps it, for calendars that can be written.
  remote: string
}
export type Calendar = {
  id: string
  reads: boolean
  writes: boolean
  detail: 'busy' | 'full'
  removing: boolean
}
export type Link = {
  target: string
  source: string
  sourceKey: string
  remote: string
  sig: string
  state: 'pending' | 'active' | 'suppressed'
  ends: string
}
export type Mirror = {
  title: string
  location: string
  notes: string
  start: string
  end: string
  allDay: boolean
}
export type Change = {
  target: string
  source: string
  sourceKey: string
  event: Mirror
  sig: string
  link?: Link
}

export const mirrorPrefix = 'emcs0'
export const busyTitle = 'Busy'

export function render(e: SyncEvent, detail: Calendar['detail']): Mirror {
  const full = detail === 'full'
  return {
    title: full ? e.title : busyTitle,
    location: full ? e.location : '',
    notes: full ? e.notes : '',
    start: e.start,
    end: e.end,
    allDay: e.allDay,
  }
}
export const signature = (m: Mirror) =>
  JSON.stringify([m.title, m.location, m.notes, m.start, m.end, m.allDay])

// The same meeting on two calendars: one UID at one time, or one title at one time.
const identities = (e: SyncEvent) => [
  JSON.stringify(['uid', e.uid, e.start]),
  JSON.stringify(['name', e.title.trim().toLowerCase(), e.start, e.end]),
]
// Servers may hand back an address encoded differently from the one written.
export function address(remote: string) {
  try {
    return decodeURIComponent(remote)
  } catch {
    return remote
  }
}
const linkKey = (target: string, source: string, sourceKey: string) =>
  JSON.stringify([target, source, sourceKey])

export function plan(
  calendars: Calendar[],
  // A calendar that could not be read is absent. Nothing is concluded from it.
  read: Map<string, SyncEvent[]>,
  links: Link[],
  now: number,
) {
  const creates: Change[] = []
  const updates: Change[] = []
  // Mirrors the calendar owner appears to have deleted.
  const missing: Link[] = []
  const deletes: Link[] = []
  // Links to forget without touching any calendar.
  const forget: Link[] = []
  const byKey = new Map(links.map((l) => [linkKey(l.target, l.source, l.sourceKey), l]))
  const wanted = new Set<string>()
  const byId = new Map(calendars.map((c) => [c.id, c]))
  const sources = calendars.filter((c) => c.reads && !c.removing && read.has(c.id))

  for (const target of calendars) {
    const existing = read.get(target.id)
    if (!target.writes || target.removing || !existing) continue
    const mirrorRemotes = new Set(links.filter((l) => l.target === target.id).map((l) => address(l.remote)))
    const present = new Map(existing.map((e) => [address(e.remote), e]))
    const claimed = new Set<string>()
    for (const e of existing)
      if (!e.mirror && !mirrorRemotes.has(address(e.remote))) for (const id of identities(e)) claimed.add(id)
    const candidates = sources
      .filter((source) => source.id !== target.id)
      .flatMap((source) =>
        read
          .get(source.id)!
          .filter((e) => !e.mirror && e.busy && Date.parse(e.end) > now)
          .map((e) => ({ source, e, link: byKey.get(linkKey(target.id, source.id, e.key)) })),
      )
    // Meetings already mirrored keep their source, so a second copy never churns them.
    candidates.sort((a, b) => Number(!a.link) - Number(!b.link))
    for (const { source, e, link } of candidates) {
      const ids = identities(e)
      if (ids.some((id) => claimed.has(id))) continue
      for (const id of ids) claimed.add(id)
      wanted.add(linkKey(target.id, source.id, e.key))
      if (link?.state === 'suppressed') continue
      const event = render(e, target.detail)
      const change = {
        target: target.id,
        source: source.id,
        sourceKey: e.key,
        event,
        sig: signature(event),
        link,
      }
      if (!link) creates.push(change)
      else if (present.has(address(link.remote))) {
        if (link.sig !== change.sig || link.state === 'pending') updates.push(change)
      } else if (link.state === 'pending') creates.push(change)
      else missing.push(link)
    }
  }

  for (const link of links) {
    if (wanted.has(linkKey(link.target, link.source, link.sourceKey))) continue
    const target = byId.get(link.target)
    const source = byId.get(link.source)
    // Past mirrors stay as history.
    if (!target || Date.parse(link.ends) <= now) forget.push(link)
    else if (!target.removing && !read.has(target.id)) continue
    else if (source && source.reads && !source.removing && !read.has(source.id)) continue
    else if (link.state !== 'suppressed') deletes.push(link)
    // A deleted mirror stays deleted while its source still exists.
    else if (!source || !source.reads || source.removing || target.removing) forget.push(link)
    else if (!read.get(source.id)!.some((e) => e.key === link.sourceKey)) forget.push(link)
  }
  return { creates, updates, missing, deletes, forget }
}
