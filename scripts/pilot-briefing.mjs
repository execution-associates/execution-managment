import assert from 'node:assert/strict'
import { startPilot } from './pilot-lib.mjs'
const { admin, page, stop, url } = await startPilot()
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
  workspace.projects = [
    { id: 'launch', name: 'Launch', description: '', due: '', ownerId: memberId, dealId: '' },
  ]
  workspace.tasks = [
    {
      id: 'a',
      title: 'Prepare quote',
      projectId: 'launch',
      assigneeId: memberId,
      done: false,
      milestone: false,
      due: '2020-01-01',
    },
  ]
  const put = await page.request.put(url + '/api/workspace', { data: { workspace, revision } })
  assert.equal(put.status(), 200)
  await page.reload()
  await click('Daily brief')
  await dialog.getByText('Large renewal', { exact: true }).waitFor()
  await dialog.locator('summary').click()
  await dialog
    .getByLabel(/Paste your agent/)
    .fill('{"order":["deal","overdue"],"minutes":30,"limit":2,"days":7}')
  await click('Preview rule')
  await click('Remember priorities')
  await dialog.locator('summary').click()
  await click('Select top 2')
  await dialog.getByLabel('Start after').fill('2035-01-02T10:00')
  assert.equal(await dialog.locator('.daily-time').count(), 2)
  assert.match(await dialog.locator('.daily-time').first().innerText(), /Large renewal/)
  assert.equal((await state()).workspace.events.length, 0)
  await page.setViewportSize({ width: 390, height: 844 })
  assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await click('Add private blocks')
  await dialog.getByText(/2 private blocks added/).waitFor()
  const saved = (await state()).workspace.events
  assert.equal(saved.length, 2)
  assert(
    saved.every(
      (e) => !e.shared && e.memberId === memberId && Date.parse(e.end) - Date.parse(e.start) === 1800000,
    ),
  )
  await click('Undo last plan')
  await dialog.getByText(/Removed the last set/).waitFor()
  assert.equal((await state()).workspace.events.length, 0)
  await dialog.getByText('Large renewal', { exact: true }).click()
  await page.getByRole('dialog', { name: 'Deal details' }).waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'Passed live VM daily brief, rule preview, ranking, mobile layout, private blocks, undo and deal link.',
  )
} finally {
  await stop()
}
