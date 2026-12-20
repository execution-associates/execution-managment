// Rehearse the actual stack on an isolated local stage. No account, profile or deployed state.
import assert from 'node:assert/strict'
import { randomBytes, createHmac } from 'node:crypto'
import { startHost } from '../e2e/host.mjs'
import { runCloudJourney } from '../build/journey.mjs'

const secret = () => randomBytes(32).toString('hex')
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

const host = await startHost({ MCP_SCOPES: 'contacts:read', STRIPE_WEBHOOK_SECRET: stripeSecret })
const { url: origin, stage } = host
try {
  await runCloudJourney({
    ...host,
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
  await host.stop()
}
