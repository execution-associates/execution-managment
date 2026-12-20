import * as Fx from './effects'
import { emptyWorkspace } from '../src/model'
import { afterEach, expect, it, vi } from 'vitest'
import { createHmac } from 'node:crypto'
import {
  bridgeSupportEmail,
  bridgeSupportSms,
  deliverSupport,
  metaWebhook,
  supportChannels,
} from './support-channels'

const callback = 'https://crm.example.org/api/support/meta'
const meta = {
  META_APP_SECRET: 'mock-secret',
  META_PAGE_TOKEN: 'mock-token',
  META_VERIFY_TOKEN: 'mock-verify',
  META_PAGE_ID: '810',
}
const incoming = {
  sender: { id: '720' },
  recipient: { id: '810' },
  timestamp: Date.now(),
  message: { mid: 'mid.1', text: 'Hi' },
}
function signed(events, { secret = meta.META_APP_SECRET, page = meta.META_PAGE_ID } = {}) {
  const body = JSON.stringify({ object: 'page', entry: [{ id: page, messaging: events }] })
  const signature = createHmac('sha256', secret).update(body).digest('hex')
  return new Request(callback, {
    method: 'POST',
    body,
    headers: { 'X-Hub-Signature-256': 'sha256=' + signature },
  })
}

const mailbox = 'support@example.org'
const sender = 'user@example.net'
const phone = '+12025550123'
const customer = '+12025550456'
function setup(optedOut = false) {
  return {
    SUPPORT_INBOX_EMAIL: mailbox,
    INBOX_SEND_DOMAIN: 'example.org',
    EMAIL: { send: vi.fn(async () => ({ messageId: 'sent' })) },
    SUPPORT_SMS_ENABLED: 'true',
    TWILIO_INBOX_EMAIL: mailbox,
    TWILIO_FROM: phone,
    TWILIO_ACCOUNT_SID: 'AC' + 'a'.repeat(32),
    TWILIO_AUTH_TOKEN: 'a'.repeat(32),
    TWILIO_API_KEY_SID: 'SK' + '1'.repeat(32),
    TWILIO_API_KEY_SECRET: 'secret',
    TWILIO_MESSAGING_SERVICE_SID: 'MG' + '2'.repeat(32),
    DB: {
      async batch([state]) {
        return [{ results: [await state.first()] }, { results: [] }, { results: [] }, { results: [] }]
      },
      prepare(query) {
        return {
          bind() {
            return this
          },
          async first() {
            if (query.includes('workspace_state'))
              return {
                document: JSON.stringify({
                  ...emptyWorkspace(),
                  members: [
                    {
                      id: 'administrator',
                      name: 'Support',
                      email: mailbox,
                      role: 'admin',
                      active: true,
                      access: ['Inbox'],
                      quotaGB: 5,
                    },
                  ],
                }),
              }
            if (query.includes('automation_opt_out')) return optedOut ? { found: 1 } : null
            throw new Error('Unexpected query')
          },
        }
      },
    },
  }
}
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('requires a configured page and correct verify token to echo the challenge', async () => {
  const challenge = (token) =>
    new Request(callback + '?hub.mode=subscribe&hub.challenge=1234&hub.verify_token=' + token)
  expect(await (await Fx.run(metaWebhook(challenge('mock-verify'), meta, vi.fn()))).text()).toBe('1234')
  await expect(Fx.run(metaWebhook(challenge('bad'), meta, vi.fn()))).rejects.toMatchObject({ status: 403 })
  await expect(Fx.run(metaWebhook(challenge('mock-verify'), {}, vi.fn()))).rejects.toMatchObject({
    status: 404,
  })
  expect(supportChannels({ ...meta, META_PAGE_ID: '810/other' }).messenger).toBe(false)
})

it('authenticates raw Meta events, drops echoes, stale messages, wrong pages and duplicate IDs', async () => {
  const receive = vi.fn()
  await expect(
    Fx.run(metaWebhook(signed([incoming], { secret: 'wrong' }), meta, receive)),
  ).rejects.toMatchObject({
    status: 403,
  })
  await Fx.run(metaWebhook(signed([incoming], { page: '999' }), meta, receive))
  const events = [
    { ...incoming, recipient: { id: '999' } },
    { ...incoming, sender: { id: '810' } },
    { ...incoming, timestamp: Date.now() - 86400000 },
    { ...incoming, timestamp: Date.now() + 5 * 60000 },
    { ...incoming, message: { ...incoming.message, is_echo: true } },
    { read: { watermark: 1234 } },
    incoming,
    incoming,
  ]
  expect((await Fx.run(metaWebhook(signed(events), meta, receive))).status).toBe(200)
  expect(receive.mock.calls).toEqual([
    [
      {
        channel: 'messenger',
        sender: '720',
        externalId: 'mid.1',
        text: 'Hi',
        receivedAt: incoming.timestamp,
      },
    ],
  ])
})

