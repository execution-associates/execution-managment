import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import { navigateTo, startPilot } from './pilot-lib.mjs'

const { page, admin, url, env, tick, stop } = await startPilot(
  { ADMIN_EMAIL: 'owner@example.invalid', AUTOMATION_SEND_ENABLED: 'true' },
  { manualCron: true },
)
const button = (name) => page.getByRole('button', { name, exact: true })
const dialog = page.getByRole('dialog')
const errors = []
const calls = []
const health = ['integrations', 'providers/status', 'assistant', 'assistant/client', 'voice']
const dashboardReads = new Set([...health, 'outbox', 'mail'])
page.on('pageerror', (error) => errors.push(error.message))
page.on('request', (request) => {
  const { pathname } = new URL(request.url())
  // The shell still requests its unread count even when the preview is hidden.
  if (pathname.startsWith('/api/') && dashboardReads.has(pathname.slice(5)))
    calls.push(request.method() + ' ' + pathname.slice(5))
})
function expectReads(...paths) {
  assert.deepEqual(calls.sort(), paths.map((path) => 'GET ' + path).sort())
  calls.length = 0
}
const request = (path, options = {}) =>
  page.request.fetch(url + '/api/' + path, { ...options, failOnStatusCode: true })
const get = async (path) => (await request(path)).json()
const post = (path, data) => request(path, { method: 'POST', data })

async function seedWorkspace() {
  const { memberId, revision, workspace } = await get('workspace')
  workspace.members.push({
    id: 'teammate',
    name: 'Lee Pilot',
    email: 'lee@example.invalid',
    role: 'member',
    access: ['Projects'],
    quotaGB: 1,
    active: true,
  })
  workspace.pipelines = [{ id: 'sales', name: 'Sales' }]
  workspace.stages = [
    { id: 'proposals', name: 'Proposals', pipelineId: 'sales', outcome: 'open', color: '#008080' },
    { id: 'won', name: 'Won', pipelineId: 'sales', outcome: 'won', color: '#008000' },
  ]
  workspace.contacts = Array.from({ length: 1120 }, (_, i) => ({
    id: 'contact-' + i,
    name: 'Pilot ' + i,
    email: `pilot${i}@example.invalid`,
    company: '',
    phone: '',
    notes: '',
    emailConsent: true,
    smsConsent: false,
  }))
  const updatedAt = new Date().toISOString()
  workspace.deals = Array.from({ length: 1020 }, (_, i) => ({
    id: 'deal-' + i,
    title: 'Proposal ' + i,
    stageId: 'proposals',
    contactId: '',
    ownerId: memberId,
    value: i === 0 ? 1305 : 90,
    updatedAt,
    notes: '',
  }))
  workspace.deals.push({
    id: 'closed',
    title: 'Signed renewal',
    stageId: 'won',
    contactId: workspace.contacts.at(-1).id,
    ownerId: memberId,
    value: 50000,
    updatedAt,
    notes: '',
  })
  await request('workspace', { method: 'PUT', data: { workspace, revision } })

  // Reload the bounded preview before enabling a workflow. Only the new project should trigger it.
  const snapshot = await get('workspace')
  assert.ok(snapshot.workspace.contacts.length < snapshot.contactCount)
  assert.ok(snapshot.workspace.deals.length < snapshot.dealTotals.proposals.count)
  snapshot.workspace.projects.push({
    id: 'renewals',
    name: 'Renewals',
    ownerId: memberId,
    description: '',
    due: '',
    dealId: 'closed',
  })
  snapshot.workspace.tasks.push({
    id: 'late',
    title: 'Follow up',
    projectId: 'renewals',
    assigneeId: memberId,
    due: '2020-01-03',
    done: false,
    milestone: false,
  })
  // No Gmail account or app password: dispatch fails locally, before any provider request.
  snapshot.workspace.rules.push({
    id: 'welcome',
    name: 'Private project welcome',
    trigger: 'project.created',
    channel: 'email',
    provider: 'gmail',
    enabled: true,
    delayMinutes: 0,
    stageId: '',
    subject: 'SENSITIVE subject',
    body: 'Welcome to {{project.name}}.',
  })
  await request('workspace', { method: 'PUT', data: snapshot })
  await post('providers/configure', {
    provider: 'google',
    GOOGLE_CLIENT_ID: 'pilot-client',
    GOOGLE_CLIENT_SECRET: 'SENSITIVE-client-secret',
  })
  await post('providers/configure', {
    provider: 'resend',
    RESEND_API_KEY: 'SENSITIVE-resend',
    RESEND_FROM: 'pilot@example.invalid',
  })
  await post('assistant/connection', {
    provider: 'openrouter',
    key: 'SENSITIVE-key',
    model: 'SENSITIVE-model',
  })
  await post('voice', {
    action: 'save',
    provider: 'vonage',
    account: 'SENSITIVE',
    secret: 'synthetic-signing-key',
    number: '+12025550101',
    transfer: '+12025550102',
    daily: 5,
  })
  const { key } = await (await post('assistant/client', { action: 'begin', client: 'codex' })).json()
  await request('studio-runner', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key },
    data: { action: 'connect', client: 'codex' },
  })
  await tick(130_000) // Let the paired client's heartbeat expire and dispatch the queued delivery.
  const { items } = await get('outbox')
  assert.deepEqual(
    items.map(({ status, subject }) => [status, subject]),
    [['failed', 'SENSITIVE subject']],
  )
}

