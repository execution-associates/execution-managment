import assert from 'node:assert/strict'
import { startPilot } from './pilot-lib.mjs'
import { runChat } from '../public/crm-chat.mjs'
import { readFileSync } from 'node:fs'
const { page, url, admin, stop } = await startPilot({ MCP_TOKEN: '' })
const click = (name) => page.getByRole('button', { name, exact: true }).click()
const chat = page.getByLabel('Message AI studio')
try {
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await click('Connect AI')
  await click('OpenRouter')
  await page.getByLabel('Model ID').fill('example/model')
  await page.getByLabel('API key', { exact: true }).fill('dummy-test-key')
  await click('Save connection')
  await chat.waitFor()
  await click('Close')
  await page.locator('.studio-open').click()
  await chat.waitFor()
  await click('Close')
  await page.setViewportSize({ width: 375, height: 812 })
  await click('Claude Code')
  const source = await page.request.get(url + '/crm-chat.mjs')
  assert.ok((await source.body()).equals(readFileSync('public/crm-chat.mjs')))
  await click('Get pairing code')
  await page.getByText('Reveal for manual copy').click()
  const key = await page.locator('.cli-setup details code').innerText()
  const run = runChat('claude', url, key, {
    respond: async (client, turn) => {
      assert.equal(client, 'claude')
      assert.match(turn.question, /rental/)
      assert.ok(turn.format.includes('Settings'))
      return JSON.stringify({
        reply: 'Rental proposal ready',
        pipeline: { name: 'Rentals', stages: ['Request', 'Booked'] },
      })
    },
    request: async (endpoint, init) => {
      if (JSON.parse(init.body).action === 'next')
        await page.waitForFunction(() => document.body.textContent.includes('Waiting for reply'))
      return fetch(endpoint, init)
    },
    once: true,
  })
  await chat.waitFor()
  await chat.fill('Create a rental pipeline')
  await click('Send')
  await run
  await page.getByText('Rental proposal ready', { exact: true }).waitFor()
  await click('Apply changes')
  await page.getByText('Pipeline added.', { exact: true }).waitFor()
  assert.ok(
    (await (await page.request.get(url + '/api/workspace')).json()).workspace.pipelines.some(
      (p) => p.name === 'Rentals',
    ),
  )
  await click('Disconnect CLI')
  await page.getByRole('button', { name: 'Get pairing code' }).waitFor()
  await click('Close')
  await page.setViewportSize({ width: 1440, height: 900 })
  for (const [kind, heading] of [
    ['document', 'Document'],
    ['spreadsheet', 'Spreadsheet'],
  ]) {
    await click('Create')
    await page
      .getByRole('dialog')
      .getByRole('button', { name: new RegExp('New ' + kind) })
      .click()
    await page.getByRole('dialog').getByRole('heading', { name: heading, exact: true }).waitFor()
    await click('Close')
  }
  console.log('Passed saved-key chat, CLI pairing, in-app proposal and disconnect, Create shortcuts.')
} finally {
  await stop()
}
