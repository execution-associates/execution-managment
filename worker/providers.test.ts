import { createHmac } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStripeCheckout, getProviderStatus, sendMessage, verifyStripePayment } from './providers'

const message = { id: 'outbox-123', to: '+14155550135', subject: '', body: 'Hello Ada' }
const cloudflareEnv = {
  EMAIL_FROM: 'crm@example.com',
  CLOUDFLARE_ACCOUNT_ID: 'example-account',
  CLOUDFLARE_EMAIL_API_TOKEN: 'test-email-token',
}
const email = { ...message, to: 'ada@example.com', subject: 'Welcome' }

afterEach(() => vi.unstubAllGlobals())

describe('provider requests', () => {
  it('passes reply headers and copies separately to the Cloudflare binding', async () => {
    const send = vi.fn().mockResolvedValue({ messageId: 'ok' })
    const fields = {
      cc: ['copy@example.net'],
      bcc: ['private@example.net'],
      headers: { 'In-Reply-To': '<a@example.net>' },
    }
    await sendMessage({ EMAIL: { send }, EMAIL_FROM: 'from@example.org' }, 'cloudflare', {
      id: 'msg',
      to: 'a@example.net',
      subject: 'Reply',
      body: 'Thanks',
      ...fields,
    })
    expect(send).toHaveBeenCalledWith(expect.objectContaining(fields))
  })
  it('uses the Cloudflare REST API without a binding and preserves unsubscribe headers', async () => {
    const submit = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        success: true,
        result: { message_id: '<msg@example.com>', queued: [email.to] },
      }),
    )
    vi.stubGlobal('fetch', submit)
    const unsubscribeUrl = 'https://crm.example.com/api/unsubscribe?token=test'
    await expect(sendMessage(cloudflareEnv, 'cloudflare', { ...email, unsubscribeUrl })).resolves.toEqual({
      providerId: '<msg@example.com>',
    })
    const [url, options] = submit.mock.calls[0]
    expect(url).toBe('https://api.cloudflare.com/client/v4/accounts/example-account/email/sending/send')
    expect(options?.method).toBe('POST')
    expect(new Headers(options?.headers).get('Authorization')).toBe('Bearer test-email-token')
    expect(JSON.parse(options?.body as string)).toEqual({
      from: 'crm@example.com',
      to: email.to,
      subject: email.subject,
      text: email.body,
      headers: {
        'List-Unsubscribe': `<${unsubscribeUrl}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
    })
    expect(getProviderStatus(cloudflareEnv).cloudflare).toBe(true)
    expect(getProviderStatus({ ...cloudflareEnv, CLOUDFLARE_EMAIL_API_TOKEN: undefined }).cloudflare).toBe(
      false,
    )
  })

  it('prefers the Cloudflare binding and does not fall back after an uncertain send', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({ messageId: '<binding@example.com>' })
      .mockRejectedValueOnce(new Error('Connection lost'))
    const submit = vi.fn()
    vi.stubGlobal('fetch', submit)
    const env = { ...cloudflareEnv, EMAIL: { send } }
    await expect(sendMessage(env, 'cloudflare', email)).resolves.toEqual({
      providerId: '<binding@example.com>',
    })
    await expect(sendMessage(env, 'cloudflare', email)).rejects.toMatchObject({ kind: 'uncertain' })
    expect(getProviderStatus({ EMAIL_FROM: env.EMAIL_FROM, EMAIL: env.EMAIL }).cloudflare).toBe(true)
    expect(send).toHaveBeenCalledTimes(2)
    expect(submit).not.toHaveBeenCalled()
  })

  it('retries explicit Cloudflare application failures and marks gateway timeouts uncertain', async () => {
    const submit = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ success: false, errors: [{ code: 10100 }] }, { status: 503 }))
      .mockResolvedValueOnce(new Response('Gateway timeout', { status: 504 }))
    vi.stubGlobal('fetch', submit)
    await expect(sendMessage(cloudflareEnv, 'cloudflare', email)).rejects.toMatchObject({ kind: 'retry' })
    await expect(sendMessage(cloudflareEnv, 'cloudflare', email)).rejects.toMatchObject({ kind: 'uncertain' })
  })

  it('does not mark a Cloudflare-suppressed recipient as accepted', async () => {
    const submit = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        success: true,
        result: { message_id: '<msg@example.com>', suppressed_recipients: [email.to] },
      }),
    )
    vi.stubGlobal('fetch', submit)
    await expect(sendMessage(cloudflareEnv, 'cloudflare', email)).rejects.toMatchObject({
      kind: 'permanent',
      message: 'Cloudflare Email Sending suppressed the recipient.',
    })
  })

  it('sends Twilio SMS with API-key credentials and a messaging service', async () => {
    const submit = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ sid: 'SM123', status: 'queued' }))
    vi.stubGlobal('fetch', submit)
    expect(
      await sendMessage(
        {
          TWILIO_ACCOUNT_SID: 'AC123',
          TWILIO_API_KEY_SID: 'SK123',
          TWILIO_API_KEY_SECRET: 'test-secret',
          TWILIO_MESSAGING_SERVICE_SID: 'MG123',
        },
        'twilio',
        message,
      ),
    ).toEqual({ providerId: 'SM123' })
    const [url, options] = submit.mock.calls[0]
    expect(url).toBe('https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json')
    expect(new Headers(options?.headers).get('Authorization')).toBe(`Basic ${btoa('SK123:test-secret')}`)
    expect(Object.fromEntries(options?.body as URLSearchParams)).toEqual({
      To: '+14155550135',
      Body: 'Hello Ada',
      MessagingServiceSid: 'MG123',
    })
  })

  it('checks TextLink success in the payload and correlates the send with its outbox ID', async () => {
    const submit = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ok: false }))
      .mockResolvedValueOnce(Response.json({ ok: true, queued: true }))
    vi.stubGlobal('fetch', submit)
    await expect(sendMessage({ TEXTLINK_API_KEY: 'test-key' }, 'textlink', message)).rejects.toMatchObject({
      kind: 'permanent',
    })
    await expect(sendMessage({ TEXTLINK_API_KEY: 'test-key' }, 'textlink', message)).resolves.toEqual({
      providerId: null,
    })
    const [url, options] = submit.mock.calls[0]
    expect(url).toBe('https://textlinksms.com/api/send-sms')
    expect(new Headers(options?.headers).get('Authorization')).toBe('Bearer test-key')
    expect(JSON.parse(options?.body as string)).toEqual({
      phone_number: '+14155550135',
      text: 'Hello Ada',
      custom_id: 'outbox-123',
    })
  })

  it('passes a stable idempotency key and plain-text payload to Resend', async () => {
    const submit = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: 'resend-123' }))
    vi.stubGlobal('fetch', submit)
    await sendMessage({ RESEND_API_KEY: 'test-key', RESEND_FROM: 'CRM <crm@example.com>' }, 'resend', {
      ...message,
      to: 'ada@example.com',
      subject: 'Welcome',
    })
    const [url, options] = submit.mock.calls[0]
    expect(url).toBe('https://api.resend.com/emails')
    expect(new Headers(options?.headers).get('Idempotency-Key')).toBe('crm-automation/outbox-123')
    expect(JSON.parse(options?.body as string)).toMatchObject({
      from: 'CRM <crm@example.com>',
      to: ['ada@example.com'],
      text: 'Hello Ada',
      subject: 'Welcome',
    })
  })

  it('creates Stripe Checkout with CRM metadata and integer unit amounts', async () => {
    const submit = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        id: 'cs_test_123',
        url: 'https://checkout.stripe.com/test',
      }),
    )
    vi.stubGlobal('fetch', submit)
    await expect(
      createStripeCheckout(
        { STRIPE_SECRET_KEY: 'sk_test_example', STRIPE_WEBHOOK_SECRET: 'whsec_example' },
        {
          idempotencyKey: 'request-1',
          dealId: 'deal-1',
          contactId: 'contact-1',
          description: 'Design',
          amountCents: 2500,
          customerEmail: 'ada@example.com',
          successUrl: 'https://crm.example.com/?checkout=success',
          cancelUrl: 'https://crm.example.com/?checkout=canceled',
        },
      ),
    ).resolves.toMatchObject({ id: 'cs_test_123' })
    const [, options] = submit.mock.calls[0]
    expect(new Headers(options?.headers).get('Idempotency-Key')).toBe('crm-checkout:request-1')
    expect(Object.fromEntries(options?.body as URLSearchParams)).toMatchObject({
      'metadata[source]': 'execution-management-crm',
      'metadata[deal_id]': 'deal-1',
      'metadata[contact_id]': 'contact-1',
      'line_items[0][price_data][unit_amount]': '2500',
    })
  })
})

describe('Stripe webhooks', () => {
  const env = { STRIPE_SECRET_KEY: 'sk_test_example', STRIPE_WEBHOOK_SECRET: 'whsec_example' }
  const timestamp = 1_800_000_000
  const payment = {
    id: 'evt_123',
    type: 'checkout.session.completed',
    livemode: false,
    data: {
      object: {
        id: 'cs_test_123',
        mode: 'payment',
        payment_status: 'paid',
        amount_total: 2500,
        currency: 'usd',
        metadata: { source: 'execution-management-crm', deal_id: 'deal-1', contact_id: 'contact-1' },
      },
    },
  }
  function signedRequest(event: object, signedAt = timestamp, tamper?: string) {
    const body = JSON.stringify(event)
    const signature = createHmac('sha256', env.STRIPE_WEBHOOK_SECRET)
      .update(`${signedAt}.${body}`)
      .digest('hex')
    return new Request('https://crm.example.com/api/stripe/webhook', {
      method: 'POST',
      body: tamper ?? body,
      headers: { 'Stripe-Signature': `t=${signedAt},v1=invalid,v1=${signature}` },
    })
  }
  it('accepts verified paid CRM Checkout sessions only', async () => {
    await expect(verifyStripePayment(env, signedRequest(payment), timestamp * 1000)).resolves.toEqual({
      status: 'paid',
      eventId: 'evt_123',
      sessionId: 'cs_test_123',
      dealId: 'deal-1',
      contactId: 'contact-1',
      amountCents: 2500,
      currency: 'usd',
      liveMode: false,
    })
    const unpaid = { ...payment, data: { object: { ...payment.data.object, payment_status: 'unpaid' } } }
    await expect(verifyStripePayment(env, signedRequest(unpaid), timestamp * 1000)).resolves.toBeNull()
  })

  it('reports verified expired and failed delayed Checkout sessions as failed, never from a paid session', async () => {
    for (const type of ['checkout.session.expired', 'checkout.session.async_payment_failed']) {
      const failure = {
        ...payment,
        type,
        data: { object: { ...payment.data.object, payment_status: 'unpaid' } },
      }
      await expect(verifyStripePayment(env, signedRequest(failure), timestamp * 1000)).resolves.toMatchObject(
        {
          status: 'failed',
          sessionId: 'cs_test_123',
          dealId: 'deal-1',
        },
      )
      const paid = { ...failure, data: { object: { ...failure.data.object, payment_status: 'paid' } } }
      await expect(verifyStripePayment(env, signedRequest(paid), timestamp * 1000)).resolves.toBeNull()
      const foreign = {
        ...failure,
        data: { object: { ...failure.data.object, metadata: { source: 'other', deal_id: 'deal-1' } } },
      }
      await expect(verifyStripePayment(env, signedRequest(foreign), timestamp * 1000)).resolves.toBeNull()
    }
    const unsigned = { ...payment, type: 'checkout.session.expired' }
    await expect(
      verifyStripePayment(env, signedRequest(unsigned, timestamp, '{}'), timestamp * 1000),
    ).rejects.toMatchObject({ status: 400 })
  })

  it('rejects changed payloads and signatures outside the time window', async () => {
    await expect(
      verifyStripePayment(env, signedRequest(payment, timestamp, '{}'), timestamp * 1000),
    ).rejects.toMatchObject({ status: 400 })
    await expect(
      verifyStripePayment(env, signedRequest(payment, timestamp - 301), timestamp * 1000),
    ).rejects.toMatchObject({ status: 400 })
  })
})
