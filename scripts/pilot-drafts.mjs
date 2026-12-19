import assert from 'node:assert/strict'
import { startPilot } from './pilot-lib.mjs'
import { runChat } from '../public/crm-chat.mjs'
const { page, admin, stop, url } = await startPilot()
const click = (name) => page.getByRole('button', { name, exact: true }).click()
async function simulate(client, question, reply, action) {
  const { key } = await (
    await page.request.post(url + '/api/assistant/client', { data: { action: 'begin', client } })
  ).json()
  const run = runChat(client, url, key, {
    request: async (target, init) => {
      if (JSON.parse(init.body).action === 'next') {
        const pending = page.waitForResponse(
          (res) => res.url().endsWith('/api/assistant/live') && res.request().postDataJSON().action === 'ask',
        )
        await action()
        await pending
      }
      return fetch(target, init)
    },
    respond: async (actual, turn) => {
      assert.equal(actual, client)
      assert.equal(turn.question, question)
      assert(!turn.history)
      assert.match(
        turn.format,
        reply.order ? /daily prioritization/ : reply.topic ? /one JSON query/ : /chart object/,
      )
      return JSON.stringify(reply)
    },
    once: true,
  })
  await run
}
try {
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.welcome').waitFor()
  const plan = 'Two 15 minute blocks for overdue tasks'
  await simulate('codex', plan, { order: ['overdue'], days: 7, limit: 2, minutes: 15 }, async () => {
    await click('Daily brief')
    await page.locator('.daily summary').click()
    await page.getByLabel(/How should we prioritize/).fill(plan)
    await click('Draft priorities')
  })
  await page.getByText(/Draft applied to this preview/).waitFor()
  await page.getByText(/Overdue tasks · 2 × 15 min/).waitFor()
  await click('Close')
  const chart = 'Count my contacts'
  await simulate(
    'claude',
    chart,
    {
      title: 'People',
      source: 'contacts',
      group: 'total',
      formula: 'contacts',
      format: 'number',
      kind: 'bars',
    },
    async () => {
      await page.locator('button.create').click()
      await click('Module marketplace')
      await page.getByText('Reporting studio', { exact: true }).click()
      await click('Enable reporting studio')
      await click('Describe a report')
      await page.getByLabel('Draft with').selectOption('claude')
      await page.getByLabel('What do you want to measure?').fill(chart)
      await click('Draft chart')
    },
  )
  await page.getByLabel('Chart title').waitFor()
  assert.equal(await page.getByLabel('Chart title').inputValue(), 'People')
  await click('Add chart')
  await page.getByRole('heading', { name: 'People', exact: true }).waitFor()
  await click('Close')
  await page.locator('button.create').click()
  await click('Module marketplace')
  await page.getByText('Operations center', { exact: true }).click()
  const inquiry = 'Compare paid checkouts over 60 days'
  await simulate('codex', inquiry, { topic: 'payments', days: 60, quiet: 14, rank: 'count' }, async () => {
    await click('Enable operations center')
    await page.getByLabel('Question interpreter').selectOption('codex')
    await page.getByLabel('Ask about your business').fill(inquiry)
    await click('Analyze')
  })
  await page
    .locator('.ops-options select')
    .nth(1)
    .locator('option:checked')
    .filter({ hasText: '60 days' })
    .waitFor({ state: 'attached' })
  assert.equal(await page.locator('.ops-options select').first().inputValue(), 'payments')
  console.log(
    'Passed paired CLI drafts with synthetic Codex and Claude responses on the real runner protocol.',
  )
} finally {
  await stop()
}
