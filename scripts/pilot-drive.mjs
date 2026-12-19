import assert from 'node:assert/strict'
import { navigateTo, startPilot } from './pilot-lib.mjs'
const { page, url, admin, stop } = await startPilot()
const errors = []
function watch(tab) {
  tab.setDefaultTimeout(6500)
  tab.on('pageerror', (error) => errors.push(error.message))
}
watch(page)
page.context().on('page', watch)
const click = (name) => page.getByRole('button', { name, exact: true }).click()
const openTab = async (link) => {
  const [tab] = await Promise.all([page.context().waitForEvent('page', { timeout: 7000 }), link.click()])
  await tab.locator('.office-page').waitFor()
  assert.equal(await tab.getByRole('dialog').count(), 0)
  return tab
}
const save = async (tab, status = 200) => {
  const response = tab.waitForResponse(
    (r) => r.url().includes('/api/files') && r.request().method() === 'POST',
  )
  await tab.keyboard.press('Control+s')
  const r = await response
  assert.equal(r.status(), status, status === r.status() ? '' : await r.text())
  if (r.ok()) await tab.getByText('Saved in Files', { exact: true }).waitFor()
}
try {
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.welcome').waitFor()
  await navigateTo(page, 'Files')
  for (const kind of ['document', 'spreadsheet']) {
    const doc = kind === 'document',
      file = doc ? 'Budget.docx' : 'Payments.xlsx'
    const tab = await openTab(page.getByRole('link', { name: 'New ' + kind + ' in a new tab' }))
    await tab.getByLabel('File name', { exact: true }).fill(file.slice(0, -5))
    const editor = tab.getByLabel(doc ? 'Document body' : 'A1', { exact: true })
    await editor.fill(doc ? 'One' : '123')
    await save(tab, 201)
    const address = tab.url()
    assert.match(address, doc ? /#office\/docx\/.+/ : /#office\/xlsx\/.+/)
    await page.reload()
    const other = await openTab(page.getByRole('link', { name: 'Open ' + file + ' in a new tab' }))
    assert.equal(other.url(), address)
    const stale = other.getByLabel(doc ? 'Document body' : 'A1', { exact: true })
    await stale.fill(doc ? 'Another version' : '777')
    await editor.fill(doc ? 'Two' : '456')
    await save(tab)
    assert.equal(tab.url(), address)
    await save(other, 409)
    await other.getByText(/workspace changed/).waitFor()
    assert.equal(doc ? await stale.innerText() : await stale.inputValue(), doc ? 'Another version' : '777')
    await other.close()
    await tab.reload()
    assert.equal(doc ? await editor.innerText() : await editor.inputValue(), doc ? 'Two' : '456')
    await tab.setViewportSize({ width: 375, height: 812 })
    assert.ok(
      await tab.locator('.office-page').evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
    )
    await tab.close()
  }
  await page.reload()
  const files = (await (await page.request.get(url + '/api/files')).json()).files
  assert.equal(files.length, 2)
  await click('New folder')
  await page.getByLabel('Folder name').fill('Finance')
  await page.getByRole('dialog').getByRole('button', { name: 'Create', exact: true }).click()
  await page.getByRole('button', { name: 'Open folder Finance' }).waitFor()
  await click('Star Payments.xlsx')
  await page.getByRole('button', { name: 'Unstar Payments.xlsx' }).waitFor()
  await click('More actions for Payments.xlsx')
  await page.getByRole('menuitem', { name: /Move to/ }).click()
  await page.getByRole('radio', { name: 'Finance' }).check()
  await click('Move here')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await page.reload()
  await click('Open folder Finance')
  await page.getByRole('button', { name: 'Unstar Payments.xlsx' }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Star Budget.docx' }).count(), 0)
  await click('Remove Payments.xlsx')
  await click('Remove')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.equal((await (await page.request.get(url + '/api/files')).json()).files.length, 1)
  const nested = await openTab(page.getByRole('link', { name: 'New document in a new tab' }))
  await nested.getByLabel('File name', { exact: true }).fill('Ledger')
  await nested.getByLabel('Document body').fill('In Finance')
  await save(nested, 201)
  await nested.close()
  await page.reload()
  await click('Open folder Finance')
  await page.getByRole('link', { name: 'Open Ledger.docx in a new tab' }).waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'Passed new editor tabs, direct links, repeat saves, conflicts, mobile width, persistent folders, stars, moves and deletion.',
  )
} finally {
  await stop()
}
