import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { startPilot } from './pilot-lib.mjs'
import { cloud } from '../e2e/host.mjs'
let checks = 0
const { admin, page, stop } = await startPilot(
  {},
  {
    async fetch(target) {
      assert.equal(
        target,
        'https://api.github.com/repos/execution-associates/execution-managment/releases/latest',
      )
      if (++checks > 1) return new Response(null, { status: 503 })
      return Response.json({ tag_name: 'v9.0.0', draft: false, prerelease: false })
    },
  },
)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
try {
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.welcome').waitFor()
  await page.keyboard.press('Control+k')
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('searchbox').fill('upgrade')
  await dialog.getByRole('button', { name: /Software updates/ }).click()
  const panel = page.locator('.update-check')
  const click = (name) => panel.getByRole('button', { name, exact: true }).click()
  await panel.getByText(cloud ? /Cloudflare · v/ : /VM · v/).waitFor()
  assert.equal(checks, 0)
  const download = page.waitForEvent('download')
  await click('Download counts')
  const bytes = await readFile(await (await download).path())
  const local = JSON.parse(bytes)
  assert.deepEqual(Object.keys(local).sort(), ['captured', 'counts', 'format', 'version'])
  const input = panel.locator('input[type=file]')
  const compare = (buffer) =>
    input.setInputFiles({ name: 'summary.json', mimeType: 'application/json', buffer })
  await compare(bytes)
  await panel.getByText('All ten counts match.').waitFor()
  local.counts.contacts = 52000
  await compare(Buffer.from(JSON.stringify(local)))
  await panel.getByText('Review changes in contacts.').waitFor()
  assert.equal(await panel.locator('tr.changed').count(), 1)
  await page.setViewportSize({ width: 390, height: 844 })
  assert(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await compare(Buffer.from('{"customers":"bad"}'))
  await panel.getByText(/Choose a valid count summary/).waitFor()
  assert.equal(checks, 0)
  await click('Check for updates')
  await panel.getByText('Update available · v9.0.0').waitFor()
  await click('Check for updates')
  await panel.getByText(/Could not verify the latest/).waitFor()
  assert.equal(await panel.getByText(/Update available/).count(), 0)
  assert.equal(checks, 2)
  assert.deepEqual(errors, [])
  console.log(
    'Update checks passed for search, opt-in, download, count comparison, mobile width and GitHub error recovery.',
  )
} finally {
  await stop()
}
