import assert from 'node:assert/strict'
import { navigateTo, startPilot } from './pilot-lib.mjs'

// This journey uses only the temporary SQLite or Miniflare instance from startPilot.
const { page, admin, stop, url } = await startPilot()
const button = (name) => page.getByRole('button', { name, exact: typeof name === 'string' })
const errors = []
page.on('pageerror', (error) => errors.push(error.message))
page.setDefaultTimeout(12000)
try {
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await navigateTo(page, 'Contacts')
  await button('New contact').click()
  await page.getByLabel('Full name', { exact: true }).fill('Taylor Review')
  await page.getByLabel('Company', { exact: true }).fill('Demo company')
  await button('Create contact').click()
  await button('Saved views').click()
  await button('Edit Company: Demo company').click()
  await page.getByRole('textbox', { name: 'Company', exact: true }).fill('Pilot company')
  await page.getByRole('textbox', { name: 'Company', exact: true }).press('Enter')
  await button('Edit Company: Pilot company').waitFor()
  const headers = page.locator('.record-views thead th')
  await headers.nth(1).dragTo(headers.first())
  assert.match(await headers.first().textContent(), /Company/)
  await button('Kanban').click()
  await page.getByText('Team views', { exact: true }).click()
  await button('Publish current view').click()
  await button('Copy All records to saved views').waitFor()
  const views = await page.request.get(url + '/api/team-views?area=Contacts')
  assert.equal(views.status(), 200)
  const saved = await views.json()
  assert.equal(saved.views[0].layout.mode, 'kanban')
  assert.equal(JSON.stringify(saved).includes('Pilot company'), false)
  const add = async (path, data) => {
    const response = await page.request.post(url + '/api/collections' + path, { data })
    assert.equal(response.ok(), true, path + ' returned ' + response.status())
    return response.json()
  }
  const { object } = await add('', {
    name: 'Membership',
    plural: 'Memberships',
    fields: [{ name: 'Fee', type: 'number' }],
  })
  await add('/' + object.key + '/records', { name: 'Sponsor plan', values: { fee: 50 } })
  await button('Custom objects').click()
  await button('Edit Fee: 50').click()
  await page.getByRole('textbox', { name: 'Fee', exact: true }).fill('75')
  await page.getByRole('textbox', { name: 'Fee', exact: true }).press('Enter')
  await button('Edit Fee: 75').waitFor()
  await button('Open Sponsor plan').click()
  await page.getByText('Customize details', { exact: true }).click()
  await page.getByRole('checkbox', { name: 'Fee', exact: true }).uncheck()
  assert.equal(await page.locator('.collections-values dt').getByText('Fee', { exact: true }).count(), 0)
  await button('Restore default layout').click()
  await page.locator('.collections-values dt').getByText('Fee', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await navigateTo(page, 'Projects')
  await page.locator('.page-heading').getByRole('button', { name: 'New project' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Project name').fill('Pilot project')
  await dialog.getByLabel('Due date').fill(new Date().toISOString().slice(0, 10))
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  await button('Saved views').click()
  await page.locator('.record-views').getByRole('button', { name: 'Calendar', exact: true }).click()
  await page.locator('.record-views-days').waitFor()
  await page.setViewportSize({ width: 390, height: 830 })
  await navigateTo(page, 'Contacts')
  await button('Saved views').click()
  await page.locator('.record-views-board').waitFor()
  await button('Table').click()
  await button('Edit Company: Pilot company').waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.deepEqual(errors, [])
  console.log(
    'Platform pilot passed. Inline editing, team views, custom objects, details, projects and mobile.',
  )
} finally {
  await stop()
}
