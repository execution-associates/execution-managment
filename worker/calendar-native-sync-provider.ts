import { digest, isObject, readBoundedStream } from './http'

export type CalendarProvider = 'google' | 'microsoft'
export type Connection = { provider: CalendarProvider; token: string; calendar: string }
export type Schedule = { title: string; start: string; end: string }
export type RemoteEvent = Schedule & {
  id: string
  etag: string
  allDay: boolean
  busy: boolean
  /** Guests, a repeat rule, another organizer or a special type. The CRM never writes to these. */
  locked: boolean
  /** A single timed event that a CRM event can represent. */
  plain: boolean
}
export type ErrorKind = 'auth' | 'busy' | 'gone' | 'stale' | 'duplicate' | 'rejected'
export class ProviderError extends Error {
  constructor(
    readonly kind: ErrorKind,
    readonly retryAfter = 0,
  ) {
    super(kind)
  }
}

const bases = {
  google: 'https://www.googleapis.com/calendar/v3/',
  microsoft: 'https://graph.microsoft.com/v1.0/',
}
const timeout = 10_000
const pageLimit = 2
const property = 'String {6d2f1c0e-7f0b-4b53-9c55-6b0f7a3c2e91} Name ExecutionCrmEvent'
const select = '$select=id,subject,start,end,isAllDay,isCancelled,isOrganizer,type,attendees,showAs,changeKey'

/** One bounded request. Redirects are never followed, so a token cannot leave the provider. */
export async function providerFetch(url: string, init: RequestInit) {
  let response: Response
  try {
    response = await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(timeout) })
  } catch {
    throw new ProviderError('busy')
  }
  if (!response.ok) {
    const { status } = response
    const wait = Number(response.headers.get('Retry-After'))
    await response.body?.cancel().catch(() => undefined)
    const kinds: Record<number, ErrorKind> = {
      400: 'rejected',
      401: 'auth',
      404: 'gone',
      409: 'duplicate',
      410: 'gone',
      412: 'stale',
      422: 'rejected',
    }
    // Google reports rate limits as 403 or 429. Any unknown answer is treated as uncertain.
    throw new ProviderError(kinds[status] ?? 'busy', wait > 0 ? wait : 0)
  }
  try {
    const body = new TextDecoder().decode(await readBoundedStream(response.body, 5_000_000))
    // Deletes and revocations can succeed without a body. Writes check for the event they need.
    if (!body.trim()) return {}
    const data: unknown = JSON.parse(body)
    if (isObject(data)) return data
  } catch {
    /* An unreadable answer is as uncertain as a lost one. */
  }
  throw new ProviderError('busy')
}

