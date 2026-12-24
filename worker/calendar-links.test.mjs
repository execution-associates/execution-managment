import { it, expect, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { testDatabase } from './mail-fixture'
import { calendarRoute } from './calendar-links'

it('refreshes a linked calendar, flags outages, never sends invitations or shares the private URL', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(readFileSync(new URL('../migrations/0003_providers.sql', import.meta.url), 'utf8'))
  db.exec(readFileSync(new URL('../migrations/0046_calendar_sync.sql', import.meta.url), 'utf8'))
  const host = 'https://calendar.example.org'
  const url = host + '/private-alice.ics'
  const objects = new Map()
  const env = {
    DB: testDatabase(db),
    CREDENTIALS_KEY: crypto.randomUUID(),
    CALENDAR_FEED_ORIGINS: host,
    FILES: {
      put: async (k, v) => objects.set(k, v),
      get: async (k) => new Response(objects.get(k)),
      delete: async (k) => objects.delete(k),
    },
  }
  const me = { id: 'm1', email: 'alice@example.org', role: 'member', active: true, access: ['Calendar'] }
  const route = async (body, member = me) =>
    (
      await calendarRoute(
        new Request(
          'https://crm.example.org/api/calendar-links?from=2026-04-01&to=2026-04-30',
          body
            ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
            : {},
        ),
        env,
        { member },
      )
    ).json()
  let status = 'Planned'
  const download = vi.fn(async (target, opts) => {
    if (!status) throw Error('Offline')
    const data = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'METHOD:REQUEST',
      'BEGIN:VEVENT',
      'UID:1',
      'SUMMARY:' + status,
      'DTSTART:20260412T100000Z',
      'ATTENDEE:mailto:guest@example.org',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n')
    return new Response(data)
  })
  vi.stubGlobal('fetch', download)
  try {
    const body = { action: 'subscribe', name: 'Private', url }
    await route(body)
    await route(body)
    expect(objects.size).toBe(1)
    expect(JSON.stringify(db.prepare('SELECT * FROM provider_credentials').all())).not.toContain(url)
    status = 'Changed'
    const fresh = await route()
    expect(fresh.events[0].title).toBe('Changed')
    expect(fresh.sources[0].available).toBe(true)
    expect(JSON.stringify(fresh)).not.toContain(url)
    expect((await route(null, { ...me, email: 'bob@example.org' })).sources).toEqual([])
    status = ''
    const stale = await route()
    expect(stale.sources[0]).toMatchObject({ available: false, fallback: true })
    expect(stale.events[0].title).toBe('Planned')
    expect(download).toHaveBeenCalledTimes(3)
    for (const [target, options] of download.mock.calls) {
      expect(target).toBe(url)
      expect(options.redirect).toBe('error')
      expect(options.method || 'GET').toBe('GET')
    }
    await route({ action: 'remove', id: stale.sources[0].id })
    expect(objects.size).toBe(0)
    expect((await route()).events).toEqual([])
  } finally {
    vi.unstubAllGlobals()
    db.close()
  }
})
