import assert from 'node:assert/strict'
import { startPilot } from './pilot-lib.mjs'
const { admin, page, stop } = await startPilot()
const dialog = page.getByRole('dialog')
const button = (name) => page.getByRole('button', { name, exact: true })
const click = (name) => button(name).click()
const errors = []
let calls = 0,
  operations = 0
page.on('pageerror', (e) => errors.push(e.message))
page.on('request', (r) => {
  if (r.url().includes('/api/reports/operations') || r.url().includes('/assets/OperationsCenter-'))
    operations++
  if (r.url().endsWith('/api/reports')) calls++
})
async function market() {
  await click('Module marketplace')
  await dialog.getByText('Reporting studio', { exact: true }).click()
}
try {
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.welcome').waitFor()
  await page.locator('button.create').click()
  assert.equal(await button('Reporting studio').count(), 0)
  await market()
  assert.equal(calls, 0)
  await click('Enable reporting studio')
  await dialog.getByText('No matching records yet.').first().waitFor()
  assert(calls >= 2)
  assert.equal(await button('Operations center').count(), 0)
  const cards = dialog.locator('.rp-card')
  await cards.first().locator('.rp-grip').dragTo(cards.last())
  assert.equal(await cards.first().locator('h3').innerText(), 'Win rate by owner')
  await click('Describe a report')
  await dialog.getByLabel('What do you want to measure?').fill('Contacts by company')
  await click('Draft chart')
  assert.equal(await dialog.getByLabel('Group by').inputValue(), 'company')
  await dialog.getByLabel('Group by').selectOption('total')
  await dialog.getByLabel('Chart title').fill('All leads')
  await click('Add chart')
  await dialog.getByText('0', { exact: true }).waitFor()
  await dialog.getByText('Show calculation').last().click()
  await dialog.getByText('0 = 0', { exact: true }).waitFor()
  await click('Import reports')
  const xml =
    '<workbook><worksheets><worksheet name="Historic sales"><table><cols>[Deals].[Stage]</cols><rows>[Deals].[Value]</rows></table></worksheet></worksheets></workbook>'
  await dialog
    .locator('input[type=file]')
    .setInputFiles({ name: 'report.twb', mimeType: 'text/xml', buffer: Buffer.from(xml) })
  await dialog.getByText(/Tableau ·/).waitFor()
  assert.equal(await dialog.getByLabel('Chart title').inputValue(), 'Historic sales')
  await dialog.getByLabel('Calculation').fill('value / deals')
  await dialog.getByLabel(/Period .*last deal update/).selectOption('last30')
  await dialog.getByLabel('Chart title').fill('Average deal')
  await click('Add chart')
  await dialog.getByText('Average deal', { exact: true }).waitFor()
  assert.equal(await cards.count(), 4)
  await click('Import reports')
  await dialog.getByLabel('Or paste a definition').fill(
    JSON.stringify({
      dashboard_elements: [{ title: 'Contacts', query: { fields: ['contacts.company'] } }],
    }),
  )
  await click('Review definition')
  await dialog.getByText(/Looker ·/).waitFor()
  await click('Back to dashboard')
  assert.equal(await cards.count(), 4)
  await page.setViewportSize({ width: 390, height: 830 })
  assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await page.setViewportSize({ width: 1280, height: 858 })
  await page.reload()
  await page.locator('button.create').click()
  await click('Reporting studio')
  await dialog.getByText('Average deal', { exact: true }).waitFor()
  assert.equal(await cards.count(), 4)
  await click('Close')
  await page.locator('button.create').click()
  await market()
  await click('Disable reporting studio')
  await button('Enable reporting studio').waitFor()
  await click('Close')
  await page.locator('button.create').click()
  assert.equal(await button('Reporting studio').count(), 0)
  assert.equal(operations, 0)
  assert.deepEqual(errors, [])
  console.log(
    'Passed reporting opt-in, aggregates, drag, language draft, Tableau and Looker review, mobile layout, persistence and disable.',
  )
} finally {
  await stop()
}