it('sends Messenger responses to the configured Page only and fails closed on unclear outcomes', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ recipient_id: '720', message_id: 'sent' }))
    .mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(new Response('secret', { status: 503 }))
  vi.stubGlobal('fetch', fetcher)
  await Fx.run(deliverSupport(meta, 'messenger', '720', 'Hello'))
  const [url, init] = fetcher.mock.calls[0]
  expect(url).toBe('https://graph.facebook.com/v25.0/810/messages')
  expect(init.headers.Authorization).toBe('Bearer mock-token')
  expect(init.redirect).toBe('error')
  expect(JSON.parse(init.body)).toEqual({
    recipient: { id: '720' },
    messaging_type: 'RESPONSE',
    message: { text: 'Hello' },
  })
  for (let i = 0; i < 2; i++)
    await expect(Fx.run(deliverSupport(meta, 'messenger', '720', 'Hi'))).rejects.toMatchObject({
      kind: 'uncertain',
    })
  await expect(Fx.run(deliverSupport(meta, 'messenger', '810', 'Hi'))).rejects.toMatchObject({ status: 400 })
  await expect(Fx.run(deliverSupport(meta, 'messenger', '720', 'x'.repeat(2001)))).rejects.toMatchObject({
    status: 400,
  })
  expect(fetcher).toHaveBeenCalledTimes(3)
})

it('bridges only dedicated SMS from verified inbound handlers, skipping carrier keywords and opt-outs', async () => {
  const receive = vi.fn()
  const fields = { To: phone, From: customer, MessageSid: 'SM' + '1'.repeat(32), Body: 'Need help' }
  const incoming = (overrides = {}) => new URLSearchParams({ ...fields, ...overrides })
  const env = setup()
  await Fx.run(bridgeSupportSms({ ...env, SUPPORT_SMS_ENABLED: undefined }, incoming(), receive))
  for (const overrides of [
    { Body: ' STOP ' },
    { Body: 'Start' },
    { OptOutType: 'HELP' },
    { NumMedia: '1' },
    { From: phone },
    { To: customer },
  ])
    await Fx.run(bridgeSupportSms(env, incoming(overrides), receive))
  await Fx.run(bridgeSupportSms(setup(true), incoming(), receive))
  await Fx.run(bridgeSupportSms(env, incoming(), receive))
  expect(receive.mock.calls).toEqual([
    [{ channel: 'sms', sender: customer, text: 'Need help', externalId: fields.MessageSid }],
  ])
})

it('bridges agreed email sender addresses only on the support mailbox and suppresses automated mail', async () => {
  const receive = vi.fn()
  const env = setup()
  const metadata = { sender, recipient: mailbox }
  const message = { id: 'm', subject: 'Question', from: sender, to: mailbox }
  const raw = (extra = '', from = sender) =>
    new TextEncoder().encode(
      'From: ' + from + '\r\nTo: ' + mailbox + '\r\nSubject: Question\r\n' + extra + '\r\nWhat time?',
    ).buffer
  for (const header of [
    'Auto-Submitted: auto-replied',
    'List-Id: foo',
    'Precedence: bulk',
    'Reply-To: ' + sender,
  ])
    await Fx.run(bridgeSupportEmail(env, metadata, raw(header + '\r\n'), message, receive))
  await Fx.run(bridgeSupportEmail(env, metadata, raw('', 'attacker@example.net'), message, receive))
  await Fx.run(
    bridgeSupportEmail(
      { ...env, SUPPORT_INBOX_EMAIL: 'other@example.org' },
      metadata,
      raw(),
      message,
      receive,
    ),
  )
  await Fx.run(bridgeSupportEmail(setup(true), metadata, raw(), message, receive))
  await Fx.run(bridgeSupportEmail(env, metadata, raw(), message, receive))
  expect(receive.mock.calls).toEqual([
    [{ channel: 'email', sender, text: 'Question\n\nWhat time?', externalId: 'm' }],
  ])
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  await Fx.run(
    bridgeSupportEmail(env, metadata, raw(), message, async () => {
      throw new Error(sender)
    }),
  )
  expect(log).toHaveBeenCalledTimes(1)
  expect(log.mock.calls.flat().join(' ')).not.toContain(sender)
})

it('checks opt-outs again at send time and pins outbound addresses to the support channels', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ sid: 'SM1' }))
  vi.stubGlobal('fetch', fetcher)
  const optedOut = setup(true)
  for (const [channel, to] of [
    ['sms', customer],
    ['email', sender],
  ])
    await expect(Fx.run(deliverSupport(optedOut, channel, to, 'Hi'))).rejects.toMatchObject({ status: 403 })
  expect(fetcher).not.toHaveBeenCalled()
  expect(optedOut.EMAIL.send).not.toHaveBeenCalled()
  const env = setup()
  await Fx.run(deliverSupport(env, 'email', sender, 'Hello'))
  expect(env.EMAIL.send).toHaveBeenCalledWith(
    expect.objectContaining({ from: mailbox, to: sender, text: 'Hello' }),
  )
  await Fx.run(deliverSupport(env, 'sms', customer, 'Hello'))
  expect(Object.fromEntries(fetcher.mock.calls[0][1].body)).toEqual({
    To: customer,
    From: phone,
    Body: 'Hello',
  })
})
