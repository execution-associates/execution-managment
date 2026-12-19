import assert from 'node:assert/strict'
import { startPilot, navigateTo } from './pilot-lib.mjs'
const { page, admin, stop, url } = await startPilot()
const button = (name) => page.getByRole('button', { name, exact: true })
const dialog = page.getByRole('dialog')
const api = async (path) => (await page.request.get(url + '/api/' + path)).json()
const errors = []
page.on('pageerror', (error) => errors.push(error.message))
const payloads = []
page.on('request', (req) => {
  if (req.url().endsWith('/api/import')) payloads.push(req.postDataJSON())
})
const csv = (name, text) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(text) })
async function transfer(final) {
  const files = dialog.locator('input[type=file]')
  const contacts =
    'Contact ID,Full Name,Email\nc1,' +
    (final ? 'Changed name' : 'First person') +
    ',one@example.org' +
    (final ? '\nc2,Second person,two@example.org' : '')
  const deals =
    'Deal ID,Contact ID,Deal Name,Pipeline,Stage\nd1,c1,Original,Old sales,Quote' +
    (final ? '\nd2,c2,Added,Old sales,Quote' : '')
  await files.nth(0).setInputFiles(csv('people.csv', contacts))
  await files.nth(1).setInputFiles(csv('deals.csv', deals))
  await button('Map fields').click()
  await dialog.getByRole('tab', { name: 'Deals' }).click()
  assert.equal(await dialog.getByLabel(/Create these pipelines/).count(), 0)
  await button('Review').click()
  await dialog.getByText('Place all new deals in Imported for sorting').waitFor()
  if (!final) await dialog.getByText('Manual re-entry').waitFor()
  await dialog.getByLabel(/reviewed the mapping/).check()
  await button('Start import').click()
  await button('Done').waitFor()
  if (final) await dialog.getByText('Verify before switching off the old CRM').waitFor()
  else await button('Prepare final import').waitFor()
  await button('Done').click()
}
try {
  await admin()
  await page.getByText('Move from another CRM', { exact: true }).click()
  await dialog.getByLabel('No, we use other tools').check()
  assert.equal(await dialog.getByText('Connect the API').count(), 0)
  await dialog.getByLabel('Yes, we use a CRM').check()
  await dialog.getByLabel(/keep using the old CRM/).check()
  await dialog.getByText(/Wait to create/).waitFor()
  await button('Continue').click()
  await button('Keep all').click()
  await dialog.getByLabel('Pipelines & stages', { exact: true }).selectOption('change')
  await dialog.getByLabel('Automations', { exact: true }).selectOption('drop')
  await dialog.getByLabel('Chatbot behavior', { exact: true }).selectOption('change')
  await dialog.getByLabel('Naming conventions notes').fill('Use member')
  await dialog.getByLabel('What did your tools force you to do?').fill('Manual re-entry')
  await dialog.getByLabel('How would you like it to work instead?').fill('Shared intake')
  await page.setViewportSize({ width: 390, height: 844 })
  assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 2), 'Mobile plan overflows')
  await page.setViewportSize({ width: 1440, height: 900 })
  const preview = await dialog.locator('pre').first().textContent()
  for (const fragment of [
    'Use member',
    'Manual re-entry',
    'Shared intake',
    'freeze changes',
    'Automations — Leave out',
  ])
    assert(preview.includes(fragment))
  await button('Upload files').click()
  await transfer(false)
  const checkpoint = await page.evaluate(() => localStorage.getItem('execution-import-checkpoint'))
  assert(JSON.parse(checkpoint).pendingFinal)
  for (const s of ['one@example.org', 'Manual re-entry', 'Shared intake']) assert(!checkpoint.includes(s))
  await page.reload()
  await navigateTo(page, 'Contacts')
  await button('Review cutover').click()
  await button('Prepare final import').click()
  await transfer(true)
  assert.equal(await page.evaluate(() => localStorage.getItem('execution-import-checkpoint')), null)
  const state = await api('workspace')
  assert.equal(state.contactCount, 2)
  assert.equal(await button('Review cutover').count(), 0)
  assert.equal(state.workspace.deals.length, 2)
  assert.equal(state.workspace.contacts.find((c) => c.email === 'one@example.org').name, 'First person')
  assert.deepEqual(
    state.workspace.stages.map((s) => s.name),
    ['Imported'],
  )
  assert.equal(new Set(payloads.map((r) => r.runId)).size, 4)
  assert(!JSON.stringify(payloads).includes('Manual re-entry'))
  assert.deepEqual(errors, [])
  console.log(
    'Passed cutover interview, mobile layout, plan review, reload, final import and duplicate checks.',
  )
} catch (error) {
  console.error(
    errors,
    await dialog
      .innerText({ timeout: 500 })
      .then((s) => s.slice(-500))
      .catch(() => ''),
  )
  throw error
} finally {
  await stop()
}
