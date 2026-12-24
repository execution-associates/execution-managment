// Made-up calendars for previews, kept in the preview's own bucket. Branches without calendar
// sync have no fake CalDAV server, so the build swaps in calendar-server.mjs or a stub.
import { fakeCalDav, fakeEvent, fakeOrigin } from './calendar-server.mjs'

const key = 'preview/calendars.json'

// Tomorrow at a given hour, Pacific standard time.
const tomorrow = (hour) => {
  const day = new Date(Date.now() + 86400000)
  day.setUTCHours(hour + 8, 0, 0, 0)
  return day.getTime()
}
const event = (title, hour, extra) =>
  fakeEvent('sample-' + crypto.randomUUID(), title, tomorrow(hour), tomorrow(hour + 1), extra)

async function load(files) {
  const saved = await files.get(key)
  if (saved) return saved.json()
  const store = {
    names: { work: 'Work', personal: 'Personal', client: 'Client' },
    calendars: {
      work: { 'planning.ics': event('Quarterly planning', 10, ['LOCATION:Room 2']) },
      personal: { 'dentist.ics': event('Dentist', 14) },
      client: {},
    },
  }
  await save(files, store)
  return store
}
const save = (files, store) => files.put(key, JSON.stringify(store))

export const fakeFetch =
  fakeCalDav &&
  (async (files, url, init) => {
    if (url.origin !== fakeOrigin || !files) return
    const server = fakeCalDav(await load(files))
    const response = await server.handle(url, init)
    if (['PUT', 'DELETE'].includes(init?.method)) await save(files, server.store)
    return response
  })

export async function changeCalendar(files, form) {
  if (!fakeCalDav) return
  const store = await load(files)
  const calendar = store.calendars[form.get('calendar')]
  if (!calendar) return
  const remove = form.get('remove')
  if (remove) delete calendar[remove]
  else {
    const title = (form.get('title') || 'New meeting').slice(0, 80).replace(/[\r\n\\;,]/g, ' ')
    const hour = Math.min(22, Math.max(0, Number(form.get('hour')) || 9))
    calendar[crypto.randomUUID() + '.ics'] = event(title, hour)
  }
  await save(files, store)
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

export async function calendarPage(files) {
  if (!fakeCalDav) return ''
  const store = await load(files)
  const form = (inner) => `<form method="post" action="/preview/calendar">${inner}</form>`
  const calendars = Object.entries(store.names)
    .map(([id, name]) => {
      const events = Object.entries(store.calendars[id])
        .map(([file, ics]) =>
          form(
            `<input type="hidden" name="calendar" value="${id}"><input type="hidden" name="remove" value="${safe(file)}">` +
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
