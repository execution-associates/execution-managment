import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { startPilot } from './pilot-lib.mjs'
const { page, url, admin, stop } = await startPilot()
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
  await click('Module marketplace')
  await dialog.getByText('Reporting studio', { exact: true }).click()
  await click('Enable reporting studio')
  await click('Excel & connections')
  await page.getByLabel('Choose chart').waitFor()
  for (const label of ['Dashboard .xlsx', 'Chart .xlsx', 'Chart CSV']) {
    const download = page.waitForEvent('download')
    await click(label)
    const file = await download
    const data = await readFile(await file.path())
    assert(!data.includes('Private note'))
    assert(data.includes('1500'))
    if (label.endsWith('.xlsx')) {
      assert.equal(data.subarray(0, 2).toString(), 'PK')
      assert.equal(data.includes('xl/worksheets/sheet2.xml'), label.startsWith('Dashboard'))
    }
    if (process.env.CRM_EXPORT_FIXTURES && label === 'Dashboard .xlsx')
      await file.saveAs('test-results/dashboard-check.xlsx')
  }
  await click('Save private spreadsheet')
  const link = dialog.getByRole('link', { name: /Open spreadsheet/ })
  await link.waitFor()
  const saved = (await state()).workspace.files
  assert.equal(saved.length, 1)
  assert.equal(saved[0].shared, false)
  const open = page.waitForEvent('popup')
  await link.click()
  const sheet = await open
  const cell = (k) => sheet.getByLabel(k, { exact: true })
  await cell('B2').waitFor()
  assert.equal(await cell('B2').inputValue(), '1500')
  await cell('C2').fill('1700')
  await cell('A2').click()
  assert.equal(await cell('B2').inputValue(), '1700')
  await cell('B2').click()
  assert.equal(await cell('Formula bar').inputValue(), '=C2')
  await sheet.close()
  await dialog.getByLabel(/I understand anyone/).check()
  const pending = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith('/api/reports/feeds'),
  )
  await click('Create read-only connection')
  const { feed, token } = await (await pending).json()
  await dialog.getByText(/Save this key now/).waitFor()
  const path = url + '/api/report-data/' + feed.id
  const get = (ext, auth) => fetch(path + ext, { headers: auth ? { Authorization: auth } : {} })
  assert.equal((await get('.csv')).status, 401)
  const bearer = 'Bearer ' + token
  const res = await get('.json', bearer)
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), [{ Group: 'Sales / Review', Result: 1500 }])
  const basic = await get('.csv', 'Basic ' + Buffer.from('report:' + token).toString('base64'))
  assert.equal(await basic.text(), '"Group","Result"\r\n"Sales / Review",1500\r\n')
  assert.equal((await get('.json?group=owner', bearer)).status, 400)
  assert.equal((await get('.json', 'Bearer ' + crypto.randomUUID())).status, 401)
  assert(
    !(await page.evaluate(
      (t) => JSON.stringify(localStorage).includes(t) || JSON.stringify(sessionStorage).includes(t),
      token,
    )),
  )
  await click('Hide key')
  await page.setViewportSize({ width: 390, height: 844 })
  assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await click('Revoke access')
  await click('Confirm revoke')
  await dialog.getByText('Reporting connections (0)').waitFor()
  assert.equal((await get('.json', bearer)).status, 401)
  assert.deepEqual(errors, [])
  console.log(
    'Passed Excel downloads, editable spreadsheet recalculation, private storage, read-only CSV and JSON feeds, credential isolation and revocation.',
  )
} finally {
  await stop()
}
