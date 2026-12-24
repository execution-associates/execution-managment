// Reads and writes member calendars over CalDAV and the Google Calendar API.
// Nothing here ever adds a guest or an organizer to an event, so no invitation can be sent.
import ICAL from 'ical.js'
import { occurrences } from './ical'
import { mirrorPrefix, type Mirror, type SyncEvent } from './calendar-sync-engine'
import { HttpError, readBoundedStream } from './http'

export type RemoteCalendar = { remote: string; name: string; writable: boolean }
export type Provider = {
  list(remote: string, from: number, to: number): Promise<SyncEvent[]>
  // Returns where the mirror is kept. Writing the same id twice updates it.
  put(remote: string, id: string, event: Mirror, at?: string): Promise<string>
  exists(remote: string, at: string): Promise<boolean>
  // False means the event was left alone because someone added guests to it.
  remove(remote: string, at: string): Promise<boolean>
}

const limit = 8_000_000
async function body(response: Response) {
  return new TextDecoder().decode(await readBoundedStream(response.body, limit))
}
const timeout = () => AbortSignal.timeout(20000)

// CalDAV

export const builtInCalDav = ['https://caldav.icloud.com', 'https://caldav.fastmail.com']

export function calDavOrigin(raw: string, configured = '') {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new HttpError(400, 'Enter the calendar server as an https:// address.')
  }
  const allowed = [...builtInCalDav, ...configured.split(',').map((o) => o.trim())]
  const icloud = /^p\d+-caldav\.icloud\.com$/.test(url.hostname) && allowed.includes(builtInCalDav[0])
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !(allowed.includes(url.origin) || icloud)
  )
    throw new HttpError(400, 'Ask your administrator to allow this calendar server (CALDAV_ORIGINS).')
  return url
}

type Node = { name: string; attribute: string; children: Node[]; text: string }
const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const unescape = (s: string) =>
  s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (all, e: string) =>
    e[0] === '#'
      ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)))
      : (entities[e] ?? all),
  )
// Enough XML for a WebDAV multistatus. Namespace prefixes are dropped.
export function parseXml(xml: string) {
  const root: Node = { name: '', attribute: '', children: [], text: '' }
  const stack = [root]
  const token =
    /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<(\/)?([\w.-]+:)?([\w.-]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/)?>|([^<]+)/g
  for (const m of xml.matchAll(token)) {
    const top = stack[stack.length - 1]
    if (m[1] !== undefined) top.text += m[1]
    else if (m[7] !== undefined) top.text += unescape(m[7])
    else if (m[4]) {
      if (m[2]) {
        if (stack.length > 1) stack.pop()
      } else {
        const attribute = /\bname\s*=\s*["']([^"']*)["']/.exec(m[5] || '')?.[1] ?? ''
        const node: Node = { name: m[4].toLowerCase(), attribute, children: [], text: '' }
        top.children.push(node)
        if (!m[6]) stack.push(node)
      }
    }
  }
  return root
}
const all = (node: Node, name: string): Node[] =>
  node.children.flatMap((c) => (c.name === name ? [c] : all(c, name)))
const first = (node: Node, name: string) => all(node, name)[0]

