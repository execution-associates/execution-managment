import assert from 'node:assert/strict'
import { startPilot, navigateTo } from './pilot-lib.mjs'
const { page, admin, stop } = await startPilot()
const dialog = page.getByRole('dialog')
const button = (name) => page.getByRole('button', { name, exact: true })
const save = async () => {
  await button('Save').click()
  await dialog.waitFor({ state: 'hidden' })
}
const status = (label) => page.locator('.plan-health .work-badge').filter({ hasText: label }).waitFor()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
try {
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await navigateTo(page, 'Projects')
  await page.locator('.page-heading').getByRole('button', { name: 'New project' }).click()
  await dialog.getByLabel('Project name').fill('Summer launch')
  await dialog.getByLabel('Due date').fill('2099-05-01')
  await save()
  await button('Add task').click()
  await dialog.getByLabel('Title').fill('Proof artwork')
  await dialog.getByLabel('Due date').fill('2099-04-01')
  await dialog.getByLabel('Blocked by an issue or approval').check()
  await dialog.getByLabel('What needs to happen?').fill('Get final images from client')
  await save()
  await status('At risk')
  await button('Add milestone').click()
  await dialog.getByLabel('Title').fill('Launch')
  await dialog.getByLabel('Due date').fill('2099-04-15')
  await dialog.locator('.plan-dependencies summary').click()
  await dialog.getByRole('checkbox', { name: /Proof artwork/ }).check()
  await save()
  await page.reload()
  await navigateTo(page, 'Projects')
  await page.locator('.plan-next').filter({ hasText: '0/1 prerequisites complete' }).waitFor()
  assert(await button('Launch completion').isDisabled())
  assert(await button('Proof artwork completion').isDisabled())
  assert.match(await page.locator('.plan-waits').innerText(), /Get final images from client/)
  await page.locator('.plan-filters button').filter({ hasText: 'Waiting on me' }).click()
  await page.locator('.plan-next').click()
  assert(await page.locator('.work-task:focus').filter({ hasText: 'Launch' }).count())
  await button('Edit Proof artwork').click()
  await dialog.locator('.plan-dependencies summary').click()
  await dialog.getByRole('checkbox', { name: /Launch/ }).check()
  await button('Save').click()
  await dialog.getByRole('alert').filter({ hasText: 'cycle' }).waitFor()
  await button('Cancel').click()
  await navigateTo(page, 'Overview')
  assert(await button('Complete Proof artwork').isDisabled())
  await navigateTo(page, 'Projects')
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 850 })
    assert(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      'Projects overflow at ' + width,
    )
  }
  await button('Resolve blocker').click()
  await status('On track')
  await button('Proof artwork completion').click()
  await page.locator('.plan-next').filter({ hasText: '1/1 prerequisites complete' }).waitFor()
  await button('Launch completion').click()
  await status('Complete')
  await button('Launch completion').click()
  await status('On track')
  await button('Edit Launch').click()
  await dialog.getByLabel('Due date').fill('2000-01-01')
  await save()
  await status('Off track')
  assert.deepEqual(errors, [])
  console.log(
    'Project health, blocker, cycle guard, Overview, milestone release, reopen and mobile layout passed.',
  )
} finally {
  await stop()
}
