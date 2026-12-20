import assert from 'node:assert/strict'
import { navigateTo, startPilot } from './pilot-lib.mjs'
const { page, url, admin, stop, browser } = await startPilot(
  {},
  {
    publicPage: true,
    async fetch(target) {
      assert.equal(target, 'https://owned.example.org/')
      return new Response(
        '<title>Bright Valley</title><h1>Public website</h1><p>Studio rental</p><img src="https://untrusted.example.org/img"><script>window.unsafe=true</script><h2>Visits</h2><p>Tour the studios</p><form><input value="customer"></form>',
        {
          headers: { 'Content-Type': 'text/html' },
        },
      )
    },
  },
)
const button = (name) => page.getByRole('button', { name, exact: true })
const click = (name) => button(name).click()
const snapshot = async () => (await (await page.request.get(url + '/api/workspace')).json()).workspace
const errors = []
const grab = async (name) => {
  if (process.env.CRM_PILOT_SCREENSHOTS)
    await page.screenshot({ path: 'test-results/modules-' + name + '.png' })
}
page.on('pageerror', (e) => errors.push(e.message))
try {
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.welcome').waitFor()
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          window.pilotCopy = text
        },
      },
    }),
  )
  await click('Website builder')
  await click('Bring my site')
  await page.getByLabel('Current website').fill('owned.example.org')
  await click('Copy migration prompt')
  assert.match(await page.evaluate(() => window.pilotCopy), /https:\/\/owned.example.org/)
  let loads = 0
  await page.route('https://untrusted.example.org/**', (route) => {
    loads++
    return route.abort()
  })
  await click('Read my website')
  await button('Rebuild with AI').waitFor()
  await grab('migration')
  await click('Rebuild with AI')
  const message = await page.getByLabel('Message AI studio').inputValue()
  assert.match(message, /Tour the studios/)
  assert.doesNotMatch(message, /unsafe|customer|untrusted.example.org/)
  assert.equal(loads, 0)
  await click('Close')
  await click('Website builder')
  await click('Landing page')
  await page.getByLabel('Page address').fill('opening')
  await click('Draft with AI')
  await click('Prepare')
  const copy = {
    headline: 'Open studios',
    introduction: 'Tour the space',
    action: 'Book a visit',
    about: 'Bright Valley',
    sections: [{ heading: 'Getting here', body: 'Visit by train.' }],
    heroColor: '#224433',
    services: [],
  }
  await page.getByLabel('Paste the JSON answer').fill(JSON.stringify({ reply: 'Ready', website: copy }))
  await click('Review answer')
  await click('Preview website')
  await page.getByLabel('Company name').fill('Bright Valley')
  await click('Publish website')
  await page.getByRole('link', { name: 'View site' }).waitFor()
  assert.match(await (await page.request.get(url + '/landing/opening')).text(), /Visit by train/)
  assert.equal((await page.request.get(url + '/site')).status(), 404)
  await click('Close website builder')
  await navigateTo(page, 'Settings')
  await click('Diagnostics')
  await page.getByText('Stored here only').waitFor()
  assert.ok(await page.getByLabel(/Send rounded daily totals/).isDisabled())
  await click('Copy report')
  assert.doesNotMatch(
    await page.evaluate(() => window.pilotCopy),
    /Bright Valley|owned.example.org|public website/i,
  )
  await click('General')
  await click('Customer support')
  const desk = page.getByRole('dialog', { name: 'Customer support' })
  await desk.getByRole('button', { name: 'Chatbot setup' }).click()
  await desk.getByLabel('Reply engine').selectOption('manual')
  await desk.getByLabel('Chatbot name').fill('Studio help')
  await desk.getByRole('checkbox', { name: /Website/ }).check()
  await desk.getByRole('button', { name: 'Save support settings' }).click()
  await desk.getByText('Support settings saved.').waitFor()
  await desk.getByRole('button', { name: 'Conversations' }).click()
  const visitor = await browser.newPage({ viewport: { width: 390, height: 844 } })
  visitor.on('pageerror', (e) => errors.push(e.message))
  try {
    await visitor.goto(url + '/landing/opening')
    const chatLink = visitor.locator('a[href$="/support"]').first()
    await chatLink.waitFor({ timeout: 6000 })
    assert.equal(await chatLink.evaluate((a) => a.href), url + '/support')
    await visitor.goto(url + '/support')
    await visitor.getByRole('heading', { name: 'Studio help' }).waitFor({ timeout: 6000 })
    const send = async (text) => {
      await visitor.getByLabel('Message', { exact: true }).fill(text)
      await visitor.getByRole('button', { name: 'Send', exact: true }).click()
      await visitor.locator('section p.user').filter({ hasText: text }).waitFor({ timeout: 6000 })
    }
    await send('When can I visit the studios?')
    await send('human')
    await visitor.getByText('The team is handling this chat.').waitFor({ timeout: 6000 })
    const history = desk.getByRole('log')
    await history.getByText('human', { exact: true }).waitFor({ timeout: 22000 })
    await history.getByText('When can I visit the studios?', { exact: true }).waitFor()
    const reply = 'We can show you around on Friday.'
    await desk.getByLabel('Reply to customer').fill(reply)
    await desk.getByRole('button', { name: 'Send reply' }).click()
    await visitor.locator('section p.agent').filter({ hasText: reply }).waitFor({ timeout: 14000 })
    await grab('support')
    const [fresh] = await Promise.all([
      visitor.waitForResponse(url + '/support/chat', { timeout: 6000 }),
      visitor.getByRole('button', { name: 'New chat' }).click(),
    ])
    assert.deepEqual((await fresh.json()).messages, [])
    await visitor.getByText('How can we help?', { exact: true }).waitFor({ timeout: 6000 })
    assert.equal(await visitor.locator('section p').count(), 0)
  } finally {
    await visitor.close()
  }
  await desk.getByRole('button', { name: 'Close', exact: true }).click()
  console.log('Passed public website chat, handoff, administrator reply and fresh visitor session.')
  await click('Module marketplace')
  await page.getByText('Home services', { exact: true }).waitFor()
  await grab('market')
  await page.getByText('Home services', { exact: true }).click()
  await click('Add starter kit')
  await page.getByText(/Added. Edit your stages/).waitFor()
  let workspace = await snapshot()
  assert.equal(workspace.stages.length, 6)
  assert.equal(workspace.rules[0].enabled, false)
  await click('All modules')
  await page.getByText('Workflow designer', { exact: true }).click()
  await click('Open visual designer')
  await page.getByLabel('Flow name').fill('Qualified leads')
  await page.locator('.wd-palette-item').first().dragTo(page.locator('.wd-drop-empty').first())
  await page.locator('.wd-branch .wd-steps [draggable="true"]').first().waitFor()
  await click('Add branch')
  await page.locator('.wd-add').last().getByRole('button', { name: 'SMS', exact: true }).click()
  await page.locator('.wd-add').first().getByRole('button', { name: 'Team chat', exact: true }).click()
  await click('Move step 2 up')
  await grab('designer')
  await click('Test run')
  await click('Run dry preview')
  await page.locator('.wd-step-preview').first().waitFor()
  await page.setViewportSize({ width: 375, height: 812 })
  await grab('mobile')
  for (const summary of await page.locator('.wd-step-summary').all()) {
    assert.ok(
      await summary.evaluate((el) => el.scrollWidth <= el.clientWidth + 2),
      'Step summary fits the mobile card',
    )
  }
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2))
  await click('Save flow')
  await page.getByRole('heading', { name: 'Flows', exact: true }).waitFor()
  workspace = await snapshot()
  assert.equal(workspace.rules.length, 4)
  assert.ok(workspace.rules.every((r) => !r.enabled))
  assert.deepEqual(errors, [])
  console.log(
    'Passed URL migration with synthetic HTML, AI landing page, diagnostics privacy, industry kit, visual workflow drag, branches, previews and paused save.',
  )
} finally {
  await stop()
}
