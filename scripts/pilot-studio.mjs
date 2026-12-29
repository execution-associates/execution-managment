import assert from 'node:assert/strict'
import { navigateTo, startPilot } from './pilot-lib.mjs'

const { url, env, page, browser, admin, stop } = await startPilot({ MCP_SCOPES: 'studio:chat' })
const button = (name) => page.getByRole('button', { name, exact: true })
const message = page.getByLabel('Message AI studio')
async function tool(name, args) {
  const response = await fetch(url + '/mcp', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env.MCP_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  const { result } = await response.json()
  return JSON.parse(result.content[0].text)
}
async function guided(request, proposal) {
  await message.fill(request)
  await button('Prepare').click()
  await page.getByLabel('Paste the JSON answer').fill(JSON.stringify(proposal))
  await button('Review answer').click()
}
try {
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.welcome').waitFor()
  await button('Website builder').click()
  await button('Close website builder').click()
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          window.pairedInstruction = text
        },
      },
    }),
  )
  await page.setViewportSize({ width: 375, height: 812 })
  await button('Open AI studio').click()
  await page.getByText('Current page · Overview', { exact: true }).waitFor()
  await button('Make the buttons blue').click()
  await button('Prepare').click()
  const accent = () => page.evaluate(() => document.documentElement.dataset.accent)
  assert.notEqual(await accent(), 'blue')
  await button('Preview on page').click()
  await page.waitForFunction(() => document.documentElement.dataset.accent === 'blue')
  assert.equal(
    await page.evaluate(() => Object.keys(localStorage).some((key) => key.endsWith('.accent'))),
    false,
  )
  await button('Discard').click()
  assert.notEqual(await accent(), 'blue')
  await message.fill('Change the buttons from red to black')
  await button('Prepare').click()
  await button('Apply changes').click()
  await page.waitForFunction(() => document.documentElement.dataset.accent === 'black')
  assert.ok(await page.locator('.studio').evaluate((el) => el.scrollWidth <= el.clientWidth + 2))
  await page.setViewportSize({ width: 1360, height: 860 })
  const firstTotal = () => page.locator('.metric').first().textContent()
  const priorTotal = await firstTotal()
  await guided('Put Contacts first and Sales pipeline above Inbox', {
    reply: 'Review the new dashboard order',
    layout: { metrics: ['contacts', 'pipeline'], panels: ['sales', 'inbox', 'agenda', 'todo'] },
  })
  assert.equal(await firstTotal(), priorTotal)
  await button('Preview on page').click()
  assert.match(await firstTotal(), /^Contacts/)
  assert.equal(await page.locator('.overview-grid h2').first().textContent(), 'Sales pipeline')
  await button('Apply changes').click()
  await page.getByText('Preferences saved in this browser.', { exact: true }).waitFor()
  assert.match(await firstTotal(), /^Contacts/)
  await button('Undo preferences').click()
  assert.equal(await firstTotal(), priorTotal)
  await guided('Notify Slack of new deals', {
    reply: 'Review the draft',
    rules: [
      {
        name: 'Slack alert',
        trigger: 'deal.created',
        channel: 'chat',
        provider: 'slack',
        body: 'New deal',
        enabled: true,
        delayMinutes: 0,
      },
    ],
  })
  await button('Save paused drafts').click()
  await button('Open Workflows').waitFor()
  const workspace = async () => (await (await page.request.get(url + '/api/workspace')).json()).workspace
  assert.equal((await workspace()).rules[0].enabled, false)
  const mode = page.locator('.studio-tools select').first()
  await mode.selectOption('paired')
  await message.fill('Build a rental pipeline')
  await button('Send').click()
  await button('Copy pairing instruction').click()
  const code = (await page.evaluate(() => window.pairedInstruction)).match(/code ([\da-f-]{36})/)[1]
  const { question, turnId, format } = await tool('studio_read', { code })
  assert.equal(question, 'Build a rental pipeline')
  assert.match(format, /current CRM page is Overview/)
  assert.match(format, /"layout"/)
  const answer = JSON.stringify({
    reply: 'Proposed rental stages',
    pipeline: { name: 'Rentals', stages: ['New', 'Tour', 'Leased'] },
  })
  assert.equal((await tool('studio_reply', { code, turnId, answer })).status, 'submitted_for_review')
  await button('Apply changes').waitFor()
  assert.ok(!(await workspace()).pipelines.some((p) => p.name === 'Rentals'))
  await button('Apply changes').click()
  await page.getByText('Pipeline added.', { exact: true }).waitFor()
  assert.ok((await workspace()).pipelines.some((p) => p.name === 'Rentals'))
  await mode.selectOption('guided')
  const website = {
    headline: 'Your next apartment',
    introduction: 'Rentals for locals',
    action: 'Request a tour',
    about: 'A local team',
    services: [{ name: 'Tours', description: 'Request a visit' }],
  }
  await guided('Draft my rental website', { reply: 'Review the copy', website })
  await button('Preview website').click()
  await page
    .frameLocator('iframe[title="Website draft preview"]')
    .getByText(website.headline, { exact: true })
    .waitFor()
  assert.equal((await page.request.get(url + '/site')).status(), 404)
  await button('Domains').click()
  const domain = page.getByLabel('Website domain')
  await domain.fill('test.example.org/path')
  assert.equal(await button('Copy setup for my agent').count(), 0)
  await domain.fill('test.example.org')
  await button('Copy setup for my agent').click()
  assert.match(
    await page.evaluate(() => window.pairedInstruction),
    /PUBLIC_URL=https:\/\/crm.test.example.org/,
  )
  await button('Content').click()
  await page.getByLabel('Company name').fill('Test Rentals')
  await button('Lead routing').click()
  await page.getByRole('combobox', { name: /Sales pipeline stage/ }).selectOption({ label: 'Tour' })
  await button('Bookings').click()
  await page.getByLabel('Accept appointment requests').check()
  await button('Publish website').click()
  await page.getByRole('link', { name: 'View site' }).waitFor()
  await button('Close website builder').click()
  const visitor = await browser.newPage()
  visitor.setDefaultTimeout(5500)
  await visitor.goto(url + '/site')
  await visitor.locator('[name="name"]').fill('Test Visitor')
  await visitor.locator('[name="email"]').fill('visitor@example.org')
  await visitor.locator('[name="date"]').fill(new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10))
  await visitor.locator('[name="time"]').fill('13:00')
  await visitor.locator('button[type="submit"]').click()
  await visitor.getByText('Thanks for reaching out.', { exact: false }).waitFor()
  await visitor.close()
  await page.reload()
  await button('Website builder').click()
  await button('Bookings').click()
  await button('Confirm').click()
  await page.locator('[data-status="confirmed"]').waitFor()
  const saved = await workspace()
  assert.equal(saved.contacts[0].emailConsent, false)
  assert.equal(saved.deals[0].stageId, saved.stages.find((s) => s.name === 'Tour').id)
  assert.equal(saved.events[0].shared, false)
  await button('Close website builder').click()
  await navigateTo(page, 'Workflows')
  await button('Describe a workflow').click()
  await page.getByText('Current page · Workflows', { exact: true }).waitFor()
  await page.getByText('What should happen automatically?').waitFor()
  console.log(
    'Passed mobile approval, AI workflow drafts, paired agent review, site publication, public inquiry, deal routing and calendar confirmation.',
  )
} finally {
  await stop()
}