async function deliverMail() {
  const subject = 'Renewal question'
  const data = Buffer.from(`Subject: ${subject}\r\nContent-Type: text/plain\r\n\r\nWhen can we meet?`)
  const metadata = Buffer.from(
    JSON.stringify({
      recipient: env.ADMIN_EMAIL,
      sender: 'customer@example.invalid',
      subject,
      contentType: 'text/plain',
      transferEncoding: '',
    }),
  ).toString('base64url')
  const timestamp = String(Date.now())
  const hash = createHash('sha256').update(data).digest('hex')
  const signature = createHmac('sha256', env.INBOUND_EMAIL_SECRET)
    .update(['execution-mail-v1', timestamp, metadata, hash].join('\n'))
    .digest('hex')
  const response = await page.request.post(url + '/api/inbound', {
    data,
    headers: {
      'X-Execution-Email-Metadata': metadata,
      'X-Execution-Email-Timestamp': timestamp,
      'X-Execution-Email-Digest': hash,
      'X-Execution-Email-Signature': signature,
    },
  })
  assert.equal(response.status(), 204)
}

async function checkWidths() {
  for (const width of [1440, 1321, 1301, 1281, 1200, 1161, 1024, 1001, 780, 390, 360, 320]) {
    await page.setViewportSize({ width, height: 800 })
    await page.waitForFunction(
      (small) => Boolean(document.querySelector('.mobile-menu')) === small,
      width <= 1000,
    )
    const span = await page.evaluate(() =>
      Math.max(
        document.documentElement.scrollWidth,
        document.querySelector('.top-actions').getBoundingClientRect().right,
      ),
    )
    assert.ok(span <= width + 1, 'Overflow at ' + width + 'px, content ' + span)
  }
  await page.setViewportSize({ width: 1440, height: 920 })
  await page.locator('.mobile-menu').waitFor({ state: 'detached' })
}

