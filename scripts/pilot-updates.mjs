import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { startPilot } from './pilot-lib.mjs'
const { admin, page, stop } = await startPilot()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
let checks = 0
try {
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.welcome').waitFor()
  await page.route('**/api/updates', async (route) => {
    if (route.request().method() === 'GET') return route.continue()
    checks++
    assert.deepEqual(route.request().postDataJSON(), { action: 'check' })
    if (checks > 1)
      return route.fulfill({ status: 502, json: { error: 'Could not verify the latest stable release.' } })
    const local = await (await page.request.get(route.request().url())).json()
    return route.fulfill({ json: { ...local, latest: 'v9.0.0' } })
  })
  await page.keyboard.press('Control+k')
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('searchbox').fill('GitHub')
  await dialog.getByRole('button', { name: /Software updates/ }).click()
  const panel = page.locator('.update-check')
  const click = (name) => panel.getByRole('button', { name, exact: true }).click()
  await panel.getByText(/VM · v/).waitFor()
  await panel.getByText(/Keep your CRM code on GitHub/).click()
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text) => (window.promptCopy = text) },
    })
  })
  await click('Copy GitHub setup prompt')
  const prompt = await page.evaluate(() => window.promptCopy)
  assert.match(prompt, /private GitHub repository/)
  assert.match(prompt, /Do not deploy/)
  assert.equal(
    await panel.getByText('Create GitHub account', { exact: false }).getAttribute('href'),
    'https://github.com/signup',
  )
  assert.equal(checks, 0)
  const download = page.waitForEvent('download')
  await click('Download counts')
  const bytes = await readFile(await (await download).path())
  const local = JSON.parse(bytes)
  assert.deepEqual(Object.keys(local).sort(), ['captured', 'counts', 'format', 'version'])
  const input = panel.locator('input[type=file]')
  const compare = (buffer) =>
    input.setInputFiles({ name: 'summary.json', mimeType: 'application/json', buffer })
  await compare(bytes)
  await panel.getByText('All ten counts match.').waitFor()
  local.counts.contacts = 52000
  await compare(Buffer.from(JSON.stringify(local)))
  await panel.getByText('Review changes in contacts.').waitFor()
  assert.equal(await panel.locator('tr.changed').count(), 1)
  await page.setViewportSize({ width: 390, height: 844 })
  assert(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await compare(Buffer.from('{"customers":"bad"}'))
  await panel.getByText(/Choose a valid count summary/).waitFor()
  assert.equal(checks, 0)
  await click('Check for updates')
  await panel.getByText('Update available · v9.0.0').waitFor()
  await click('Check for updates')
  await panel.getByText(/Could not verify the latest/).waitFor()
  assert.equal(await panel.getByText(/Update available/).count(), 0)
  assert.equal(checks, 2)
  assert.deepEqual(errors, [])
  console.log(
    'Update checks passed for search, opt-in, download, count comparison, mobile width and GitHub error recovery.',
  )
} finally {
  await stop()
}
