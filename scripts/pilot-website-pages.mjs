import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { navigateTo, startPilot } from './pilot-lib.mjs'

// Use the same release API as website CI. The public hostname never leaves this fixture.
const token = randomUUID()
const { page, url, env, admin, stop } = await startPilot({
  WEBSITE_BUNDLES: 'true',
  WEBSITE_ORIGIN: 'https://pages.example.org',
  WEBSITE_PUBLISH_TOKEN: token,
})
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const release = async (data, path = '') => {
  const res = await fetch(url + '/api/website/releases' + path, {
    method: path ? 'PUT' : 'POST',
    headers: {
      Origin: env.PUBLIC_URL,
      Authorization: 'Bearer ' + token,
      'Content-Type': path ? 'application/octet-stream' : 'application/json',
    },
    body: path ? data : JSON.stringify(data),
  })
  const body = await res.json()
  assert.ok(res.ok, body.error)
  return body
}
try {
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.welcome').waitFor()
  const paths = ['/index.html', '/work/index.html', '/work/team/index.html', '/assets/print.css']
  const { id } = await release({ action: 'begin', count: paths.length })
  for (const path of paths) {
    const body = path.endsWith('.css')
      ? 'h1{color:#555}'
      : '<!doctype html><html><head><title>Studio</title></head><body><main><section><h1>Studio hours</h1><p>Monday to Friday</p></section><section><h2>Meet the team</h2></section></main></body></html>'
    await release(body, '/' + id + '?' + new URLSearchParams({ path }))
  }
  await release({ action: 'seal', id })
  await release({ action: 'activate', id, expected: null })
  await navigateTo(page, 'Website')
  assert.equal(new URL(page.url()).hash, '#Website')
  const entries = page.locator('.website-library-page')
  await entries.nth(2).waitFor()
  assert.equal(await entries.count(), 3)
  assert.equal(await entries.filter({ hasText: 'Homepage' }).count(), 1)
  await page.reload()
  await entries.nth(2).waitFor()
  await page.getByLabel('Filter pages').fill('/work/team')
  assert.equal(await entries.count(), 1)
  await entries.first().click()
  const heading = page.frameLocator('iframe[title="Website page preview"]').locator('h1')
  await heading.click()
  await page.keyboard.press('Control+a')
  await page.keyboard.type('Studio hours updated')
  await page.getByRole('button', { name: 'Save draft', exact: true }).click()
  await page.getByText(/Draft saved. The live page/).waitFor()
  await page.getByRole('button', { name: 'All pages', exact: true }).click()
  await page.getByText(/Live .* Draft changes/).waitFor()
  await entries.filter({ hasText: '/work/team/' }).click()
  await heading.filter({ hasText: 'Studio hours updated' }).waitFor()
  await page.getByRole('button', { name: 'Publish changes' }).click()
  await page.getByText(/Published. Refresh the live page/).waitFor()
  await page
    .getByRole('button', { name: /Back to pages|All pages/i })
    .first()
    .click()
  await entries.nth(2).waitFor()
  await page.getByRole('button', { name: 'Close website builder' }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await navigateTo(page, 'Website')
  await entries.nth(2).waitFor()
  assert.ok(await page.locator('.website-home').evaluate((n) => n.scrollWidth <= n.clientWidth + 1))
  await page.getByRole('button', { name: 'New page', exact: true }).click()
  await page.getByRole('button', { name: 'Landing page', exact: true }).waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'Passed website navigation, release discovery, nested page selection, refresh, mobile and page creation.',
  )
} finally {
  await stop()
}
