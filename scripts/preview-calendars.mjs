// Made-up calendars for pull request previews. Preloaded into the preview server, it answers
// https://caldav.example.com from a local file, so calendar sync can be tried with no account.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fakeCalDav, fakeEvent, fakeOrigin } from './fake-caldav.mjs'

const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
const write = (file, store) => writeFileSync(file, JSON.stringify(store))

const file = process.env.PREVIEW_CALENDARS
if (file) {
  const next = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.origin !== fakeOrigin) return next(input, init)
    const server = fakeCalDav(read(file))
    const response = await server.handle(url, init)
    if (['PUT', 'DELETE'].includes(init?.method)) write(file, server.store)
    return response
  }
}

// Tomorrow at a given hour, Pacific standard time.
const tomorrow = (hour) => {
  const day = new Date(Date.now() + 86400000)
  day.setUTCHours(hour + 8, 0, 0, 0)
  return day.getTime()
}
const event = (title, hour, extra) =>
  fakeEvent('sample-' + crypto.randomUUID(), title, tomorrow(hour), tomorrow(hour + 1), extra)

export function sampleCalendars(path) {
  if (existsSync(path)) return
  write(path, {
    names: { work: 'Work', personal: 'Personal', client: 'Client' },
    calendars: {
      work: { 'planning.ics': event('Quarterly planning', 10, ['LOCATION:Room 2']) },
      personal: { 'dentist.ics': event('Dentist', 14) },
      client: {},
    },
  })
}

export function changeCalendar(path, form) {
  const store = read(path)
  const calendar = store.calendars[form.get('calendar')]
  if (!calendar) return
  const remove = form.get('remove')
  if (remove) delete calendar[remove]
  else {
    const title = (form.get('title') || 'New meeting').slice(0, 80).replace(/[\r\n\\;,]/g, ' ')
    const hour = Math.min(22, Math.max(0, Number(form.get('hour')) || 9))
    calendar[crypto.randomUUID() + '.ics'] = event(title, hour)
  }
  write(path, store)
}

const safe = (text) =>
  String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const field = (ics, name) => new RegExp('^' + name + '[^:\\r\\n]*:(.*)$', 'm').exec(ics)?.[1].trim() ?? ''
const when = (value) => {
  const m = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d))?/.exec(value)
  if (!m) return value
  return new Date(Date.UTC(m[1], m[2] - 1, m[3], m[4] || 0, m[5] || 0)).toLocaleString('en-US', {
    timeZone: 'America/Los_Angeles',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

export function calendarPage(path) {
  const store = read(path)
  const form = (inner) => `<form method="post" action="/preview/calendar">${inner}</form>`
  const calendars = Object.entries(store.names)
    .map(([id, name]) => {
      const events = Object.entries(store.calendars[id])
        .map(([key, ics]) =>
          form(
            `<input type="hidden" name="calendar" value="${id}"><input type="hidden" name="remove" value="${safe(key)}">` +
              `${safe(field(ics, 'SUMMARY'))} <small>${safe(when(field(ics, 'DTSTART')))} Pacific</small> <button>Delete</button>`,
          ),
        )
        .join('')
      return `<article><strong>${safe(name)}</strong>${events || '<p>Empty.</p>'}${form(
        `<input type="hidden" name="calendar" value="${id}"><input name="title" placeholder="Title" aria-label="Title"> ` +
          '<input name="hour" type="number" min="0" max="22" value="9" aria-label="Hour tomorrow"> <button>Add tomorrow</button>',
      )}</article>`
    })
    .join('')
  return `<h2 id="calendars">Sample calendars</h2><p>To try calendar sync, sign in, open <b>Calendar → Calendar sync → Connect a CalDAV account</b> and enter server <b>${fakeOrigin}</b>, username <b>alex</b>, password <b>sample</b>. Choose <b>Both ways</b> for two of them, then reload this page.</p>${calendars}`
}
