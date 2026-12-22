import assert from 'node:assert/strict'
import { navigateTo, startPilot } from './pilot-lib.mjs'

const { url, browser, page, admin, stop } = await startPilot({ MCP_TOKEN: '' })
const button = (p, name) => p.getByRole('button', { name, exact: true })
const box = (p, name) => p.getByRole('checkbox', { name, exact: true })
const errors = []
const watch = (p) => p.on('pageerror', (e) => errors.push(e.message))
watch(page)
try {
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await navigateTo(page, 'Team')
  await button(page, 'Add member').click()
  const add = page.getByRole('dialog', { name: 'Add team member' })
  await add.getByLabel('Full name').fill('Demo trainer')
  await add.getByLabel('Email', { exact: true }).fill('trainer@example.org')
  assert(await box(add, 'Onboard teammates').isDisabled())
  await box(add, 'Pair a personal CLI').check()
  await box(add, 'Onboard teammates').check()
  await box(add, 'Set up email automations').check()
  assert(await box(add, 'Enable own email drafts').isDisabled())
  await box(add, 'Workflows').check()
  await box(add, 'Enable own email drafts').check()
  await button(add, 'Add member and create invite').click()
  const link = await page.getByLabel('Invite link').inputValue()
  await button(page, 'Done').click()
  const tab = await browser.newPage({ viewport: { width: 390, height: 844 } })
  tab.setDefaultTimeout(10000)
  watch(tab)
  await tab.goto(link)
  await tab.getByLabel('Passphrase').fill('synthetic-access-check')
  await button(tab, 'Accept invitation').click()
  await tab.locator('.welcome').waitFor()
  const open = async () => {
    await button(tab, 'Open AI studio').click()
    await tab.getByRole('dialog', { name: 'AI studio' }).waitFor()
  }
  await open()
  assert.deepEqual(await tab.locator('.studio select option').allTextContents(), ['Codex CLI', 'Claude Code'])
  assert.equal(await button(tab, 'Manage connection').count(), 0)
  assert.equal(await button(tab, 'Website builder').count(), 0)
  await button(tab, 'Get pairing code').click()
  await tab.getByText('Reveal for manual copy').click()
  const key = await tab.locator('.cli-setup details code').innerText()
  const runner = (token, action, data = {}) =>
    tab.request.post(url + '/api/studio-runner', {
      headers: { Authorization: 'Bearer ' + token },
      data: { action, client: 'codex', ...data },
    })
  const { grant } = await (await runner(key, 'connect')).json()
  async function propose(question, proposal) {
    const field = tab.getByLabel('Message AI studio')
    await field.fill(question)
    const sent = tab.waitForResponse(
      (r) => r.url().endsWith('/api/assistant/live') && r.request().postDataJSON()?.action === 'ask',
    )
    await button(tab, 'Send').click()
    assert.equal((await sent).status(), 200)
    const job = await (await runner(grant, 'next')).json()
    assert.equal(job.question, question)
    assert(!job.format.includes('offboard'))
    const response = await runner(grant, 'reply', {
      turnId: job.turnId,
      answer: JSON.stringify({ reply: 'Review before saving.', ...proposal }),
    })
    assert.equal(response.status(), 200)
    await tab.getByText('Review proposed changes').waitFor()
    assert(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
  }
  await propose('Invite a new teammate', {
    team: { type: 'onboard', name: 'Pilot guest', email: 'guest@example.org' },
  })
  await button(tab, 'Create member and invite').click()
  await button(tab, 'Copy private invite').waitFor()
  await propose('Write a welcome email', {
    rules: [
      {
        name: 'Pilot welcome',
        provider: 'cloudflare',
        channel: 'email',
        trigger: 'contact.created',
        subject: 'Welcome',
        body: 'Hello',
        delayMinutes: 0,
      },
    ],
  })
  await button(tab, 'Save paused drafts').click()
  await tab.getByText(/Drafts saved paused/).waitFor()
  await button(tab, 'Close').click()
  await navigateTo(tab, 'Workflows')
  await tab.getByText('Review & enable', { exact: true }).click()
  await button(tab, 'Enable email automation').click()
  await tab.getByText('Review & pause', { exact: true }).waitFor()
  await button(tab, 'Pause email automation').click()
  await tab.getByText('Review & enable', { exact: true }).waitFor()
  await page.reload()
  await navigateTo(page, 'Team')
  await button(page, 'Edit Demo trainer').click()
  const edit = page.getByRole('dialog', { name: 'Edit member' })
  assert(await box(edit, 'Onboard teammates').isChecked())
  await box(edit, 'Pair a personal CLI').uncheck()
  assert(!(await box(edit, 'Onboard teammates').isChecked()))
  await button(edit, 'Save changes').click()
  await edit.waitFor({ state: 'hidden' })
  assert.equal((await runner(grant, 'next')).status(), 401)
  await tab.reload()
  await tab.locator('.shell').waitFor()
  assert.equal(await button(tab, 'Open AI studio').count(), 0)
  await button(page, 'MCP access').click()
  const dialog = page.getByRole('dialog', { name: 'MCP access' })
  const id = await dialog.locator('option').filter({ hasText: 'Demo trainer' }).getAttribute('value')
  await dialog.getByLabel('Team member').selectOption(id)
  const grantTeam = dialog.getByRole('checkbox', { name: /Active teammate names/ })
  await dialog.getByText(/Member · Following role/).waitFor()
  await button(dialog, 'Clear all').click()
  await grantTeam.check()
  await button(dialog, 'Save permissions').click()
  await dialog.getByText(/Permissions saved/).waitFor()
  await tab.getByRole('button', { name: /Profile and appearance/ }).click()
  await button(tab, 'Personal MCP').click()
  await tab.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value) => {
          window.connectionPrompt = value
        },
      },
      configurable: true,
    }),
  )
  await button(tab, 'Create personal key').click()
  const bearer = await tab.getByLabel('Personal bearer token').inputValue()
  await tab.getByRole('combobox', { name: 'Assistant' }).selectOption('codex')
  await button(tab, 'Copy connection instructions').click()
  const instructions = await tab.evaluate(() => window.connectionPrompt)
  assert(
    instructions.includes(url + '/mcp') &&
      instructions.includes('request_secret') &&
      !instructions.includes(bearer),
  )
  await button(tab, 'Check key').click()
  await tab.getByText(/Key verified · 1 tool/).waitFor()
  await button(tab, 'Close').click()
  await tab.getByRole('button', { name: /Profile and appearance/ }).click()
  await button(tab, 'Personal MCP').click()
  const existing = tab.getByLabel('Check an existing personal key')
  assert.equal(await existing.getAttribute('type'), 'password')
  await existing.fill(bearer)
  await button(tab, 'Check key').click()
  await tab.getByText(/Key verified · 1 tool/).waitFor()
  assert.equal(await existing.inputValue(), '')
  const wrongProfile = await tab.request.post(url + '/mcp', {
    headers: { Authorization: 'Bearer ' + bearer, 'X-CRM-Profile-Version': 'another-profile' },
    data: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
  })
  assert.equal(wrongProfile.status(), 401)
  const tools = () =>
    tab.request.post(url + '/mcp', {
      headers: { Authorization: 'Bearer ' + bearer },
      data: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    })
  assert.deepEqual(
    (await (await tools()).json()).result.tools.map((t) => t.name),
    ['list_team'],
  )
  assert(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
  await button(dialog, 'Close').click()
  await button(page, 'MCP access').click()
  await dialog.getByLabel('Team member').selectOption(id)
  await dialog.getByText('Active key', { exact: true }).waitFor()
  await button(dialog, 'Clear all').click()
  await button(dialog, 'Save permissions').click()
  await dialog.getByText(/Permissions saved/).waitFor()
  assert.equal((await tools()).status(), 401)
  await existing.fill(bearer)
  await button(tab, 'Check key').click()
  await tab.getByText(/does not match your current profile/).waitFor()
  assert.equal(await existing.inputValue(), '')
  await button(dialog, 'Follow role').click({ trial: true })
  page.once('dialog', (d) => d.accept())
  await button(dialog, 'Follow role').click()
  await dialog.getByText(/Member · Following role/).waitFor()
  await button(dialog, 'Close').click()
  await page.setViewportSize({ width: 390, height: 844 })
  await button(page, 'Roles').click()
  await button(page, 'New role').click()
  const role = page.getByRole('dialog', { name: 'New role' })
  await role.getByLabel('Role name', { exact: true }).fill('Booking coordinator')
  await button(role, 'Clear tools').click()
  await role.getByRole('checkbox', { name: /Your events and shared events/ }).check()
  assert(await role.getByRole('checkbox', { name: /Workspace reporting totals/ }).isDisabled())
  assert(await role.evaluate((d) => d.scrollWidth <= d.clientWidth + 1))
  await button(role, 'Save role').click()
  const roles = page.getByRole('dialog', { name: 'Roles' })
  await roles.getByText('Booking coordinator', { exact: true }).waitFor()
  await button(roles, 'Close').click()
  await button(page, 'Edit Demo trainer').click()
  await edit.getByLabel('Role', { exact: true }).selectOption({ label: 'Booking coordinator' })
  await button(edit, 'Save changes').click()
  await edit.waitFor({ state: 'hidden' })
  await button(page, 'MCP access').click()
  await dialog.getByLabel('Team member').selectOption(id)
  await dialog.getByText(/Booking coordinator · Following role · 1 role tool/).waitFor()
  assert(await grantTeam.isDisabled())
  await button(dialog, 'Close').click()
  await button(page, 'Roles').click()
  assert(await button(roles, 'Delete role').isDisabled())
  await button(roles, 'Edit role').click()
  const update = page.getByRole('dialog', { name: 'Edit role' })
  await update.getByRole('checkbox', { name: /Create private events/ }).check()
  page.once('dialog', (d) => d.accept())
  await button(update, 'Save role').click()
  await roles.getByText(/1 assigned · 2 MCP tools/).waitFor()
  await tab.reload()
  await tab.getByRole('button', { name: /Profile and appearance/ }).click()
  await button(tab, 'Personal MCP').click()
  await tab.getByText(/Booking coordinator · Following role · 2 role tools/).waitFor()
  await button(tab, 'Create personal key').click()
  await button(tab, 'Check key').click()
  await tab.getByText(/Key verified · 2 tools/).waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'Passed individual overrides, role inheritance, mobile custom role assignment and updates, personal MCP discovery, restricted CLI, invitations and paused email.',
  )
} finally {
  await stop()
}
