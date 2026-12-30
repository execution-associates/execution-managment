import assert from 'node:assert/strict'
import { startPilot } from './pilot-lib.mjs'
import { runChat } from '../public/crm-chat.mjs'
import { readFileSync } from 'node:fs'
const { page, url, admin, stop } = await startPilot({ MCP_TOKEN: '' })
const click = (name) => page.getByRole('button', { name, exact: true }).click()
const chat = page.getByLabel('Message AI studio')
try {
  const catalogRequests = []
  await page.route('**/api/assistant/connection/models', async (route) => {
    catalogRequests.push(route.request().postDataJSON())
    await route.fulfill({
      json: {
        models: [
          { id: 'example/model', name: 'Example model' },
          { id: 'example/alternate', name: 'Alternate model' },
        ],
      },
    })
  })
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await click('Connect AI')
  await click('OpenRouter')
  assert.equal(await page.getByLabel('Use this connection for').inputValue(), 'personal')
  await page.getByLabel('API key', { exact: true }).fill('dummy-test-key')
  await click('Load models')
  const model = page.getByLabel('Model', { exact: true })
  await model.selectOption('example/model')
  await click('Save connection')
  await chat.waitFor()
  await click('Manage connection')
  await model.waitFor()
  assert.equal(await model.inputValue(), 'example/model')
  assert.deepEqual(catalogRequests, [
    { provider: 'openrouter', scope: 'personal', key: 'dummy-test-key' },
    { provider: 'openrouter', scope: 'personal' },
  ])
  await model.selectOption('example/alternate')
  await click('Save changes')
  await chat.waitFor()
  await page.getByText(/Just me.*example\/alternate/).waitFor()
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
  // A shared connection may be configured without changing grants. Only an
  // explicit admin selection changes access for previously excluded people.
  const current = await (await page.request.get(url + '/api/workspace')).json()
  const member = {
    id: 'pilot-reader',
    name: 'Pilot Reader',
    role: 'member',
    email: 'reader@example.org',
    access: ['Overview'],
    active: true,
    quotaGB: 1,
  }
  current.workspace.members.push(member)
  const updated = await page.request.put(url + '/api/workspace', { data: current })
  assert.equal(updated.status(), 200)
  await page.reload()
  await click('Open AI studio')
  await page.locator('.studio-tools select').selectOption('cheaperinference')
  await page.getByLabel('Use this connection for').selectOption('team')
  const share = page.getByRole('checkbox', { name: /enable API chat for all 2 active people/ })
  assert.equal(await share.isChecked(), false)
  await share.check()
  await page.getByLabel('API key', { exact: true }).fill('dummy-team-key')
  await click('Load models')
  await model.selectOption('example/model')
  await click('Save connection')
  await chat.waitFor()
  await page.getByText('Whole team connection saved.', { exact: true }).waitFor()
  const saved = await (await page.request.get(url + '/api/workspace')).json()
  assert.deepEqual(saved.workspace.members.find((m) => m.id === member.id).agentAccess, ['api'])
  console.log('Passed saved-key chat, CLI pairing, in-app proposal and disconnect, Create shortcuts.')
} finally {
  await stop()
}
