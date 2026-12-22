import assert from 'node:assert/strict'
import { navigateTo, startPilot } from './pilot-lib.mjs'

const { page, admin, stop } = await startPilot()
const button = (name) => page.getByRole('button', { name, exact: true })
const actions = []
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
try {
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.welcome').waitFor()
  await navigateTo(page, 'Calendar')
  await button('Connect Zoom').click()
  await page.getByLabel('Redirect URL').waitFor()
  await page.keyboard.press('Escape')
  // Simulate only Zoom. Calendar event storage and form navigation use the real CRM.
  let meeting = null
  await page.route('**/api/zoom*', async (route) => {
    const request = route.request()
    if (request.method() === 'POST') {
      const { action, eventId } = request.postDataJSON()
      assert.ok(eventId)
      actions.push(action)
      if (action === 'create')
        meeting = { joinUrl: 'https://zoom.us/j/12345678901', review: false, stale: false }
      if (action === 'cancel') meeting = null
      return route.fulfill({ json: { ok: true } })
    }
    return route.fulfill({ json: { connected: true, configured: true, stored: true, meeting } })
  })
  await page.reload()
  await button('Manage Zoom').waitFor()
  await page.locator('.page-heading').getByRole('button', { name: 'New event' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Title').fill('Zoom smoke test')
  await dialog.getByLabel('Add Zoom meeting').check()
  await button('Save event').click()
  const link = dialog.getByRole('link', { name: 'Join Zoom' })
  await link.waitFor()
  assert.equal(await link.getAttribute('href'), meeting.joinUrl)
  assert.equal(await button('Remove').isDisabled(), true)
  await dialog.getByLabel('Title').fill('Zoom renamed')
  await button('Save event').click()
  await dialog.waitFor({ state: 'hidden' })
  await page.locator('.work-agenda-item').filter({ hasText: 'Zoom renamed' }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await button('Cancel Zoom meeting').click()
  await button('Confirm cancellation').click()
  await dialog.getByLabel('Add Zoom meeting').waitFor()
  assert.equal(await link.count(), 0)
  assert.deepEqual(actions, ['create', 'update', 'cancel'])
  assert.deepEqual(errors, [])
  console.log('Calendar Zoom setup, creation, sync and cancellation passed with simulated Zoom.')
} finally {
  await stop()
}