export function calDav(account: { server: string; username: string; password: string }, origins = '') {
  const authorization =
    'Basic ' +
    btoa(String.fromCharCode(...new TextEncoder().encode(account.username + ':' + account.password)))

  async function request(
    method: string,
    target: string,
    payload?: string,
    headers: Record<string, string> = {},
  ) {
    let url = calDavOrigin(new URL(target, account.server).href, origins)
    for (let hop = 0; hop < 4; hop++) {
      const response = await fetch(url.href, {
        method,
        body: payload,
        headers: { Authorization: authorization, ...headers },
        redirect: 'manual',
        signal: timeout(),
      })
      const location = response.headers.get('Location')
      if (![301, 302, 307, 308].includes(response.status) || !location) return { response, url }
      // Every redirect is checked again before the password goes with it.
      url = calDavOrigin(new URL(location, url).href, origins)
    }
    throw Error('Too many redirects')
  }
  async function propfind(path: string, depth: string, props: string) {
    const { response, url } = await request(
      'PROPFIND',
      path,
      '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop>' +
        props +
        '</d:prop></d:propfind>',
      { Depth: depth, 'Content-Type': 'application/xml; charset=utf-8' },
    )
    if (response.status === 401)
      throw new HttpError(400, 'The calendar server refused that username and password.')
    if (response.status !== 207) throw Error('Calendar server returned ' + response.status)
    return { tree: parseXml(await body(response)), url }
  }
  async function discover(): Promise<RemoteCalendar[]> {
    const start = new URL(account.server).pathname === '/' ? '/.well-known/caldav' : account.server
    const principal = await propfind(start, '0', '<d:current-user-principal/>').catch(async (error) => {
      if (error instanceof HttpError) throw error
      return propfind(account.server, '0', '<d:current-user-principal/>')
    })
    const principalHref = first(
      first(principal.tree, 'current-user-principal') ?? principal.tree,
      'href',
    )?.text.trim()
    if (!principalHref) throw Error('No calendar account found')
    const home = await propfind(new URL(principalHref, principal.url).href, '0', '<c:calendar-home-set/>')
    const homeHref = first(first(home.tree, 'calendar-home-set') ?? home.tree, 'href')?.text.trim()
    if (!homeHref) throw Error('No calendar home found')
    const list = await propfind(
      new URL(homeHref, home.url).href,
      '1',
      '<d:resourcetype/><d:displayname/><d:current-user-privilege-set/><c:supported-calendar-component-set/>',
    )
    return all(list.tree, 'response').flatMap((r) => {
      const type = first(r, 'resourcetype')
      const href = first(r, 'href')?.text.trim()
      if (!href || !type?.children.some((c) => c.name === 'calendar')) return []
      // A task list reports the same resource type, so require event support when it says.
      const components = first(r, 'supported-calendar-component-set')
      if (components && !components.children.some((c) => c.attribute === 'VEVENT')) return []
      const privileges = first(r, 'current-user-privilege-set')
      const writable =
        !privileges || ['all', 'write', 'write-content', 'bind'].some((p) => all(privileges, p).length)
      return [
        {
          remote: new URL(href, list.url).href,
          name: first(r, 'displayname')?.text.trim() || 'Calendar',
          writable,
        },
      ]
    })
  }
  const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g, '')

  const provider: Provider = {
    async list(remote, from, to) {
      const { response, url } = await request(
        'REPORT',
        remote,
        '<?xml version="1.0" encoding="utf-8"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">' +
          '<d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR">' +
          `<c:comp-filter name="VEVENT"><c:time-range start="${stamp(from)}" end="${stamp(to)}"/></c:comp-filter>` +
          '</c:comp-filter></c:filter></c:calendar-query>',
        { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' },
      )
      if (response.status !== 207) throw Error('Calendar server returned ' + response.status)
      return all(parseXml(await body(response)), 'response').flatMap((r) => {
        const href = first(r, 'href')?.text.trim()
        const data = first(r, 'calendar-data')?.text
        if (!href || !data) return []
        const at = new URL(href, url).href
        return eventsFromIcs(data, from, to, account.username).map((e) => ({ ...e, remote: at }))
      })
    },
    async put(remote, id, event, at) {
      const target = at || new URL(id + '.ics', remote.endsWith('/') ? remote : remote + '/').href
      const { response } = await request('PUT', target, mirrorIcs(id, event), {
        'Content-Type': 'text/calendar; charset=utf-8',
      })
      if (!response.ok) throw Error('Calendar server returned ' + response.status)
      return target
    },
    async exists(_remote, at) {
      const { response } = await request('GET', at)
      if (response.status === 404 || response.status === 410) return false
      if (!response.ok) throw Error('Calendar server returned ' + response.status)
      return true
    },
    async remove(_remote, at) {
      const { response } = await request('GET', at)
      if (response.status === 404 || response.status === 410) return true
      if (!response.ok) throw Error('Calendar server returned ' + response.status)
      if (/^ATTENDEE[;:]/im.test(await body(response))) return false
      const removed = (await request('DELETE', at)).response
      if (!removed.ok && removed.status !== 404) throw Error('Calendar server returned ' + removed.status)
      return true
    },
  }
  return { ...provider, discover }
}

