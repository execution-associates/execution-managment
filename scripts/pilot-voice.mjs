import { startPilot } from './pilot-lib.mjs'
import assert from 'node:assert/strict'
const { page, admin, url, stop } = await startPilot()
const click = (name) => page.getByRole('button', { name, exact: true }).click()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
try {
  await page.route('**/api/assistant/connection/models', (route) =>
    route.fulfill({ json: { models: [{ id: 'example/model', name: 'Example model' }] } }),
  )
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await click('Connect AI')
  await click('OpenRouter')
  await page.getByLabel('Use this connection for').selectOption('team')
  await page.getByLabel('Model ID').fill('example/model')
  await page.getByLabel('API key', { exact: true }).fill('dummy-test-key')
  await click('Save connection')
  await page.getByLabel('Message AI studio').waitFor()
  await click('Close')
  await click('Search workspace')
  await page.getByRole('searchbox').fill('voice')
  await page.getByRole('button', { name: /^Voice setup/ }).click()
  await click('Set up voice in chat')
  assert.ok(await page.getByLabel(/Voice controls in chat/).isChecked())
  const saved = page.waitForResponse(
    (r) => r.url().endsWith('/api/support') && r.request().method() === 'POST',
  )
  await click('Save support settings')
  assert.ok((await saved).ok())
  assert.ok((await (await page.request.get(url + '/support')).text()).includes('Tap to speak'))
  await click('Voice setup')
  for (const [name, width] of [
    ['Vonage', 375],
    ['Twilio', 1350],
  ]) {
    await page.setViewportSize({ width, height: 820 })
    await page.getByRole('button', { name: new RegExp('^' + name + ' ') }).click()
    await page.getByText('2. Connect ' + name, { exact: true }).waitFor()
    assert.ok(await page.locator('.voice-setup').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await click('Guide me with AI')
    const message = await page.getByLabel('Message AI studio').inputValue()
    assert.ok(message.includes('/api/voice/' + name.toLowerCase() + '/answer'))
    await page.locator('dialog').last().getByRole('button', { name: 'Close', exact: true }).click()
  }
  await page.getByLabel('Account SID').fill('AC' + 'a'.repeat(32))
  await page.getByLabel('Auth Token').fill('s'.repeat(32))
  await page.getByLabel('Incoming number').fill('+12025550101')
  await page.getByLabel('Transfer to a person').fill('+12025550102')
  await click('Save paused')
  await page.getByText(/Saved and paused/).waitFor()
  assert.equal(await page.getByLabel('Auth Token').inputValue(), '')
  await click('Disconnect')
  await click('Confirm disconnect')
  await page.getByText(/Credentials removed/).waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'Passed browser voice activation, responsive carrier setup, AI guidance and paused phone credential lifecycle.',
  )
} finally {
  await stop()
}
