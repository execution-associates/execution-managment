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
  await page.route('**/api/assistant/connection/models', (route) => route.fulfill({ json: { models: [] } }))
  await click('Website builder')
  await click('Edit with AI')
  await page.locator('.site-agent').getByRole('button', { name: 'Connect AI' }).click()
  await page.locator('.studio').getByRole('button', { name: 'OpenRouter', exact: true }).first().click()
  await page.getByLabel('Model ID').fill('example/model')
  await page.getByLabel('API key', { exact: true }).fill('synthetic-only')
  await click('Save connection')
  await click('Return to page editor')
  await page.getByLabel('Describe a website change').waitFor()
  await click('Content')
  await page.getByLabel('Company name').fill('Blue Bay')
  await click('Generate starter copy')
  await page.locator('[data-template="professional"]').click()
  await page.getByLabel('Hero color').fill('#ff0000')
  await page.getByLabel('About your business').fill('Our team builds test sites.')
  await click('Add service')
  await page.getByLabel('Service name', { exact: true }).fill('Design')
  await click('Edit with AI')
  let invoked = 0
  let landing = false
  const requests = []
  const screenshot = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+pVn0AAAAASUVORK5CYII=',
    'base64',
  )
  const attach = () =>
    page.locator('.site-agent input[type=file]').setInputFiles({
      name: 'preview.png',
      mimeType: 'image/png',
      buffer: screenshot,
    })
  await page.route('**/api/assistant', (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    const { siteEdit, image, message, history } = route.request().postDataJSON()
    requests.push({ message, history })
    if (siteEdit.selection) {
      assert.equal(siteEdit.selection, 'headline')
      assert.ok(siteEdit.selectionSize > 0)
      assert.deepEqual(history, [])
      return route.fulfill({
        json: {
          reply: 'Adjusted the heading',
          text: 'Coastal mornings',
          changes: { visual: { styles: { headline: { fontSize: 52 } } } },
        },
      })
    }
    if (message.startsWith('Only change'))
      return route.fulfill({
        json: { reply: 'Both are black', changes: { heroColor: '#000000', buttonColor: '#000000' } },
      })
    if (landing) {
      assert.equal(siteEdit.slug, 'summer')
      assert.equal(siteEdit.target, 'Buttons')
      assert.equal(image, undefined)
      return route.fulfill({ json: { reply: 'Buttons updated', changes: { buttonColor: '#000000' } } })
    }
    assert.equal(siteEdit.target, 'Hero')
    assert.equal(siteEdit.slug, '')
    assert.equal(siteEdit.copy.heroColor, '#ff0000')
    assert.equal(siteEdit.copy.headline, 'Blue Bay')
    assert.ok(!('ownerId' in siteEdit.copy))
    assert.equal(image, invoked === 0 ? 'data:image/png;base64,' + screenshot.toString('base64') : undefined)
    invoked++
    return route.fulfill({
      json: {
        reply: 'Your page is now live.',
        changes: { heroColor: '#000000', sectionOrder: ['hero', 'about', 'services', 'custom', 'contact'] },
      },
    })
  })
  await attach()
  const thumbnail = page.getByRole('img', { name: 'Screenshot to send' })
  await thumbnail.waitFor()
  await page.getByLabel('What does').selectOption('Hero')
  await thumbnail.waitFor({ state: 'detached' })
  await page.getByLabel('Describe a website change').fill('Only change the hero background to black.')
  await click('Update preview')
  await page.getByText(/outside the requested area/).waitFor()
  assert.match(await page.locator('iframe[title="Website draft preview"]').getAttribute('srcdoc'), /#ff0000/)
  await attach()
  await thumbnail.waitFor()
  for (const width of [375, 1360]) {
    await page.setViewportSize({ width, height: 830 })
    assert.ok(await page.locator('.website-builder-left').evaluate((n) => n.scrollWidth <= n.clientWidth + 1))
    await page
      .getByLabel('Describe a website change')
      .fill('Change this from red to black and move About above Services')
    await click('Update preview')
    await page.getByText(/Preview updated/).waitFor()
    assert.equal(await page.getByText('Your page is now live.', { exact: true }).count(), 0)
    await page.getByText(/Use Save draft or Publish website/).waitFor()
    const preview = page.locator('iframe[title="Website draft preview"]')
    assert.match(await preview.getAttribute('srcdoc'), /#000000/)
    const sections = page.frameLocator('iframe[title="Website draft preview"]').locator('main > section')
    assert.deepEqual(await sections.evaluateAll((nodes) => nodes.map((node) => node.id)), [
      '',
      'about',
      'services',
      'contact',
    ])
    await page
      .frameLocator('iframe[title="Website draft preview"]')
      .locator('.hero')
      .evaluate((el) => {
        if (getComputedStyle(el).backgroundColor !== 'rgb(0, 0, 0)')
          throw Error('The selected template hid the hero color')
      })
    assert.equal((await page.request.get(url + '/site')).status(), 404)
    if (width === 375) {
      await click('Content')
      await click('Edit with AI')
      await click('Undo edit')
      assert.equal(await page.getByLabel('What does').inputValue(), 'Hero')
      assert.deepEqual(await sections.evaluateAll((nodes) => nodes.map((node) => node.id)), [
        '',
        'services',
        'about',
        'contact',
      ])
    }
  }
  assert.equal(invoked, 2)
  assert.deepEqual(requests[2].history, requests[1].history)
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
    assert.equal(state.draft.heroColor, '#000000')
    assert.deepEqual(state.draft.sectionOrder, ['hero', 'about', 'services', 'custom', 'contact'])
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
  assert.match(publicPage, /--hero:#000000/)
  assert.ok(publicPage.indexOf('id="about"') < publicPage.indexOf('id="services"'))
  await click('Back to pages')
  await click('New page')
  await click('Landing page')
  await page.getByLabel('Page address').fill('summer')
  await click('Open page editor')
  await click('Edit with AI')
  await page.getByLabel('What does').selectOption('Buttons')
  await page.getByText('Edit /landing/summer with AI').waitFor()
  landing = true
  await page.getByLabel('Describe a website change').fill('Make these buttons black')
  await click('Update preview')
  await page.getByText(/Preview updated/).waitFor()
  assert.match(
    await page.locator('iframe[title="Website draft preview"]').getAttribute('srcdoc'),
    /\.button \{background:#000000/,
  )
  assert.doesNotMatch(await (await page.request.get(url + '/site')).text(), /\.button \{background:#000000/)
  assert.deepEqual(errors, [])
  console.log(
    'Passed page context, selected visual edits, mobile undo, AI connection, draft save, GitHub commit and refresh after publish with simulated external providers.',
  )
} finally {
  await stop()
}
