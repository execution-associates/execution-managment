// A made-up CalDAV server held in memory, for tests and pull request previews.
export const fakeOrigin = 'https://caldav.example.com'

export function fakeCalDav(store = { calendars: {}, names: {} }) {
  const xml = (inner) =>
    new Response(
      `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${inner}</d:multistatus>`,
      {
        status: 207,
      },
    )
  const escape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const reply = (href, props) =>
    `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${props}</d:prop></d:propstat></d:response>`

  async function handle(input, init = {}) {
    const url = new URL(input)
    const method = init.method || 'GET'
    const path = url.pathname
    if (!init.headers?.Authorization?.startsWith('Basic ')) return new Response(null, { status: 401 })
    if (path === '/.well-known/caldav')
      return new Response(null, { status: 301, headers: { Location: '/dav/' } })
    if (method === 'PROPFIND') {
      if (path === '/dav/')
        return xml(
          reply(path, '<d:current-user-principal><d:href>/dav/me/</d:href></d:current-user-principal>'),
        )
      if (path === '/dav/me/')
        return xml(reply(path, '<c:calendar-home-set><d:href>/dav/cal/</d:href></c:calendar-home-set>'))
      return xml(
        Object.entries(store.names)
          .map(([id, name]) =>
            reply(
              `/dav/cal/${id}/`,
              `<d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>${escape(name)}</d:displayname>` +
                '<c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>',
            ),
          )
          .join(''),
      )
    }
    const [, id, file] = path.match(/^\/dav\/cal\/([^/]+)\/(.*)$/) || []
    const calendar = store.calendars[id]
    if (!calendar) return new Response(null, { status: 404 })
    if (method === 'REPORT')
      return xml(
        Object.entries(calendar)
          .map(([name, ics]) =>
            reply(`/dav/cal/${id}/${name}`, `<c:calendar-data>${escape(ics)}</c:calendar-data>`),
          )
          .join(''),
      )
    if (method === 'PUT') {
      calendar[file] = init.body
      return new Response(null, { status: 201 })
    }
    if (!(file in calendar)) return new Response(null, { status: 404 })
    if (method === 'DELETE') {
      delete calendar[file]
      return new Response(null, { status: 204 })
    }
    return new Response(calendar[file])
  }
  return { store, handle }
}

export function fakeEvent(uid, title, start, end, extra = []) {
  const stamp = (d) => new Date(d).toISOString().replace(/[-:]|\.\d{3}/g, '')
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:' + uid,
    'DTSTAMP:' + stamp(start),
    'DTSTART:' + stamp(start),
    'DTEND:' + stamp(end),
    'SUMMARY:' + title,
    ...extra,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n')
}
