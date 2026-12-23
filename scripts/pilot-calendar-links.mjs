import { startPilot, navigateTo } from './pilot-lib.mjs'
import assert from 'node:assert/strict'
const { browser, page, admin, stop, url } = await startPilot({ ADMIN_EMAIL: 'pilot@example.org' })
try {
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const button = (name) => page.getByRole('button', { name, exact: true })
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.welcome').waitFor()
  const snapshot = await (await page.request.get(url + '/api/workspace')).json()
  const id = crypto.randomUUID()
  snapshot.workspace.members.push({
    ...snapshot.workspace.members[0],
    name: 'Second',
    email: 'second@example.org',
    id,
    role: 'admin',
    active: true,
  })
  const now = new Date()
  const start = now.toISOString(),
    end = new Date(+now + 3600000).toISOString()
  snapshot.workspace.events.push(
    ...['administrator'].map((memberId, i) => ({
      id: crypto.randomUUID(),
      title: i ? 'Other private' : 'Native one',
      notes: 'Small demo',
      shared: false,
      memberId,
      start,
      end,
    })),
  )
  assert((await page.request.put(url + '/api/workspace', { data: snapshot })).ok())
  const invite = await (await page.request.post(url + '/api/invites', { data: { memberId: id, manual: true } })).json()
  const other = await browser.newPage()
  assert(
    (
      await other.request.post(url + '/api/login', {
        data: { token: invite.token, passphrase: crypto.randomUUID() },
      })
    ).ok(),
  )
  await page.reload()
  await navigateTo(page, 'Calendar')
  await button('Calendar sync').click()
  const otherState = await (await other.request.get(url + '/api/workspace')).json()
  otherState.workspace.events.push({
    id: crypto.randomUUID(),
    title: 'Other private',
    notes: '',
    memberId: id,
    shared: false,
    start,
    end,
  })
  assert((await other.request.put(url + '/api/workspace', { data: otherState })).ok())
  const endpoint = url + '/api/calendar-links'
  const query =
    endpoint +
    '?from=' +
    new Date(+now - 21 * 86400000).toISOString() +
    '&to=' +
    new Date(+now + 21 * 86400000).toISOString()
  assert.equal(
    (
      await page.request.post(endpoint, {
        data: { name: 'Example', action: 'subscribe', url: 'https://example.org/feed.ics' },
      })
    ).status(),
    400,
  )
  const date = await page.evaluate(() => {
    const d = new Date()
    return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('')
  })
  const text = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:first',
    'SUMMARY:Linked appointment',
    'DTSTART;VALUE=DATE:' + date,
    'RRULE:FREQ=DAILY;COUNT=3',
    'DESCRIPTION:Private file',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n')
  await button('Import .ics file').click()
  await page.getByLabel('Calendar name').fill('Pilot')
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'events.ics', mimeType: 'text/calendar', buffer: Buffer.from(text) })
  await button('Import calendar').click()
  await page.getByText('Calendar imported. No invitations sent.').waitFor()
  await page.locator('dialog[open].modal').getByText('Pilot', { exact: true }).waitFor()
  assert((await page.request.post(endpoint, { data: { action: 'import', name: 'Reimport', text } })).ok())
  const data = await (await page.request.get(query)).json()
  assert.equal(data.sources.length, 1)
  assert.equal(data.events.length, 3)
  assert.equal((await (await other.request.get(query)).json()).events.length, 0)
  assert.equal(
    (await other.request.post(endpoint, { data: { action: 'remove', id: data.sources[0].id } })).status(),
    404,
  )
  await button('Create private link').click()
  const link = await page.getByLabel('Private CRM feed').inputValue()
  const feed = await fetch(link)
  assert.equal(feed.status, 200)
  const exported = await feed.text()
  assert.match(exported, /Native one/)
  assert.doesNotMatch(exported, /Other private|Linked appointment/)
  assert.equal((await fetch(link.replace(/[\w-]{43}\.ics$/, 'x'.repeat(43) + '.ics'))).status, 404)
  await page.setViewportSize({ width: 390, height: 844 })
  assert(await page.locator('dialog[open].modal').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await button('Revoke link').click()
  await button('Confirm revocation').click()
  await page.getByText('Link revoked.').waitFor()
  assert.equal((await fetch(link)).status, 404)
  await page.locator('dialog[open].modal').getByRole('button', { name: 'Close' }).click()
  await page.locator('.work-agenda-item').filter({ hasText: 'Linked appointment' }).click()
  await page.locator('dialog[open].modal').getByText('Private file').waitFor()
  assert.equal(await button('Save event').count(), 0)
  await page.keyboard.press('Escape')
  await navigateTo(page, 'Overview')
  await page.locator('.agenda-line').filter({ hasText: 'Linked appointment' }).click()
  await page.locator('dialog[open].modal').getByText('Private file').waitFor()
  await page.keyboard.press('Escape')
  await button('Calendar sync').click()
  await button('Remove').click()
  await button('Confirm removal').click()
  await page.getByText('Calendar removed from this CRM account.').waitFor()
  assert.equal((await (await page.request.get(query)).json()).events.length, 0)
  assert.deepEqual(errors, [])
  console.log(
    'Calendar import, dedup, recurrence, account isolation, limited export, revocation, phone details, Overview and removal passed.',
  )
} finally {
  await stop()
}
