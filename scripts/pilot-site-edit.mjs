import { startPilot } from './pilot-lib.mjs'
import assert from 'node:assert/strict'
const { page, url, admin, stop } = await startPilot()
const click = (name) => page.getByRole('button', { name, exact: true }).click()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
try {
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.welcome').waitFor()
  await click('Website builder')
  await click('Edit with AI')
  await page.locator('.site-agent').getByRole('button', { name: 'Connect AI' }).click()
  await page.locator('.studio').getByRole('button', { name: 'OpenRouter', exact: true }).first().click()
  await page.getByLabel('Model ID').fill('example/model')
  await page.getByLabel('API key', { exact: true }).fill('synthetic-only')
  await click('Save connection')
  await page.getByLabel('Message AI studio').waitFor()
  await click('Close')
  await page.getByLabel('Describe a website change').waitFor()
  await click('Content')
  await page.getByLabel('Company name').fill('Blue Bay')
  await click('Generate starter copy')
  await page.locator('[data-template="professional"]').click()
  await page.getByLabel('Hero color').fill('#ff0000')
  await click('Edit with AI')
  let invoked = 0
  await page.route('**/api/assistant', (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    const { siteEdit } = route.request().postDataJSON()
    if (siteEdit.selection) {
      assert.equal(siteEdit.selection, 'headline')
      assert.ok(siteEdit.selectionSize > 0)
      return route.fulfill({
        json: {
          reply: 'Adjusted the heading',
          text: 'Coastal mornings',
          changes: { visual: { styles: { headline: { fontSize: 52 } } } },
        },
      })
    }
    assert.equal(siteEdit.target, 'Hero')
    assert.equal(siteEdit.slug, '')
    assert.equal(siteEdit.copy.heroColor, '#ff0000')
    assert.equal(siteEdit.copy.headline, 'Blue Bay')
    assert.ok(!('ownerId' in siteEdit.copy))
    invoked++
    return route.fulfill({ json: { reply: 'Hero changed', changes: { heroColor: '#2255ff' } } })
  })
  await page.getByLabel('What does').selectOption('Hero')
  for (const width of [375, 1360]) {
    await page.setViewportSize({ width, height: 830 })
    assert.ok(await page.locator('.website-builder-left').evaluate((n) => n.scrollWidth <= n.clientWidth + 1))
    await page.getByLabel('Describe a website change').fill('Change this from red to blue')
    await click('Update preview')
    await page.getByText(/Preview updated/).waitFor()
    const preview = page.locator('iframe[title="Website draft preview"]')
    assert.match(await preview.getAttribute('srcdoc'), /#2255ff/)
    await page
      .frameLocator('iframe[title="Website draft preview"]')
      .locator('.hero')
      .evaluate((el) => {
        if (getComputedStyle(el).backgroundColor !== 'rgb(34, 85, 255)')
          throw Error('The selected template hid the hero color')
      })
    assert.equal((await page.request.get(url + '/site')).status(), 404)
    if (width === 375) await click('Undo edit')
  }
  assert.equal(invoked, 2)
  await click('Design')
  const frame = page.frameLocator('iframe[title="Website draft preview"]')
  await frame.locator('h1[contenteditable]').click()
  await click('Ask AI')
  await page.getByLabel('Describe a website change').fill('Make this 52 pixels and call it Coastal mornings')
  await click('Update preview')
  await page.getByText(/Preview updated.*headline/).waitFor()
  await frame
    .locator('h1')
    .filter({ hasText: 'Coastal mornings' })
    .evaluate((el) => {
      if (getComputedStyle(el).fontSize !== '52px') throw Error('Missing selected style')
    })
  await click('Undo edit')
  await frame.locator('h1').filter({ hasText: 'Blue Bay' }).waitFor()
  let committed = false
  await page.route('**/api/website/github', async (route) => {
    const req = route.request()
    if (req.method() === 'GET')
      return route.fulfill({ json: { editable: true, repo: 'owner/site', branch: 'main' } })
    const body = req.postDataJSON()
    if (body.action === 'read') return route.fulfill({ json: { sha: null } })
    assert.equal(body.action, 'commit')
    const state = await (await page.request.get(url + '/api/website')).json()
    assert.equal(state.revision, body.revision)
    assert.equal(state.draft.heroColor, '#2255ff')
    assert.equal(state.publishedAt, null)
    committed = true
    return route.fulfill({ json: { sha: 'a'.repeat(40) } })
  })
  await click('GitHub')
  await click('Compare with GitHub')
  await click('Commit & publish')
  await page.getByText(/Refresh the live page/).waitFor()
  assert.ok(committed)
  const publicPage = await (await page.request.get(url + '/site')).text()
  assert.match(publicPage, /Blue Bay/)
  assert.match(publicPage, /--hero:#2255ff/)
  assert.deepEqual(errors, [])
  console.log(
    'Passed page context, mobile undo, AI connection, draft save, GitHub commit and refresh after publish with simulated external providers.',
  )
} finally {
  await stop()
}
