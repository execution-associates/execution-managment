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
  await button('Import contacts').click()
  const dialog = page.getByRole('dialog')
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
  assert.equal(state.contactCount, 451)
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