try {
  await page.emulateMedia({ colorScheme: 'light' })
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await page.getByText('No messages yet.').waitFor()
  assert.equal(await page.locator('.metric').count(), 4)
  await button('Notifications').click()
  await dialog.getByText('Nothing needs your attention right now.').waitFor()
  await button('Close').click()
  await button('Import contacts').click()
  await page.getByRole('dialog', { name: 'Import from another CRM' }).waitFor()
  await button('Close').click()
  await button('Dismiss checklist').click()
  await page.reload()
  await button('Customize dashboard').click()
  assert.equal(await dialog.getByLabel('Getting started checklist').isChecked(), false)
  await button('Restore defaults').click()
  await button('Save layout').click()
  await button('Dismiss checklist').waitFor()

  await deliverMail()
  await seedWorkspace()
  await page.reload()
  await page.locator('.overview-message').getByText('Renewal question').waitFor()
  await page.locator('.dashboard-bell i').waitFor()
  assert.equal(await page.locator('.metrics strong').first().textContent(), '$93,015')
  assert.match(await page.locator('.metric').first().textContent(), /1020 open deals/)
  assert.equal(await page.locator('.stage-line b').innerText(), '$93,015')
  assert.equal(await page.locator('.task-overdue').textContent(), 'Overdue · 2020-01-03')
  await button('Dismiss checklist').click()
  await button('Customize dashboard').click()
  await dialog.getByLabel('Payments received', { exact: true }).uncheck()
  await dialog.getByLabel('Contacts', { exact: true }).check()
  await button('Move Contacts up').click()
  await dialog.getByLabel('Inbox', { exact: true }).uncheck()
  await button('Save layout').click()
  calls.length = 0
  await page.reload()
  await page.locator('nav .unread').filter({ hasText: /^1$/ }).waitFor()
  assert.equal(await page.locator('.metric strong').nth(2).textContent(), '1,120')
  assert.equal(await button('Dismiss checklist').count(), 0)
  assert.equal(await page.locator('.overview-message').count(), 0)
  expectReads()

  await button('Notifications').click()
  await dialog.getByText('1 workflow delivery failed').waitFor()
  await dialog.getByText('1 unread message', { exact: true }).waitFor()
  await dialog.getByText('Your CLI is offline').waitFor()
  await dialog.getByText('Gmail app password setup needed').waitFor()
  assert.doesNotMatch(
    await dialog.innerText(),
    /SENSITIVE|Private project welcome|@example.invalid|Worker configuration/,
  )
  assert.equal((await get('mail/count')).unread, 1)
  expectReads(...health, 'outbox')
  await dialog.getByText('1 workflow delivery failed').click()
  await page.getByRole('heading', { name: 'Delivery log' }).waitFor()
  const row = page.getByRole('row').filter({ hasText: 'Private project welcome' })
  await row.getByText('Failed', { exact: true }).waitFor()
  await row.getByText('SENSITIVE subject').waitFor()
  await navigateTo(page, 'Overview')
  await button('Integration health').waitFor()
  calls.length = 0
  await button('Integration health').click()
  const status = (name, state) =>
    dialog.getByRole('button', { name: new RegExp(`^${name}.*${state}$`) }).waitFor()
  await status('Gmail OAuth', 'Authorize')
  await status('Resend', 'Configured')
  await status('AI API', 'Configured')
  await status('CLI pairing', 'Offline')
  await status('Phone support', 'Paused')
  assert.doesNotMatch(await dialog.innerText(), /SENSITIVE|1202555010/)
  expectReads(...health)

  await page.route(url + '/api/voice', (route) => route.abort('failed'), { times: 1 })
  await button('Refresh checks').click()
  await status('Phone support', 'Unavailable')
  await dialog
    .getByRole('alert')
    .filter({ hasText: /Some integration settings are unavailable/ })
    .waitFor()
  await status('Resend', 'Configured')
  expectReads(...health)
  await button('Refresh checks').click()
  await status('Phone support', 'Paused')
  assert.equal(await dialog.getByRole('alert').count(), 0)
  expectReads(...health)
  await dialog.getByText('Resend', { exact: true }).click()
  await page.getByRole('dialog', { name: 'Resend' }).locator('input[name="RESEND_API_KEY"]').waitFor()
  await button('Close').click()
  await navigateTo(page, 'Overview')
  await button('Customize dashboard').waitFor()
  await checkWidths()
  await button('Switch to After Hours (dark)').click()
  await page.locator('.overview-queue').waitFor()
  assert.equal(await button('Messages').count(), 0)
  await button('Customize dashboard').click()
  await button('Restore defaults').click()
  await button('Save layout').click()
  await button('Messages').click()
  await page.locator('.overview-message').getByText('Renewal question').waitFor()
  await button('Tasks').click()
  await button('Complete Follow up').waitFor()
  assert.equal(await page.locator('.overview-message').count(), 0)
  await button('Notifications').click()
  await dialog.getByText('Follow up', { exact: true }).click()
  await page.locator('.work-task[data-search-destination]').getByText('Follow up', { exact: true }).waitFor()
  await navigateTo(page, 'Overview')
  await button('Complete Follow up').click()
  await page.getByText('Task completed', { exact: true }).waitFor()
  assert.equal((await get('workspace')).workspace.tasks[0].done, true)
  await button('Notifications').click()
  await dialog.getByText('1 workflow delivery failed').waitFor()
  assert.equal(await dialog.getByText('Follow up', { exact: true }).count(), 0)
  await button('Close').click()

  await button('Switch to Pacific (light)').click()
  await page.getByRole('heading', { name: 'My tasks' }).waitFor()
  const { token } = await (await post('invites', { memberId: 'teammate' })).json()
  await page.locator('.account').click()
  await button('Sign out').click()
  await button('Explore with sample data').waitFor()
  calls.length = 0
  await button('Explore with sample data').click()
  await button('Integration health').waitFor()
  await checkWidths()
  await button('Integration health').click()
  await dialog.getByText(/Sample workspace.*disabled/).waitFor()
  assert.equal(await button('Refresh checks').count(), 0)
  await button('Close').click()
  await page.locator('.account').click()
  await button('Exit sample workspace').click()
  await button('Explore with sample data').waitFor()
  expectReads()

  await page.goto(url + '/?login#invite=' + token)
  await page.getByLabel('Passphrase').fill('synthetic-dashboard-passphrase')
  await button('Accept invitation').click()
  await button('Customize dashboard').waitFor()
  assert.equal(await button('Integration health').count(), 0)
  assert.deepEqual(await page.locator('.metrics strong').allTextContents(), ['0', '0'])
  await button('Notifications').click()
  await dialog.getByText('Nothing needs your attention right now.').waitFor()
  assert.doesNotMatch(await dialog.innerText(), /unread|workflow delivery|SENSITIVE/)
  expectReads()
  assert.equal((await page.request.get(url + '/api/outbox')).status(), 403)
  assert.deepEqual(errors, [])
  console.log(
    'Dashboard passed: paged totals, layout, alerts, health and recovery, navigation, permissions and responsive widths.',
  )
} finally {
  await stop()
}
