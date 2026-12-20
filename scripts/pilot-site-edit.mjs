import { startPilot } from './pilot-lib.mjs'
import assert from 'node:assert/strict'
let invoked = 0
let committed = false
const { page, url, admin, stop } = await startPilot(
  {},
  {
    async fetch(target, init) {
      if (target === 'https://openrouter.ai/api/v1/chat/completions') {
        const context = JSON.parse(init.body).messages[0].content
        assert.match(context, /"target":"Hero"/)
        assert.match(context, /"heroColor":"#ff0000"/)
        assert.match(context, /"headline":"Blue Bay"/)
        assert.doesNotMatch(context, /"ownerId"/)
        invoked++
        const content = JSON.stringify({ reply: 'Hero changed', changes: { heroColor: '#2255ff' } })
        return Response.json({ choices: [{ message: { content } }] })
      }
      const root = 'https://api.github.com/repos/owner/site'
      if (target === root)
        return Response.json({ private: true, full_name: 'owner/site', id: 805, default_branch: 'main' })
      assert.ok(target.startsWith(root + '/contents/pages/'))
      if (init.method === 'GET') return new Response(null, { status: 404 })
      assert.equal(init.method, 'PUT')
      const { content, branch } = JSON.parse(init.body)
      assert.equal(branch, 'main')
      const copy = JSON.parse(Buffer.from(content, 'base64'))
      const state = await (await page.request.get(url + '/api/website')).json()
      assert.equal(state.draft.heroColor, '#2255ff')
      assert.equal(copy.heroColor, state.draft.heroColor)
      assert.equal(state.publishedAt, null)
      committed = true
      return Response.json({
        content: {
          type: 'file',
          path: target.slice(root.length + 10),
          sha: 'a'.repeat(40),
          encoding: 'base64',
          content,
        },
      })
    },
  },
)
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
  const connection = await page.request.post(url + '/api/website/github', {
    data: {
      action: 'connect',
      repo: 'owner/site',
      branch: 'main',
      token: crypto.randomUUID(),
    },
  })
  assert.equal(connection.status(), 200, await connection.text())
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
