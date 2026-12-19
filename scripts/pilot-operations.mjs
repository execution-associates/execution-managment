import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { startPilot } from './pilot-lib.mjs'
import { openDatabase } from '../vm/storage.mjs'
const { admin, page, stop, url, dataDir } = await startPilot()
const dialog = page.getByRole('dialog')
const click = (name) => page.getByRole('button', { name, exact: true }).click()
const state = async () => await (await page.request.get(url + '/api/workspace')).json()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
try {
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.welcome').waitFor()
  const { memberId, workspace, revision } = await state()
  workspace.pipelines = [{ id: 'sales', name: 'Sales' }]
  workspace.stages = [
    { id: 'review', name: 'Review', pipelineId: 'sales', outcome: 'open', color: '#888888' },
  ]
  workspace.deals = [
    {
      id: 'late',
      stageId: 'review',
      title: 'Large renewal',
      notes: 'Private note',
      value: 1500,
      contactId: '',
      ownerId: memberId,
      updatedAt: '2020-01-01T00:00:00Z',
    },
  ]

  const put = await page.request.put(url + '/api/workspace', { data: { workspace, revision } })
  assert.equal(put.status(), 200)
  await page.reload()
  await page.locator('button.create').click()
  const countButton = (name) => page.getByRole('button', { name, exact: true }).count()
  const market = async (name) => {
    await click('Module marketplace')
    await dialog.getByText(name, { exact: true }).click()
  }
  const create = () => page.locator('button.create').click()
  assert.equal(await countButton('Operations center'), 0)
  await market('Operations center')
  await click('Enable operations center')
  await dialog.getByText('Paid checkouts', { exact: true }).waitFor()
  assert.equal(await countButton('Chart flagged deals'), 0)
  await page.reload()
  await create()
  assert.equal(await countButton('Reporting studio'), 0)
  await click('Operations center')
  await dialog.getByText('Paid checkouts', { exact: true }).waitFor()
  await click('Close')
  await create()
  await market('Reporting studio')
  await click('Enable reporting studio')
  await click('Operations center')
  await dialog.getByText('Paid checkouts', { exact: true }).waitFor()
  assert.match(await dialog.locator('.ops-stage').innerText(), /1 quiet/)
  await click('Chart flagged deals')
  assert.equal(await dialog.getByLabel('Calculation', { exact: true }).inputValue(), 'agedValue + quietValue')
  await click('Add chart')
  await dialog.getByRole('heading', { name: 'Flagged value by stage' }).waitFor()
  await click('Excel & connections')
  const download = page.waitForEvent('download')
  await click('Dashboard .xlsx')
  const bytes = await readFile(await (await download).path())
  assert(bytes.includes('agedValue') && bytes.includes('quietValue') && bytes.includes('1500'))
  assert(!bytes.includes('Large renewal') && !bytes.includes('Private note'))
  await click('Back to dashboard')
  await click('Close')
  await create()
  await market('Operations center')
  await click('Disable operations center')
  await click('Close')
  await page.reload()
  await create()
  assert.equal(await countButton('Operations center'), 0)
  await click('Reporting studio')
  await dialog.getByRole('heading', { name: 'Flagged value by stage' }).waitFor()
  assert.equal(await countButton('Operations center'), 0)
  await click('Close')
  await create()
  await market('Operations center')
  await click('Enable operations center')
  await click('Start measuring stages')
  await dialog.getByText(/Recording since/).waitFor()
  const fixture = await state()
  fixture.workspace.deals.push({
    ...workspace.deals[0],
    id: 'tracked',
    title: 'Measured renewal',
    updatedAt: new Date().toISOString(),
  })
  assert.equal((await page.request.put(url + '/api/workspace', { data: fixture })).status(), 200)
  // Age one measured visit only in the pilot's temporary database.
  const db = openDatabase(dataDir)
  try {
    const update = await db
      .prepare("UPDATE crm_stage_visits SET entered_at=? WHERE deal_id='tracked'")
      .bind(Date.now() - 8 * 86400000)
      .run()
    assert.equal(update.meta.changes, 1)
  } finally {
    db.close()
  }
  await page.setViewportSize({ width: 390, height: 820 })
  await dialog.getByLabel('Ask about your business').fill('Which deals are stuck for 7 days?')
  await click('Analyze')
  await dialog.getByText(/at least 7 days/).waitFor()
  await dialog.locator('.ops-stage').click()
  await dialog.getByText('Large renewal', { exact: true }).waitFor()
  await dialog.getByText('Measured renewal', { exact: true }).waitFor()
  await dialog.getByText('Stage history', { exact: true }).click()
  await dialog
    .locator('.ops-visits')
    .getByText(/8\.0 days/)
    .waitFor()
  assert.match(await dialog.locator('.ops-stage').innerText(), /1 measured.*1 quiet/)
  await dialog.getByLabel('Select Large renewal').check()
  await click('Plan review tasks (1)')
  assert.equal((await state()).workspace.tasks.length, 0)
  await click('Create review tasks')
  await dialog.getByText(/1 task created/).waitFor()
  const saved = (await state()).workspace
  assert.equal(saved.projects[0].dealId, 'late')
  assert.equal(saved.tasks[0].assigneeId, memberId)
  await dialog.getByLabel('Select Large renewal').check()
  await click('Plan review tasks (1)')
  await click('Create review tasks')
  await dialog.getByText(/1 already open/).waitFor()
  assert.equal((await state()).workspace.tasks.length, 1)
  const preview = async () => {
    await click('Preview team reminder')
    assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await click('Save paused workflow')
    await dialog.getByText('Review workflow', { exact: true }).waitFor()
    const { rules } = (await state()).workspace
    assert.equal(rules.length, 1)
    const rule = rules[0]
    assert.equal(rule.enabled, false)
    assert.equal(rule.provider, 'slack')
    assert.equal(rule.stageId, 'review')
    assert.equal(rule.delayMinutes, 10080)
    assert.equal(rule.trigger, 'deal.stage_changed')
  }
  await preview()
  await click('Undo draft')
  await dialog.getByText('Preview team reminder', { exact: true }).waitFor()
  assert.equal((await state()).workspace.rules.length, 0)
  await preview()
  await click('Review workflow')
  await page.getByRole('dialog', { name: 'Edit workflow' }).waitFor()
  assert.deepEqual(errors, [])
  console.log('Operations pilot passed on desktop and mobile, including review and undo')
} finally {
  await stop()
}
