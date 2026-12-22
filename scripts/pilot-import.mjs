import assert from 'node:assert/strict'
import { startPilot, navigateTo } from './pilot-lib.mjs'

const { admin, page, stop, url } = await startPilot()
const button = (name) => page.getByRole('button', { name, exact: true })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
try {
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await navigateTo(page, 'Contacts')
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          window.copiedPrompt = text
        },
      },
    }),
  )
  await page.setViewportSize({ width: 390, height: 844 })
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
  await button('Upload CSV').click()
  const quick = page.getByRole('dialog', { name: 'Upload CSV' })
  const fits = async () =>
    assert(await quick.evaluate((el) => el.scrollWidth <= el.clientWidth + 2), 'CSV dialog overflow')
  await quick.getByText('Which contacts are you adding?').waitFor()
  assert.equal(await quick.getByText(/Do you use a CRM/).count(), 0)
  await fits()
  await quick.locator('input[type=file]').setInputFiles({
    name: 'expo.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      'Name,Email,Tags,Consent\nLena,lena@example.org,Expo,Yes\nDuplicate,lena@example.org,Other,Yes\nNo ID,,Other,Yes',
    ),
  })
  await button('Map fields').click()
  await button('Copy prompt for another chat').click()
  const prompt = await page.evaluate(() => window.copiedPrompt)
  assert(prompt.includes('Email') && prompt.includes('integration_setup'))
  assert(!prompt.includes('Lena') && !prompt.includes('example.org'))
  await fits()
  await button('Organize contacts').click()
  await quick.getByLabel(/Imported list name/).fill('Spring leads')
  await quick.getByLabel(/Tags for every/).fill('VIP, Expo')
  await fits()
  await button('Review').click()
  await button('Check sample').click()
  await quick.getByText('1 new · 1 duplicate · 1 needs attention').waitFor()
  await fits()
  const workspace = async () => await (await page.request.get(url + '/api/workspace')).json()
  assert.equal((await workspace()).contactCount, 0)
  assert(await button('Start import').isDisabled())
  await quick.getByLabel(/reviewed the mapping/).check()
  await button('Start import').click()
  await button('Done').click()
  const first = await workspace()
  assert.equal(first.contactCount, 1)
  const added = first.workspace.contacts[0]
  assert.equal(added.emailConsent, false)
  assert.equal(added.smsConsent, false)
  assert.equal(added.tags, 'Expo, VIP, list:Spring leads')
  await page.locator('option[value="list:Spring leads"]').first().waitFor({ state: 'attached' })
  await page.setViewportSize({ width: 1440, height: 900 })
  await button('Import from CRM').click()
  const dialog = page.getByRole('dialog')
  await button('Plan with AI').waitFor()
  await button('Copy prompt for MCP').click()
  assert((await page.evaluate(() => window.copiedPrompt)).includes('one question at a time'))
  await button('Continue').click()
  await button('Upload files').click()
  const files = dialog.locator('input[type=file]')
  const csv = (name, text) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(text) })
  const rows = Array.from({ length: 451 }, (_, i) =>
    [i, 'Pilot ' + i, 'test' + i + '@example.org', 'Pacific'].join(','),
  )
  await files
    .nth(0)
    .setInputFiles(csv('people.csv', ['Contact ID,Full name,Email,Territory', ...rows].join('\r\n')))
  await files
    .nth(1)
    .setInputFiles(
      csv(
        'sales.csv',
        'Deal ID,Deal name,Contact ID,Pipeline,Stage,Amount\n1,Annual plan,1,Trials,Review,1250',
      ),
    )
  await button('Map fields').click()
  await dialog.getByRole('tab', { name: 'Deals' }).click()
  await dialog.getByLabel(/Create these pipelines/).check()
  await button('Review').click()
  await dialog.getByLabel(/reviewed the mapping/).check()
  await button('Start import').click()
  await button('Done').click({ timeout: 20000 })
  const state = await (await page.request.get(url + '/api/workspace')).json()
  assert.equal(state.contactCount, 452)
  assert.equal(state.workspace.deals.length, 1)
  assert.equal(state.workspace.deals[0].stageId, state.workspace.stages.find((s) => s.name === 'Review').id)
  await page.getByLabel('Search contacts').fill('test1@example.org')
  await page.getByRole('row').filter({ hasText: 'test1@example.org' }).click()
  await dialog.getByText('Annual plan', { exact: false }).first().waitFor()
  await dialog.locator('textarea').first().fill('On file')
  await button('Save contact').click()
  await dialog.waitFor({ state: 'hidden' })
  await page.keyboard.press('Control+k')
  await dialog.getByRole('searchbox').fill('test1@example.org')
  await dialog.getByRole('button', { name: /Pilot 1/ }).click()
  await dialog.locator('textarea').first().waitFor()
  assert.equal(await dialog.locator('textarea').first().inputValue(), 'On file')
  assert.deepEqual(errors, [])
  console.log(
    'Passed custom CRM import, approved pipeline, linked deal, off-page contact edits and command search.',
  )
} catch (error) {
  console.error(
    errors,
    (
      await page
        .getByRole('dialog')
        .last()
        .innerText({ timeout: 500 })
        .catch(() => '')
    ).slice(-650),
  )
  throw error
} finally {
  await stop()
}
