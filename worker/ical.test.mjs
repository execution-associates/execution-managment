import { occurrences } from './ical'
import { feedAddress } from './calendar-links'
import assert from 'node:assert/strict'
const text =
  'BEGIN:VCALENDAR\r\nVERSION:2.0\r\n' +
  [
    [
      'UID:r1',
      'SUMMARY:Weekly',
      'DTSTART;TZID=America/New_York:20260301T100000',
      'DTEND;TZID=America/New_York:20260301T110000',
      'RRULE:FREQ=WEEKLY;COUNT=4',
    ],
    [
      'UID:r1',
      'RECURRENCE-ID;TZID=America/New_York:20260315T100000',
      'SUMMARY:Moved',
      'DTSTART;TZID=America/New_York:20260316T100000',
      'DTEND;TZID=America/New_York:20260316T110000',
    ],
    [
      'UID:r1',
      'RECURRENCE-ID;TZID=America/New_York:20260322T100000',
      'DTSTART;TZID=America/New_York:20260322T100000',
      'STATUS:CANCELLED',
    ],
    [
      'UID:all',
      'DTSTART;VALUE=DATE:20260301',
      'DTEND;VALUE=DATE:20260303',
      'SUMMARY:All day',
      'TRANSP:TRANSPARENT',
    ],
    [
      'UID:team',
      'SUMMARY:Pacific',
      'DTSTART;TZID=Pacific Standard Time:20260301T100000',
      'DTEND;TZID=Pacific Standard Time:20260301T110000',
    ],
  ]
    .map((x) => ['BEGIN:VEVENT', ...x, 'END:VEVENT', ''].join('\r\n'))
    .join('') +
  'END:VCALENDAR\r\n'
import { it } from 'vitest'
it('handles rescheduling, cancellations, DST and date-only events', () => {
  const out = occurrences(text, 'Test', Date.parse('2026-02-28'), Date.parse('2026-04-01'))
  assert.deepEqual(
    out.map((e) => e.start),
    [
      '2026-03-01T15:00:00.000Z',
      '2026-03-08T14:00:00.000Z',
      '2026-03-16T14:00:00.000Z',
      '2026-03-01',
      '2026-03-01T18:00:00.000Z',
    ],
  )
  assert.equal(out[2].title, 'Moved')
  assert.equal(out[3].busy, false)
  assert.equal(out[3].allDay, true)
})
it('limits linked ics to HTTPS calendar origins approved by the operator', () => {
  const allowed = 'https://calendar.example.org'
  const link = allowed + '/calendar-feed/a.ics'
  assert.equal(feedAddress(link, allowed).kind, 'iCal')
  assert.equal(
    feedAddress('https://calendar.google.com/calendar/ical/test%40example.org/private-a1b2/basic.ics').kind,
    'Google',
  )
  assert.throws(() => feedAddress(link))
  for (const url of [
    link + '?x=1',
    link + '#x',
    link.replace('https', 'http'),
    link.replace('org/', 'org.example.org/'),
    link.replace('calendar.', 'user@calendar.'),
    'https://127.0.0.1/a.ics',
  ])
    assert.throws(() => feedAddress(url, allowed))
})
