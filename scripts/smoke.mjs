import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { randomBytes, createHmac, createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'node:net'
import assert from 'node:assert/strict'
import { chromeArgs, chromeExecutable } from './pilot-lib.mjs'
const tmp = await mkdtemp(join(tmpdir(), 'execution-test-'))
const reservation = createServer().listen(0, '127.0.0.1')
await once(reservation, 'listening')
const port = String(reservation.address().port)
await new Promise((resolve) => reservation.close(resolve))
const url = 'http://127.0.0.1:' + port
const secret = () => randomBytes(32).toString('hex')
const env = {
  ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
  HOST: '127.0.0.1',
  PORT: port,
  PUBLIC_URL: url,
  ENVIRONMENT: 'development',
  DATA_DIR: tmp,
  INBOUND_EMAIL_SECRET: secret(),
  ADMIN_TOKEN: secret(),
  CREDENTIALS_KEY: secret(),
  MCP_TOKEN: secret(),
}
let browser, child
async function start() {
  child = spawn(process.execPath, ['build/server.mjs'], {
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  await Promise.race([
    once(child.stdout, 'data'),
    once(child, 'exit').then(() => {
      throw Error('VM exited')
    }),
  ])
  assert.equal((await fetch(url + '/api/health')).status, 200)
}
async function stop() {
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill()
    await once(child, 'exit')
  }
}
try {
  const setup = (...args) =>
    spawnSync(process.execPath, [resolve('scripts/setup.mjs'), ...args], { cwd: tmp, env, windowsHide: true })
  assert.equal(setup('https://crm.example.org').status, 0)
  const original = await readFile(join(tmp, '.env'), 'utf8')
  assert.ok(original.includes('PUBLIC_URL=https://crm.example.org'))
  assert.equal(setup().status, 1)
  assert.ok(original === (await readFile(join(tmp, '.env'), 'utf8')))
  assert.equal(setup('--worker').status, 0)
  await start()
  await mkdir('test-results', { recursive: true })
  const { chromium } = await import('playwright-core')
  browser = await chromium.launch({ executablePath: chromeExecutable(), headless: true, args: chromeArgs })
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
  const localOrigin = new URL(url).origin
  await page.route(
    (target) =>
      !['about:', 'data:', 'blob:', 'file:'].includes(target.protocol) && target.origin !== localOrigin,
    (route) => route.abort('blockedbyclient'),
  )
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  page.on('response', (r) => {
    if (r.status() >= 400 && r.status() !== 401) errors.push(r.status() + ' ' + r.url())
  })
  page.setDefaultTimeout(4500)
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  const fill = (name, text) => page.getByLabel(name, { exact: true }).fill(text)
  const shot = async (name) => {
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: 'test-results/' + name + '.png' })
  }
  await page.goto(url)
  await page.getByText('Welcome back').waitFor()
  // Password creation rules must not block existing accounts at login.
  assert.equal(await page.getByLabel('Password').getAttribute('minlength'), null)
  await shot('login')
  await click('Explore with sample data')
  await page.locator('.welcome').waitFor()
  await shot('overview')
  await page
    .getByRole('button', { name: /^Inbox/ })
    .first()
    .click()
  await shot('inbox')
  await click('Texts')
  await page.getByRole('heading', { name: 'Text message' }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Reply', exact: true }).count(), 0)
  await click('Email')
  assert.equal(await page.locator('.work-inbox-row').count(), 3)
  await click('All messages')
  assert.equal(await page.locator('.work-inbox-row').count(), 4)
  await click('Connect accounts')
  await page.getByRole('button', { name: /^Twilio/ }).click()
  await page.getByRole('dialog').getByText('Twilio', { exact: true }).first().waitFor()
  await click('Close')
  await click('Pipeline')
  await shot('pipeline')
  await page.setViewportSize({ width: 390, height: 844 })
  for (const section of ['Overview', 'Pipeline', 'Contacts', 'Workflows', 'Payments', 'Settings']) {
    await click('Open navigation')
    await click(section)
    if (section === 'Settings') await click('Integrations')
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      section + ' mobile overflow',
    )
    if (section === 'Overview') await shot('mobile')
  }
  await page.setViewportSize({ width: 1440, height: 920 })
  await click('Sample workspace')
  await click('Exit sample workspace')
  await click('Admin sign in')
  await fill('Admin token', env.ADMIN_TOKEN)
  await click('Sign in')
  await page.getByText('Use my AI agent').click()
  const response = await fetch(url + '/mcp', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env.MCP_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'propose_onboarding',
        arguments: { company: 'Test Collective', pipeline: 'Consulting', stages: ['Lead', 'Offer', 'Won'] },
      },
    }),
  })
  assert.match(await response.text(), /pending_review/)
  await click('Check for proposal')
  await click('Review proposal')
  await fill('Your name', 'Alex Rivera')
  await fill('Your work email', 'alex@example.org')
  await click('Create workspace')
  await click('Contacts')
  await click('New contact')
  await fill('Full name', 'Jamie Cruz')
  await click('Create contact')
  await page.getByText('Jamie Cruz').first().waitFor()
  await click('Pipeline')
  await click('New deal')
  await fill('Deal name', 'Web project')
  await fill('Value (USD)', '16600')
  await page.locator('dialog select').first().selectOption({ label: 'Jamie Cruz' })
  await click('Create deal')
  await page.getByText('Web project').first().waitFor()
  await click('More pages')
  await click('Settings')
  await click('Integrations')
  await page.getByText('Gmail OAuth').click()
  await fill('Client ID', 'test-client-id')
  await fill('Client secret', 'dummy-client-secret')
  await click('Save credentials')
  await page.getByText('Authorize Gmail').waitFor()
  const result = await page.request.post(url + '/api/providers/google/connect', { data: {} })
  const oauth = new URL((await result.json()).url)
  assert.equal(oauth.searchParams.get('scope'), 'https://www.googleapis.com/auth/gmail.send')
  assert.equal(oauth.searchParams.get('redirect_uri'), url + '/api/providers/google/callback')
  assert.ok(oauth.searchParams.has('code_challenge'))
  assert.equal(
    (await page.request.get(url + '/api/providers/google/callback?state=rejected&code=x')).status(),
    400,
  )
  await stop()
  await start()
  await page.goto(url)
  await page.getByText('$16,600').first().waitFor()
  const status = await (await page.request.get(url + '/api/providers/status')).json()
  assert.equal(status.client, true)
  assert.doesNotMatch(JSON.stringify(status), /dummy-client-secret/)
  const snapshot = await (await page.request.get(url + '/api/workspace')).json()
  const id = crypto.randomUUID()
  snapshot.workspace.members.push({
    id,
    name: 'Jordan',
    email: 'jordan@example.org',
    role: 'member',
    quotaGB: 1,
    access: ['Inbox', 'Calendar', 'Files'],
    active: true,
  })
  assert.ok((await page.request.put(url + '/api/workspace', { data: snapshot })).ok())
  const invite = await (await page.request.post(url + '/api/invites', { data: { memberId: id } })).json()
  const member = await browser.newPage({ viewport: { width: 390, height: 844 } })
  await member.route(
    (target) =>
      !['about:', 'data:', 'blob:', 'file:'].includes(target.protocol) && target.origin !== localOrigin,
    (route) => route.abort('blockedbyclient'),
  )
  member.setDefaultTimeout(4500)
  await member.goto(url + '/#invite=' + invite.token)
  assert.equal(await member.getByLabel('Passphrase').getAttribute('minlength'), '16')
  await member.getByLabel('Passphrase').fill('a-long-test-passphrase')
  await member.getByText('Accept invitation').click()
  await member.locator('.welcome').waitFor()
  assert.equal((await member.request.get(url + '/api/providers/status')).status(), 403)
  assert.equal((await (await member.request.get(url + '/api/workspace')).json()).workspace.contacts.length, 0)
  const mail = Buffer.from('Subject: Next steps\r\nContent-Type: text/plain\r\n\r\nThe first delivery.')
  const timestamp = String(Date.now())
  const metadata = Buffer.from(
    JSON.stringify({
      recipient: 'jordan@example.org',
      sender: 'ada@example.org',
      subject: 'Next steps',
      contentType: 'text/plain',
      transferEncoding: '',
    }),
  ).toString('base64url')
  const hash = createHash('sha256').update(mail).digest('hex')
  const signature = createHmac('sha256', env.INBOUND_EMAIL_SECRET)
    .update(['execution-mail-v1', timestamp, metadata, hash].join('\n'))
    .digest('hex')
  const headers = {
    'X-Execution-Email-Metadata': metadata,
    'X-Execution-Email-Timestamp': timestamp,
    'X-Execution-Email-Digest': hash,
    'X-Execution-Email-Signature': signature,
  }
  assert.equal((await fetch(url + '/api/inbound', { method: 'POST', body: mail, headers })).status, 204)
  await member.goto(url + '/#Inbox')
  await member.reload()
  await member.getByText('Mark read', { exact: true }).click()
  await member.getByText('Mark unread', { exact: true }).waitFor()
  const first = (await (await member.request.get(url + '/api/mail')).json()).messages[0]
  assert.equal(first.read, true)
  assert.equal((await page.request.get(url + '/api/files/' + first.fileIds[0])).status(), 404)
  assert.equal((await member.request.get(url + '/api/files/' + first.fileIds[0])).status(), 200)
  assert.equal((await member.request.post(url + '/api/mail/send', { data: {} })).status(), 503)
  assert.deepEqual(errors, [])
  console.log(
    'Passed desktop and mobile sample, admin, agent setup, contact, deal, OAuth initiation, credential storage, VM restart, scoped invitation and private mail.',
  )
} catch (e) {
  throw e
} finally {
  await browser?.close()
  await stop()
  await rm(tmp, { recursive: true, force: true })
}
