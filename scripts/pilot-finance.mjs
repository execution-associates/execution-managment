import assert from 'node:assert/strict'
import { startPilot } from './pilot-lib.mjs'

const { page, admin, stop, url } = await startPilot()
const errors = []
page.on('pageerror', (err) => errors.push(err.message))
const dialog = page.getByRole('dialog')
const click = (name, parent = page) =>
  parent.getByRole('button', { name, exact: typeof name === 'string' }).click()
const tab = (name) => click(name, page.locator('.fin-nav'))
const field = (name) => dialog.locator('[name="' + name + '"]')
const market = async () => {
  await page.locator('button.create').click()
  await click('Module marketplace')
  await dialog.getByText('Finance', { exact: true }).click()
}
const read = async (path) => (await page.request.get(url + '/api/finance/' + path)).json()
const capture = async (name) => {
  await page.evaluate(() => document.fonts.ready)
  assert.ok(
    await page.evaluate(() => document.body.scrollWidth <= window.innerWidth + 1),
    'Overflow on ' + name,
  )
  if (process.env.CRM_PILOT_SCREENSHOTS)
    await page.screenshot({ path: 'test-results/finance-' + name + '.png', fullPage: true })
}
try {
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.welcome').waitFor()
  assert.equal((await read('status')).role, null)
  await market()
  await click('Enable Finance')
  await page.getByText('Book cash', { exact: true }).waitFor()
  await click('Bring over balances')
  await click('Import opening balances')
  await dialog.getByLabel('Opening date', { exact: true }).fill(new Date().toISOString().slice(0, 10))
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'opening.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Code,Debit,Credit\n1000,1000.00,\n3000,,1000.00\n'),
  })
  await dialog.getByRole('table', { name: 'Opening balance preview' }).waitFor()
  await dialog.getByRole('checkbox').check()
  await click('Post opening balances')
  await dialog.waitFor({ state: 'hidden' })
  await tab('Expenses')
  await click('Record expense')
  await field('vendor').fill('Sample Print Shop')
  await field('amount').fill('12.34')
  await field('category').selectOption('5100')
  const day = new Date().toISOString().slice(0, 10)
  await field('date').fill(day)
  await click('Record expense', dialog)
  await page.getByText('Sample Print Shop', { exact: true }).first().waitFor()
  await tab('Banking')
  await click('Import statement')
  await field('account').fill('Sample checking')
  await field('statement').setInputFiles({
    name: 'statement.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Date,Description,Amount,Reference\n' + day + ',Sample Print Shop,-12.34,tx1\n'),
  })
  await click('Preview statement')
  await click(/^Import 1 new/)
  await click('Find match')
  await field('entryId').first().check()
  await click('Match transaction')
  await click('Unmatch')
  await click('Unmatch transaction')
  await click('Find match')
  await field('entryId').first().check()
  await click('Match transaction')
  await page.getByRole('button', { name: 'Unmatch', exact: true }).waitFor()
  const { books, banking } = await read('summary')
  assert.equal(books.cash, 98766)
  assert.equal(books.expenses, 1234)
  assert.equal(banking.matchedCount, 1)
  await tab('Reports')
  await page.getByText('Profit & loss', { exact: true }).first().waitFor()
  const download = page.waitForEvent('download')
  await click('Export reports CSV')
  assert.match((await download).suggestedFilename(), /\.csv$/)
  await tab('Journal')
  const journalDownload = page.waitForEvent('download')
  await click('Export filtered CSV')
  assert.match((await journalDownload).suggestedFilename(), /^journal-.*\.csv$/)
  await tab('Overview')
  await page.getByText('Book cash', { exact: true }).waitFor()
  await capture('desktop')
  await page.setViewportSize({ width: 390, height: 844 })
  await capture('mobile')
  for (const [name, marker] of [
    ['Journal', 'General journal'],
    ['Reports', 'Profit & loss'],
    ['Access', 'Recent permission changes'],
    ['Banking', 'Bank reconciliation'],
    ['Expenses', 'Paid expenses'],
    ['Invoices', 'New invoice'],
    ['Payments', 'Request payment'],
  ]) {
    await tab(name)
    await page.getByText(marker, { exact: true }).first().waitFor()
    await capture(name)
  }
  await page.setViewportSize({ width: 1440, height: 920 })
  await page.reload()
  await page.getByText('Book cash', { exact: true }).waitFor()
  await market()
  await dialog.locator('summary').filter({ hasText: 'Disable Finance' }).click()
  await click('Disable and keep records')
  await dialog.getByText('Enable Finance', { exact: true }).waitFor()
  assert.equal((await read('status')).role, null)
  assert.equal((await page.request.get(url + '/api/finance/summary')).status(), 403)
  await click('Close', dialog)
  await page.getByRole('heading', { name: 'Payments', exact: true }).waitFor()
  await market()
  await click('Enable Finance')
  await page.getByText('Book cash', { exact: true }).waitFor()
  assert.equal((await read('summary')).books.expenses, 1234)
  assert.deepEqual(errors, [])
  console.log(
    'Finance pilot passed: workspace opt-in, expenses, CSV match and unmatch, reports, mobile tabs, payment fallback and re-enable.',
  )
} finally {
  await stop()
}