function call(c: Connection, path: string, method = 'GET', body?: unknown, etag?: string) {
  return providerFetch(path.startsWith('https://') ? path : bases[c.provider] + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + c.token,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(etag ? { 'If-Match': etag } : {}),
      ...(c.provider === 'microsoft' ? { Prefer: 'IdType="ImmutableId", outlook.timezone="UTC"' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
}

const calendarPath = (c: Connection) =>
  (c.provider === 'google' ? 'calendars/' : 'me/calendars/') + encodeURIComponent(c.calendar)
const eventPath = (c: Connection, id: string) => calendarPath(c) + '/events/' + encodeURIComponent(id)
const text = (value: unknown) => (typeof value === 'string' ? value : '')
const seconds = (value: string) => new Date(value).toISOString().slice(0, 19) + 'Z'
const rows = (value: unknown) => (Array.isArray(value) ? value.filter(isObject) : [])
const cleanTitle = (value: unknown) => text(value).trim().slice(0, 1000).trim() || '(No title)'

export const scheduleHash = (s: Schedule) =>
  digest(JSON.stringify([s.title.trim(), seconds(s.start), seconds(s.end)]))

/** Returns null for a canceled or unreadable event. */
export function parseEvent(provider: CalendarProvider, row: Record<string, unknown>): RemoteEvent | null {
  const id = text(row.id)
  const start = isObject(row.start) ? row.start : {}
  const end = isObject(row.end) ? row.end : {}
  const guests = Array.isArray(row.attendees) && row.attendees.length > 0
  if (!id) return null
  try {
    if (provider === 'google') {
      if (row.status === 'cancelled') return null
      const allDay = Boolean(start.date)
      const repeats = Boolean(row.recurrence || row.recurringEventId)
      const organizer = isObject(row.organizer) ? row.organizer : null
      return {
        id,
        etag: text(row.etag),
        title: cleanTitle(row.summary),
        start: allDay ? text(start.date) : new Date(text(start.dateTime)).toISOString(),
        end: allDay ? text(end.date) : new Date(text(end.dateTime)).toISOString(),
        allDay,
        busy: row.transparency !== 'transparent',
        plain: !allDay && !repeats,
        locked:
          allDay ||
          repeats ||
          guests ||
          row.attendeesOmitted === true ||
          row.locked === true ||
          (organizer !== null && organizer.self !== true) ||
          (row.eventType !== undefined && row.eventType !== 'default'),
      }
    }
    if (row.isCancelled === true) return null
    const allDay = row.isAllDay === true
    const single = row.type === undefined || row.type === 'singleInstance'
    const at = (part: Record<string, unknown>) =>
      allDay
        ? text(part.dateTime).slice(0, 10)
        : new Date(text(part.dateTime).slice(0, 19) + 'Z').toISOString()
    return {
      id,
      etag: text(row['@odata.etag']) || 'W/"' + text(row.changeKey) + '"',
      title: cleanTitle(row.subject),
      start: at(start),
      end: at(end),
      allDay,
      busy: row.showAs !== 'free',
      plain: !allDay && single,
      locked: allDay || !single || guests || row.isOrganizer === false,
    }
  } catch {
    return null
  }
}

function parsed(c: Connection, row: Record<string, unknown>, missing: ErrorKind = 'gone') {
  const event = parseEvent(c.provider, row)
  if (!event) throw new ProviderError(missing)
  return event
}

export async function getEvent(c: Connection, id: string) {
  return parsed(c, await call(c, eventPath(c, id) + (c.provider === 'google' ? '' : '?' + select)))
}

/**
 * Lists a date window, two pages at most. With a member marker, Google returns only the
 * copies this CRM made. Microsoft returns the whole window of the selected calendar.
 */
export async function listEvents(c: Connection, from: number, to: number, member?: string) {
  const start = new Date(from).toISOString()
  const end = new Date(to).toISOString()
  const google = c.provider === 'google'
  const query = google
    ? new URLSearchParams({
        timeMin: start,
        timeMax: end,
        maxResults: '250',
        singleEvents: String(!member),
        maxAttendees: '1',
        ...(member ? { privateExtendedProperty: 'crmMember=' + member } : {}),
      }).toString()
    : 'startDateTime=' + start + '&endDateTime=' + end + '&$top=250&' + select
  const first = calendarPath(c) + (google ? '/events?' : '/calendarView?') + query
  const events: RemoteEvent[] = []
  let next = first
  for (let page = 0; page < pageLimit; page++) {
    const data = await call(c, next)
    for (const row of rows(google ? data.items : data.value)) {
      const event = parseEvent(c.provider, row)
      if (event) events.push(event)
    }
    const more = text(google ? data.nextPageToken : data['@odata.nextLink'])
    if (!more) return { events, complete: true }
    // The next link carries the token's authority. Accept it only for this provider's API.
    if (!google && !more.startsWith(bases.microsoft + 'me/')) throw new ProviderError('busy')
    next = google ? first + '&pageToken=' + encodeURIComponent(more) : more
  }
  return { events, complete: false }
}

/** Finds a copy an earlier attempt already made. */
export async function findCopy(c: Connection, marker: string) {
  const query =
    c.provider === 'google'
      ? 'maxResults=2&privateExtendedProperty=' + encodeURIComponent('crmEvent=' + marker)
      : '$top=2&' +
        select +
        '&$filter=' +
        encodeURIComponent(
          `singleValueExtendedProperties/Any(ep: ep/id eq '${property}' and ep/value eq '${marker}')`,
        )
  const data = await call(c, calendarPath(c) + '/events?' + query)
  for (const row of rows(c.provider === 'google' ? data.items : data.value)) {
    const event = parseEvent(c.provider, row)
    if (event) return event
  }
  return null
}

function scheduleBody(c: Connection, s: Schedule) {
  const start = seconds(s.start)
  const end = seconds(s.end)
  if (c.provider === 'google')
    return { summary: s.title.trim(), start: { dateTime: start }, end: { dateTime: end } }
  const at = (value: string) => ({ dateTime: value.slice(0, 19), timeZone: 'UTC' })
  return { subject: s.title.trim(), start: at(start), end: at(end) }
}

// Bodies never contain guests, notes or conferencing. Google is also told to notify nobody.
const quiet = '?sendUpdates=none'

export async function insertEvent(
  c: Connection,
  s: Schedule,
  attempt: string,
  marker: string,
  member: string,
) {
  const body = scheduleBody(c, s)
  const google = c.provider === 'google'
  return parsed(
    c,
    await call(
      c,
      calendarPath(c) + '/events' + (google ? quiet : ''),
      'POST',
      google
        ? { ...body, id: attempt, extendedProperties: { private: { crmEvent: marker, crmMember: member } } }
        : {
            ...body,
            transactionId: attempt,
            singleValueExtendedProperties: [{ id: property, value: marker }],
          },
    ),
    'busy',
  )
}

export async function patchEvent(c: Connection, id: string, etag: string, s: Schedule) {
  const path = eventPath(c, id) + (c.provider === 'google' ? quiet : '')
  return parsed(c, await call(c, path, 'PATCH', scheduleBody(c, s), etag), 'busy')
}

export async function deleteEvent(c: Connection, id: string, etag: string) {
  const path = eventPath(c, id) + (c.provider === 'google' ? quiet : '')
  await call(c, path, 'DELETE', undefined, etag)
}

/** Calendars this account owns and can write to. */
export async function listCalendars(provider: CalendarProvider, token: string) {
  const c = { provider, token, calendar: '' }
  if (provider === 'google') {
    const data = await call(c, 'users/me/calendarList?minAccessRole=owner&maxResults=250')
    return rows(data.items)
      .filter((row) => row.accessRole === 'owner' && text(row.id))
      .map((row) => ({
        id: text(row.id),
        name: (text(row.summaryOverride) || text(row.summary) || 'Calendar').slice(0, 200),
        primary: row.primary === true,
      }))
  }
  const data = await call(c, 'me/calendars?$top=100&$select=id,name,canEdit,isDefaultCalendar,owner')
  const list = rows(data.value)
  const address = (row?: Record<string, unknown>) =>
    row && isObject(row.owner) ? text(row.owner.address).toLowerCase() : ''
  const me = address(list.find((row) => row.isDefaultCalendar === true))
  return list
    .filter((row) => row.canEdit === true && text(row.id) && address(row) === me)
    .map((row) => ({
      id: text(row.id),
      name: (text(row.name) || 'Calendar').slice(0, 200),
      primary: row.isDefaultCalendar === true,
    }))
}