export function eventsFromIcs(text: string, from: number, to: number, self = ''): SyncEvent[] {
  const me = 'mailto:' + self.toLowerCase()
  return occurrences(text, '', from, to).map((item) => {
    const allDay = item.allDay
    const start = allDay ? item.start + 'T00:00:00.000Z' : item.start
    let end = allDay ? item.end + 'T00:00:00.000Z' : item.end
    if (Date.parse(end) <= Date.parse(start))
      end = new Date(Date.parse(start) + (allDay ? 86400000 : 60000)).toISOString()
    const declined = item.attendees.some((a) => a.address.toLowerCase() === me && a.status === 'DECLINED')
    return {
      key: item.recurrence ? item.uid + '|' + item.recurrence : item.uid,
      uid: item.uid,
      start,
      end,
      allDay,
      title: item.title,
      location: item.location,
      notes: [
        item.description,
        item.attendees.length ? 'Guests: ' + item.attendees.map((a) => a.name).join(', ') : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
      busy: item.busy && !declined,
      mirror: item.uid.startsWith(mirrorPrefix),
      remote: '',
    }
  })
}

export function mirrorIcs(uid: string, event: Mirror) {
  const root = new ICAL.Component('vcalendar')
  root.updatePropertyWithValue('version', '2.0')
  root.updatePropertyWithValue('prodid', '-//Execution Managment//Calendar sync//EN')
  const row = new ICAL.Component('vevent')
  row.updatePropertyWithValue('uid', uid)
  row.updatePropertyWithValue('dtstamp', ICAL.Time.fromJSDate(new Date(), true))
  for (const [name, value] of [
    ['dtstart', event.start],
    ['dtend', event.end],
  ] as const)
    row.updatePropertyWithValue(
      name,
      event.allDay
        ? ICAL.Time.fromDateString(value.slice(0, 10))
        : ICAL.Time.fromJSDate(new Date(value), true),
    )
  row.updatePropertyWithValue('summary', event.title)
  if (event.location) row.updatePropertyWithValue('location', event.location)
  if (event.notes) row.updatePropertyWithValue('description', event.notes)
  row.updatePropertyWithValue('transp', 'OPAQUE')
  root.addSubcomponent(row)
  return root.toString() + '\r\n'
}

// Google

type GoogleEvent = {
  id: string
  iCalUID?: string
  status?: string
  summary?: string
  description?: string
  location?: string
  transparency?: string
  eventType?: string
  recurringEventId?: string
  originalStartTime?: { date?: string; dateTime?: string }
  start?: { date?: string; dateTime?: string }
  end?: { date?: string; dateTime?: string }
  attendees?: { email?: string; displayName?: string; self?: boolean; responseStatus?: string }[]
  extendedProperties?: { private?: Record<string, string> }
}
const googleTime = (t?: { date?: string; dateTime?: string }) =>
  t?.dateTime ? new Date(t.dateTime).toISOString() : t?.date ? t.date + 'T00:00:00.000Z' : ''

export function google(accessToken: () => Promise<string>) {
  async function request(method: string, path: string, payload?: unknown) {
    return fetch('https://www.googleapis.com/calendar/v3' + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + (await accessToken()),
        ...(payload ? { 'Content-Type': 'application/json' } : {}),
      },
      body: payload ? JSON.stringify(payload) : undefined,
      redirect: 'error',
      signal: timeout(),
    })
  }
  async function pages<T>(path: string) {
    const items: T[] = []
    let page = ''
    for (let i = 0; i < 10; i++) {
      const response = await request('GET', path + (page ? '&pageToken=' + encodeURIComponent(page) : ''))
      if (!response.ok) throw Error('Google Calendar returned ' + response.status)
      const data = JSON.parse(await body(response)) as { items?: T[]; nextPageToken?: string }
      items.push(...(data.items || []))
      if (!data.nextPageToken) return items
      page = data.nextPageToken
    }
    throw Error('Too many events')
  }
  const events = (remote: string) => '/calendars/' + encodeURIComponent(remote) + '/events'
  const resource = (id: string, event: Mirror) => ({
    id,
    status: 'confirmed',
    summary: event.title,
    location: event.location,
    description: event.notes,
    start: event.allDay ? { date: event.start.slice(0, 10) } : { dateTime: event.start },
    end: event.allDay ? { date: event.end.slice(0, 10) } : { dateTime: event.end },
    transparency: 'opaque',
    visibility: 'default',
    reminders: { useDefault: false },
    extendedProperties: { private: { crmSync: '1' } },
  })
  async function get(remote: string, id: string) {
    const response = await request('GET', events(remote) + '/' + encodeURIComponent(id))
    if (response.status === 404 || response.status === 410) return null
    if (!response.ok) throw Error('Google Calendar returned ' + response.status)
    const event = JSON.parse(await body(response)) as GoogleEvent
    return event.status === 'cancelled' ? null : event
  }
  const provider: Provider = {
    async list(remote, from, to) {
      const query = new URLSearchParams({
        singleEvents: 'true',
        timeMin: new Date(from).toISOString(),
        timeMax: new Date(to).toISOString(),
        maxResults: '2500',
      })
      return (await pages<GoogleEvent>(events(remote) + '?' + query)).flatMap((e) => {
        const start = googleTime(e.start),
          end = googleTime(e.end)
        if (
          e.status === 'cancelled' ||
          !start ||
          !end ||
          e.eventType === 'workingLocation' ||
          e.eventType === 'birthday'
        )
          return []
        const uid = e.iCalUID || e.id
        const guests = (e.attendees || []).map((a) => a.displayName || a.email || '').filter(Boolean)
        return [
          {
            key: e.recurringEventId ? uid + '|' + googleTime(e.originalStartTime) : uid,
            uid,
            start,
            end,
            allDay: !!e.start?.date,
            title: e.summary || 'Untitled event',
            location: e.location || '',
            notes: [e.description, guests.length ? 'Guests: ' + guests.join(', ') : '']
              .filter(Boolean)
              .join('\n\n'),
            busy:
              e.transparency !== 'transparent' &&
              !e.attendees?.some((a) => a.self && a.responseStatus === 'declined'),
            mirror:
              e.id.startsWith(mirrorPrefix) ||
              uid.startsWith(mirrorPrefix) ||
              !!e.extendedProperties?.private?.crmSync,
            remote: e.id,
          },
        ]
      })
    },
    async put(remote, id, event, at) {
      const target = at || id
      if (!at) {
        const created = await request('POST', events(remote) + '?sendUpdates=none', resource(id, event))
        if (created.ok) return id
        if (created.status !== 409) throw Error('Google Calendar returned ' + created.status)
      }
      const updated = await request(
        'PATCH',
        events(remote) + '/' + encodeURIComponent(target) + '?sendUpdates=none',
        { ...resource(target, event), id: undefined },
      )
      if (!updated.ok) throw Error('Google Calendar returned ' + updated.status)
      return target
    },
    async exists(remote, at) {
      return !!(await get(remote, at))
    },
    async remove(remote, at) {
      const event = await get(remote, at)
      if (!event) return true
      if (event.attendees?.length) return false
      const removed = await request(
        'DELETE',
        events(remote) + '/' + encodeURIComponent(at) + '?sendUpdates=none',
      )
      if (!removed.ok && removed.status !== 404 && removed.status !== 410)
        throw Error('Google Calendar returned ' + removed.status)
      return true
    },
  }
  async function discover(): Promise<RemoteCalendar[]> {
    const items = await pages<{
      id: string
      summary?: string
      summaryOverride?: string
      accessRole?: string
      primary?: boolean
    }>('/users/me/calendarList?maxResults=250')
    // The primary calendar goes first.
    items.sort((a, b) => Number(!!b.primary) - Number(!!a.primary))
    return items.map((c) => ({
      remote: c.id,
      name: c.summaryOverride || c.summary || c.id,
      writable: c.accessRole === 'owner' || c.accessRole === 'writer',
    }))
  }
  return { ...provider, discover }
}
