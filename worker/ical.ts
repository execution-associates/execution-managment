import ICAL from 'ical.js'
import type { CalendarEvent } from '../src/model'

export type Item = {
  uid: string
  start: string
  end: string
  title: string
  notes: string
  allDay: boolean
  source: string
  busy: boolean
  // For sync. `recurrence` is the original start of one repeat, unchanged when it moves.
  recurrence: string
  location: string
  description: string
  attendees: { address: string; name: string; status: string }[]
}
type Time = InstanceType<typeof ICAL.Time>
type Event = InstanceType<typeof ICAL.Event>
export function parseCalendar(text: string) {
  if (!/^BEGIN:VCALENDAR\b/i.test(text.trim()) || !/END:VCALENDAR$/i.test(text.trim()))
    throw Error('Incomplete calendar')
  const root = new ICAL.Component(ICAL.parse(text.trim()))
  const rows = root.getAllSubcomponents('vevent')
  if (root.name !== 'vcalendar' || rows.length > 10000) throw Error('Invalid calendar')
  for (const row of rows) {
    if (
      !row.getFirstPropertyValue('uid') ||
      (!row.getFirstProperty('dtstart') && row.getFirstPropertyValue('status') !== 'CANCELLED')
    )
      throw Error('Incomplete event')
    const rule = String(row.getFirstPropertyValue('rrule') || '')
    if (/FREQ=(SECONDLY|MINUTELY)|BY(?:SECOND|MINUTE)=[^;]*,/i.test(rule)) throw Error('Too many occurrences')
  }
  return { root, rows }
}

// Preserve date-only values. A floating time without a VTIMEZONE uses the source's IANA name.
function instant(t: Time, fallback: string) {
  if (t.isDate) return t.toString()
  if (t.zone.tzid !== 'floating') return t.toJSDate().toISOString()
  const zone = (t as Time & { timezone?: string }).timezone || fallback
  const windows = new Map([
    ['Pacific Standard Time', 'America/Los_Angeles'],
    ['Mountain Standard Time', 'America/Denver'],
    ['Central Standard Time', 'America/Chicago'],
    ['Eastern Standard Time', 'America/New_York'],
    ['US Mountain Standard Time', 'America/Phoenix'],
  ])
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone: windows.get(zone) ?? zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
  const time = Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second)
  let ms = time
  for (let i = 0; i < 3; i++) {
    const p = Object.fromEntries(format.formatToParts(ms).map((x) => [x.type, Number(x.value)]))
    const diff = time - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
    if (!diff) break
    ms += diff
  }
  return new Date(ms).toISOString()
}
export function occurrences(text: string, source: string, from: number, to: number): Item[] {
  const { root, rows } = parseCalendar(text)
  const masters = rows.filter((row) => !row.hasProperty('recurrence-id'))
  const ids = new Set(masters.map((row) => row.getFirstPropertyValue('uid')))
  const standalone = rows.filter(
    (row) => row.hasProperty('recurrence-id') && !ids.has(row.getFirstPropertyValue('uid')),
  )
  const zone = String(root.getFirstPropertyValue('x-wr-timezone') || 'UTC')
  const items: Item[] = []
  let characters = 0
  let count = 0
  function eventZone(ev: Event) {
    return String(ev.component.getFirstProperty('dtstart')?.getParameter('tzid') || zone)
  }
  function add(ev: Event, st: Time, en: Time, recurrence = '') {
    if (ev.component.getFirstPropertyValue('status') === 'CANCELLED') return
    const start = instant(st, eventZone(ev)),
      end = instant(en, eventZone(ev))
    if (Date.parse(start) >= to || Math.max(Date.parse(end), Date.parse(start) + 1) <= from) return
    const guests = ev.attendees.map((p) =>
      [p.getParameter('cn') || String(p.getFirstValue()).replace(/^mailto:/i, ''), p.getParameter('partstat')]
        .filter(Boolean)
        .join(' · '),
    )
    const attendees = ev.attendees.map((p) => ({
      address: String(p.getFirstValue()),
      name: String(p.getParameter('cn') || String(p.getFirstValue()).replace(/^mailto:/i, '')),
      status: String(p.getParameter('partstat') || ''),
    }))
    const item = {
      uid: ev.uid,
      recurrence,
      location: ev.location || '',
      description: ev.description || '',
      attendees,
      start,
      end,
      source,
      title: ev.summary || 'Untitled event',
      allDay: st.isDate,
      busy: ev.component.getFirstPropertyValue('transp') !== 'TRANSPARENT',
      notes: [
        ev.location,
        ev.description,
        ev.component.getFirstPropertyValue('url'),
        ev.component.getFirstPropertyValue('conference'),
        ...guests,
      ]
        .filter(Boolean)
        .join('\n'),
    }
    characters += item.title.length + item.notes.length + item.uid.length
    if (characters > 1_500_000 || items.length >= 5000) throw Error('Too many visible events')
    items.push(item)
  }
  for (const row of [...masters, ...standalone]) {
    const moved = standalone.includes(row) && row.getFirstPropertyValue('recurrence-id')
    if (row.getFirstPropertyValue('status') === 'CANCELLED') continue
    const ev = new ICAL.Event(row)
    if (!ev.isRecurring()) {
      add(ev, ev.startDate, ev.endDate, moved ? String(moved) : '')
      continue
    }
    const it = ev.iterator()
    for (let next = it.next(); next; next = it.next()) {
      if (++count > 30000) throw Error('Too many occurrences')
      if (Date.parse(instant(next, eventZone(ev))) >= to) break
      const info = ev.getOccurrenceDetails(next)
      add(info.item, info.startDate, info.endDate, instant(next, eventZone(ev)))
    }
    for (const ex of Object.values(ev.exceptions)) {
      if (
        ex.recurrenceId &&
        Date.parse(instant(ex.recurrenceId, eventZone(ev))) >= to &&
        ex.component.getFirstPropertyValue('status') !== 'CANCELLED'
      )
        add(ex, ex.startDate, ex.endDate, instant(ex.recurrenceId, eventZone(ev)))
    }
  }
  return items
}
export function calendarText(events: CalendarEvent[], updated: Date, domain: string) {
  const root = new ICAL.Component('vcalendar')
  root.updatePropertyWithValue('version', '2.0')
  root.updatePropertyWithValue('prodid', '-//Execution Managment//CRM calendar//EN')
  root.updatePropertyWithValue('x-wr-calname', 'My CRM calendar')
  for (const row of events) {
    if (!Number.isFinite(Date.parse(row.start)) || !Number.isFinite(Date.parse(row.end))) continue
    const event = new ICAL.Event()
    event.uid = row.id + '@' + domain
    event.summary = row.title
    event.description = row.notes || ''
    event.startDate = ICAL.Time.fromJSDate(new Date(row.start), true)
    event.endDate = ICAL.Time.fromJSDate(new Date(row.end), true)
    event.component.updatePropertyWithValue('dtstamp', ICAL.Time.fromJSDate(updated, true))
    root.addSubcomponent(event.component)
  }
  return root.toString() + '\r\n'
}
