// Rehearse the actual stack on an isolated local stage. No account, profile or deployed state.
import assert from 'node:assert/strict'
import { randomBytes, createHmac } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { build } from 'esbuild'

const secret = () => randomBytes(32).toString('hex')
const stage = 'test_' + randomBytes(5).toString('hex')
const token = secret()
const mcp = secret()
const stripeSecret = secret()

async function verifyWorkspaceAndWebhook(origin, request) {
  const url = origin + '/api/workspace'
  const snapshot = async () => {
    const response = await request.get(url)
    assert.equal(response.status(), 200, 'GET workspace')
    return response.json()
  }
  const { revision, workspace } = await snapshot()
  const [deal] = workspace.deals
  assert.equal(deal.title, 'Web project')
  assert.equal(deal.value, 16600)
  assert.equal(deal.contactId, workspace.contacts[0].id)
  workspace.company = 'Updated Collective'
  const save = () => request.put(url, { data: { workspace, revision } })
  assert.equal((await save()).status(), 200)
  assert.equal((await save()).status(), 409)
  assert.equal((await snapshot()).workspace.company, workspace.company)

  const body = JSON.stringify({
    id: 'evt_local',
    type: 'checkout.session.completed',
    livemode: false,
    data: {
      object: {
        id: 'cs_test_local',
        mode: 'payment',
        payment_status: 'paid',
        currency: 'usd',
        amount_total: 2567,
        metadata: { source: 'execution-management-crm', deal_id: deal.id, contact_id: deal.contactId },
      },
    },
  })
  const time = Math.floor(Date.now() / 1000)
  const sign = (key) => createHmac('sha256', key).update(`${time}.${body}`).digest('hex')
  const deliver = (key) =>
    fetch(origin + '/api/stripe/webhook', {
      method: 'POST',
      redirect: 'error',
      body,
      headers: { 'Stripe-Signature': `t=${time},v1=${sign(key)}`, 'Content-Type': 'application/json' },
    })
  assert.equal((await deliver(secret())).status, 400)
  assert.deepEqual((await snapshot()).workspace.payments, [])
  assert.equal((await deliver(stripeSecret)).status, 200)
  assert.equal((await deliver(stripeSecret)).status, 200)
  const { payments } = (await snapshot()).workspace
  assert.equal(payments.length, 1)
  assert.equal(payments[0].dealId, deal.id)
  assert.equal(payments[0].status, 'paid')
  assert.equal(payments[0].amount, 25.67)
}

async function verifyEvents(origin, request) {
  // Alchemy's workerd entrypoint dispatches these to the production exports, outside the app router.
  const fire = (path, body) =>
    fetch(`${origin}/cdn-cgi/handler/${path}`, { method: 'POST', redirect: 'error', body })
  const cron = new URLSearchParams({ cron: '* * * * *', format: 'json' })
  const scheduled = await fire(`scheduled?${cron}`)
  assert.equal(scheduled.status, 200)
  assert.equal((await scheduled.json()).outcome, 'ok')
  const from = 'sender@example.org'
  const to = 'alex@example.org'
  const mail = [
    `From: ${from}`,
    `To: ${to}`,
    'Message-ID: <local-delivery@example.org>',
    'Subject: Local delivery',
    'Content-Type: text/plain',
    '',
    'Synthetic message.',
  ].join('\r\n')
  const email = await fire(`email?${new URLSearchParams({ from, to })}`, mail)
  assert.equal(email.status, 200, await email.text())
  const { messages } = await (await request.get(origin + '/api/mail')).json()
  const received = messages.find((item) => item.subject === 'Local delivery')
  assert.equal(received?.body, 'Synthetic message.')
  const original = await request.get(origin + '/api/files/' + received.fileIds[0])
  assert.equal(await original.text(), mail)
}

await mkdir('.alchemy', { recursive: true })
const home = await mkdtemp(resolve('.alchemy', stage + '-'))
let server, stopped
try {
  const outfile = resolve(home, 'journey.mjs')
  await build({
    entryPoints: ['e2e/journey.ts'],
    outfile,
    bundle: true,
    packages: 'external',
    platform: 'node',
    target: 'node24',
    format: 'esm',
  })
  const { runCloudJourney, reservePort } = await import(outfile)
  const port = await reservePort()
  const origin = `http://127.0.0.1:${port}`
  const envFile = resolve(home, 'worker.env')
  await writeFile(
    envFile,
    `ADMIN_TOKEN=${token}\nCREDENTIALS_KEY=${secret()}\nBETTER_AUTH_SECRET=${secret()}\nMCP_TOKEN=${mcp}\nMCP_SCOPES=contacts:read\nSTRIPE_WEBHOOK_SECRET=${stripeSecret}\n`,
    { mode: 0o600 },
  )
  server = spawn('alchemy', ['dev', '--stage', stage, '--env-file', envFile, '--no-input'], {
    detached: true,
    env: {
      PATH: process.env.PATH,
      HOME: home,
      ALCHEMY_DIR: resolve(home, 'state'),
      DEV_SERVER_HOST: '127.0.0.1',
      DEV_SERVER_PORT: port,
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  stopped = once(server, 'exit')
  const deadline = Date.now() + 90_000
  while (true) {
    const response = await fetch(origin + '/api/health', {
      redirect: 'error',
      signal: AbortSignal.timeout(2000),
    }).catch(() => null)
    if (response?.ok && (await response.json()).ok) break
    if (Date.now() >= deadline) throw Error('Local Alchemy stage did not become healthy')
    await Promise.race([
      delay(400),
      stopped.then(() => {
        throw Error('Alchemy dev exited early')
      }),
    ])
  }
  await runCloudJourney({
    url: origin,
    env: { ADMIN_TOKEN: token, MCP_TOKEN: mcp },
    async verify(request) {
      const upload = await request.post(origin + '/api/files', {
        multipart: { file: { name: 'probe.txt', mimeType: 'text/plain', buffer: Buffer.from(stage) } },
      })
      assert.equal(upload.ok(), true, `R2 upload: HTTP ${upload.status()}`)
      const { file } = await upload.json()
      const download = await request.get(origin + '/api/files/' + file.id)
      assert.equal(await download.text(), stage)
      await verifyWorkspaceAndWebhook(origin, request)
      await verifyEvents(origin, request)
    },
  })
  console.log(
    'Passed local Alchemy mobile login, D1/R2, MCP onboarding, records, grants and revocation, workspace PUT, Stripe, cron and email.',
  )
} finally {
  if (server?.pid && server.exitCode === null && server.signalCode === null) {
    process.kill(-server.pid, 'SIGTERM')
    await stopped
  }
  await rm(home, { recursive: true, force: true })
}
