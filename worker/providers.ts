import { Schema } from 'effect'
import { sendGmail } from './gmail'
import { equalDigest, readBody, toHex } from './http'

interface OutboundEmail {
  cc?: string[]
  bcc?: string[]
  from: string
  to: string
  subject: string
  text: string
  headers?: Record<string, string>
  attachments?: { filename: string; type: string; content: string; disposition: 'attachment' }[]
}

export interface ProviderEnv {
  EMAIL?: { send(message: OutboundEmail): Promise<{ messageId: string }> }
  EMAIL_FROM?: string
  CLOUDFLARE_ACCOUNT_ID?: string
  CLOUDFLARE_EMAIL_API_TOKEN?: string
  TWILIO_ACCOUNT_SID?: string
  TWILIO_API_KEY_SID?: string
  TWILIO_API_KEY_SECRET?: string
  TWILIO_FROM?: string
  TWILIO_MESSAGING_SERVICE_SID?: string
  TEXTLINK_API_KEY?: string
  RESEND_API_KEY?: string
  RESEND_FROM?: string
  GMAIL_USER?: string
  GMAIL_APP_PASSWORD?: string
  GMAIL_REFRESH_TOKEN?: string
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
  STRIPE_SECRET_KEY?: string
  STRIPE_WEBHOOK_SECRET?: string
  COMPOSIO_API_KEY?: string
  COMPOSIO_LINKEDIN_CONNECTED_ACCOUNT_ID?: string
  COMPOSIO_LINKEDIN_AUTHOR_URN?: string
  COMPOSIO_LINKEDIN_TOOL_VERSION?: string
  ADAPTLYPOST_API_KEY?: string
  ROBINREACH_API_KEY?: string
  ZERNIO_API_KEY?: string
  FACEBOOK_PAGE_TOKEN?: string
  INSTAGRAM_USER_TOKEN?: string
  LINKEDIN_MEMBER_TOKEN?: string
  X_USER_TOKEN?: string
}

export type MessageProvider = 'cloudflare' | 'twilio' | 'textlink' | 'resend' | 'gmail'

const FailureKind = Schema.Literals(['permanent', 'retry', 'uncertain'])
type FailureKind = typeof FailureKind.Type

export class ProviderError extends Schema.TaggedError<ProviderError>()('ProviderError', {
  message: Schema.String,
  status: Schema.Int,
  kind: FailureKind,
}) {
  constructor(message: string, status = 502, kind: FailureKind = 'permanent') {
    super({ message, status, kind })
  }
}

export function supportsEmailCopies(provider: MessageProvider) {
  return provider === 'cloudflare'
}
interface OutboundMessage {
  cc?: string[]
  bcc?: string[]
  headers?: Record<string, string>
  id: string
  to: string
  subject: string
  body: string
  unsubscribeUrl?: string
  attachments?: OutboundEmail['attachments']
}

function gmailConfigured(env: ProviderEnv): boolean {
  return Boolean(
    (env.GMAIL_USER && env.GMAIL_APP_PASSWORD) ||
    (env.GMAIL_REFRESH_TOKEN && env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
  )
}

export function getProviderStatus(env: ProviderEnv) {
  return {
    cloudflare: Boolean(
      env.EMAIL_FROM && (env.EMAIL || (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_EMAIL_API_TOKEN)),
    ),
    twilio: Boolean(
      env.TWILIO_ACCOUNT_SID &&
      env.TWILIO_API_KEY_SID &&
      env.TWILIO_API_KEY_SECRET &&
      (env.TWILIO_FROM || env.TWILIO_MESSAGING_SERVICE_SID),
    ),
    textlink: Boolean(env.TEXTLINK_API_KEY),
    resend: Boolean(env.RESEND_API_KEY && env.RESEND_FROM),
    gmail: gmailConfigured(env),
    stripe: Boolean(env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET),
    composio: Boolean(
      env.COMPOSIO_API_KEY && env.COMPOSIO_LINKEDIN_CONNECTED_ACCOUNT_ID && env.COMPOSIO_LINKEDIN_AUTHOR_URN,
    ),
    zernio: Boolean(env.ZERNIO_API_KEY),
    facebook: !!env.FACEBOOK_PAGE_TOKEN,
    instagram: !!env.INSTAGRAM_USER_TOKEN,
    linkedin: !!env.LINKEDIN_MEMBER_TOKEN,
    x: !!env.X_USER_TOKEN,
    adaptlypost: Boolean(env.ADAPTLYPOST_API_KEY),
    robinreach: Boolean(env.ROBINREACH_API_KEY),
  }
}

async function post(url: string, init: RequestInit, provider: string): Promise<Response> {
  try {
    return await fetch(url, {
      ...init,
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(12_000),
    })
  } catch {
    throw new ProviderError(
      `${provider} did not return a response. The outcome is unknown.`,
      502,
      'uncertain',
    )
  }
}

function httpFailure(provider: string, status: number): ProviderError {
  if (status === 429) {
    return new ProviderError(`${provider} rate limit was reached.`, 429, 'retry')
  }
  if (status >= 500 || status === 408) {
    return new ProviderError(`${provider} returned HTTP ${status}. The outcome is unknown.`, 502, 'uncertain')
  }
  return new ProviderError(`${provider} rejected the request (HTTP ${status}).`)
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

async function responseObject(response: Response, provider: string): Promise<Record<string, unknown>> {
  try {
    return asObject(await response.json())
  } catch {
    throw new ProviderError(
      `${provider} returned an unreadable response. The outcome is unknown.`,
      502,
      'uncertain',
    )
  }
}

async function sendCloudflareRest(env: ProviderEnv, email: OutboundEmail): Promise<{ providerId: string }> {
  const account = env.CLOUDFLARE_ACCOUNT_ID
  const token = env.CLOUDFLARE_EMAIL_API_TOKEN
  if (!account || !token) {
    throw new ProviderError(
      'Cloudflare Email Sending requires a Worker binding or an account ID and Email Sending API token.',
      503,
    )
  }

  const provider = 'Cloudflare Email Sending'
  const response = await post(
    `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/email/sending/send`,
    {
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(email),
    },
    provider,
  )

  if (response.status === 409) {
    throw new ProviderError('Cloudflare Email Sending setup is still in progress.', 409, 'retry')
  }
  if (response.status === 500 || response.status === 503) {
    // A documented Email Sending rejection can be retried. A generic gateway failure leaves delivery uncertain.
    const data = asObject(await response.json().catch(() => null))
    const code = response.status === 500 ? 10002 : 10100
    if (
      data.success === false &&
      Array.isArray(data.errors) &&
      data.errors.some((error) => asObject(error).code === code)
    ) {
      throw new ProviderError(
        'Cloudflare Email Sending is temporarily unavailable.',
        response.status,
        'retry',
      )
    }
  }
  if (!response.ok) throw httpFailure(provider, response.status)

  const data = await responseObject(response, provider)
  if (data.success === false) throw new ProviderError('Cloudflare Email Sending rejected the request.')
  const result = asObject(data.result)
  if (data.success !== true || typeof result.message_id !== 'string' || !result.message_id) {
    throw new ProviderError(
      'Cloudflare returned no email message ID. The outcome is unknown.',
      502,
      'uncertain',
    )
  }
  if (Array.isArray(result.suppressed_recipients) && result.suppressed_recipients.length) {
    throw new ProviderError('Cloudflare Email Sending suppressed the recipient.')
  }
  if (Array.isArray(result.permanent_bounces) && result.permanent_bounces.length) {
    throw new ProviderError('Cloudflare Email Sending reported a permanent bounce.')
  }
  return { providerId: result.message_id }
}

export async function sendMessage(
  env: ProviderEnv,
  provider: MessageProvider,
  message: OutboundMessage,
): Promise<{ providerId: string | null }> {
  if ((message.cc?.length || message.bcc?.length || message.headers) && !supportsEmailCopies(provider))
    throw new ProviderError('This provider does not support Inbox copies and reply headers.')
  const headers = message.unsubscribeUrl
    ? {
        'List-Unsubscribe': `<${message.unsubscribeUrl}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      }
    : message.headers
  if (provider === 'gmail') {
    if (!gmailConfigured(env)) {
      throw new ProviderError('Gmail requires SMTP credentials or a configured OAuth connection.', 503)
    }
    const providerId = await sendGmail(env, { to: message.to, subject: message.subject, text: message.body })
    if (typeof providerId !== 'string' || !providerId) {
      throw new ProviderError('Gmail returned no message ID. The outcome is unknown.', 502, 'uncertain')
    }
    return { providerId }
  }
  if (provider === 'resend') {
    if (!env.RESEND_API_KEY || !env.RESEND_FROM) {
      throw new ProviderError('Resend API key or sender address is missing.', 503)
    }
    const response = await post(
      'https://api.resend.com/emails',
      {
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': `crm-automation/${message.id}`,
        },
        body: JSON.stringify({
          from: env.RESEND_FROM,
          to: [message.to],
          subject: message.subject,
          text: message.body,
          headers,
        }),
      },
      'Resend',
    )
    if (!response.ok) throw httpFailure('Resend', response.status)
    const result = await responseObject(response, 'Resend')
    if (typeof result.id !== 'string' || !result.id) {
      throw new ProviderError('Resend returned no email ID. The outcome is unknown.', 502, 'uncertain')
    }
    return { providerId: result.id }
  }
  if (provider === 'cloudflare') {
    if (!env.EMAIL_FROM) throw new ProviderError('Cloudflare Email Sending sender address is missing.', 503)
    const email: OutboundEmail = {
      from: env.EMAIL_FROM,
      to: message.to,
      ...(message.cc?.length ? { cc: message.cc } : {}),
      ...(message.bcc?.length ? { bcc: message.bcc } : {}),
      subject: message.subject,
      text: message.body,
      ...(headers ? { headers } : {}),
      ...(message.attachments?.length ? { attachments: message.attachments } : {}),
    }
    if (!env.EMAIL) return sendCloudflareRest(env, email)
    try {
      const result = await env.EMAIL.send(email)
      if (!result || typeof result.messageId !== 'string' || !result.messageId) {
        throw new ProviderError(
          'Cloudflare returned no email message ID. The outcome is unknown.',
          502,
          'uncertain',
        )
      }
      return { providerId: result.messageId }
    } catch (error) {
      if (error instanceof ProviderError) throw error
      const code = asObject(error).code
      if (code === 'E_RATE_LIMIT_EXCEEDED' || code === 'E_INTERNAL_SERVER_ERROR') {
        throw new ProviderError(
          `Cloudflare Email Sending temporarily rejected the request (${code}).`,
          503,
          'retry',
        )
      }
      if (code === 'E_DAILY_LIMIT_EXCEEDED') {
        throw new ProviderError('Cloudflare Email Sending reached its daily limit.', 429)
      }
      if (typeof code === 'string' && /^E_[A-Z_]+$/.test(code)) {
        throw new ProviderError(`Cloudflare Email Sending rejected the request (${code}).`)
      }
      throw new ProviderError('Cloudflare Email Sending returned an unknown outcome.', 502, 'uncertain')
    }
  }

  if (provider === 'twilio') {
    const {
      TWILIO_ACCOUNT_SID: account,
      TWILIO_API_KEY_SID: key,
      TWILIO_API_KEY_SECRET: secret,
      TWILIO_FROM: from,
      TWILIO_MESSAGING_SERVICE_SID: service,
    } = env
    if (!account || !key || !secret || (!from && !service)) {
      throw new ProviderError('Twilio API-key credentials or sender are missing.', 503)
    }
    const body = new URLSearchParams({ To: message.to, Body: message.body })
    if (service) body.set('MessagingServiceSid', service)
    else if (from) body.set('From', from)
    const response = await post(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(account)}/Messages.json`,
      { headers: { Authorization: `Basic ${btoa(`${key}:${secret}`)}` }, body },
      'Twilio',
    )
    if (!response.ok) throw httpFailure('Twilio', response.status)
    const result = await responseObject(response, 'Twilio')
    if (result.status === 'failed' || result.status === 'undelivered' || result.status === 'canceled') {
      throw new ProviderError('Twilio reported that the message failed.')
    }
    if (typeof result.sid !== 'string' || !result.sid) {
      throw new ProviderError('Twilio returned no message SID. The outcome is unknown.', 502, 'uncertain')
    }
    return { providerId: result.sid }
  }

  if (!env.TEXTLINK_API_KEY) throw new ProviderError('TextLink API key is missing.', 503)
  const response = await post(
    'https://textlinksms.com/api/send-sms',
    {
      headers: { Authorization: `Bearer ${env.TEXTLINK_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone_number: message.to, text: message.body, custom_id: message.id }),
    },
    'TextLink',
  )
  if (!response.ok) throw httpFailure('TextLink', response.status)
  const result = await responseObject(response, 'TextLink')
  if (result.ok === false) throw new ProviderError('TextLink reported that the message failed.')
  if (result.ok !== true) {
    throw new ProviderError(
      'TextLink returned an unexpected response. The outcome is unknown.',
      502,
      'uncertain',
    )
  }
  return { providerId: null }
}

interface CheckoutInput {
  idempotencyKey: string
  dealId: string
  contactId: string
  description: string
  amountCents: number
  currency?: string
  customerEmail?: string
  successUrl: string
  cancelUrl: string
}

export async function createStripeCheckout(
  env: ProviderEnv,
  input: CheckoutInput,
): Promise<{ id: string; url: string }> {
  if (!env.STRIPE_SECRET_KEY || !env.STRIPE_WEBHOOK_SECRET) {
    throw new ProviderError('Stripe Checkout requires a secret API key and webhook signing secret.', 503)
  }
  // CRM deal totals use USD and are converted into integer cents by the caller.
  if (input.currency && input.currency.toLowerCase() !== 'usd') {
    throw new ProviderError('Checkout uses USD.', 400)
  }
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents < 50 || input.amountCents > 99_999_999) {
    throw new ProviderError('Checkout amount must be between $0.50 and $999,999.99 USD.', 400)
  }
  if (!/^[\w.:/-]{1,200}$/.test(input.idempotencyKey)) {
    throw new ProviderError('Checkout requires a valid idempotency key.', 400)
  }
  const body = new URLSearchParams({
    mode: 'payment',
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    client_reference_id: input.dealId,
    'metadata[source]': 'execution-management-crm',
    'metadata[deal_id]': input.dealId,
    'metadata[contact_id]': input.contactId,
    'line_items[0][price_data][currency]': 'usd',
    'line_items[0][price_data][unit_amount]': String(input.amountCents),
    'line_items[0][price_data][product_data][name]': input.description.trim().slice(0, 250) || 'CRM payment',
    'line_items[0][quantity]': '1',
  })
  if (input.customerEmail?.trim()) body.set('customer_email', input.customerEmail.trim())
  const response = await post(
    'https://api.stripe.com/v1/checkout/sessions',
    {
      headers: {
        Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
        'Idempotency-Key': `crm-checkout:${input.idempotencyKey}`,
      },
      body,
    },
    'Stripe',
  )
  if (!response.ok) throw httpFailure('Stripe', response.status)
  const result = await responseObject(response, 'Stripe')
  if (typeof result.id !== 'string' || typeof result.url !== 'string') {
    throw new ProviderError('Stripe did not return the Checkout session ID and URL.', 502, 'uncertain')
  }
  return { id: result.id, url: result.url }
}

async function stripeSignature(secret: string, timestamp: string, body: ArrayBuffer): Promise<string> {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const prefix = encoder.encode(`${timestamp}.`)
  const payload = new Uint8Array(prefix.length + body.byteLength)
  payload.set(prefix)
  payload.set(new Uint8Array(body), prefix.length)
  return toHex(await crypto.subtle.sign('HMAC', key, payload))
}

export interface StripePayment {
  /** `failed` covers an expired session or a failed delayed payment; it never describes a paid session. */
  status: 'paid' | 'failed'
  eventId: string
  sessionId: string
  dealId: string
  contactId: string
  amountCents: number
  currency: string
  liveMode: boolean
}

export async function verifyStripePayment(
  env: ProviderEnv,
  request: Request,
  now = Date.now(),
): Promise<StripePayment | null> {
  if (!env.STRIPE_WEBHOOK_SECRET)
    throw new ProviderError('Stripe webhook signature verification is unavailable.', 503)
  const fields = new URLSearchParams((request.headers.get('Stripe-Signature') ?? '').replaceAll(',', '&'))
  const timestamp = fields.get('t')
  const signatures = fields.getAll('v1')
  if (
    !timestamp ||
    !/^\d+$/.test(timestamp) ||
    Math.abs(Math.floor(now / 1000) - Number(timestamp)) > 300 ||
    !signatures.length
  ) {
    throw new ProviderError('Stripe webhook signature is invalid or expired.', 400)
  }
  const payload = await readBody(request, 1_048_576)
  const expected = await stripeSignature(env.STRIPE_WEBHOOK_SECRET, timestamp, payload)
  if (!signatures.some((signature) => equalDigest(expected, signature))) {
    throw new ProviderError('Stripe webhook signature is invalid.', 400)
  }
  let event: Record<string, unknown>
  try {
    event = asObject(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload)))
  } catch {
    throw new ProviderError('Stripe webhook payload is invalid.', 400)
  }
  const status =
    event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded'
      ? 'paid'
      : event.type === 'checkout.session.expired' || event.type === 'checkout.session.async_payment_failed'
        ? 'failed'
        : null
  if (!status) return null
  const session = asObject(asObject(event.data).object)
  const metadata = asObject(session.metadata)
  if (
    // A failure event for a session that Stripe reports as paid is never trusted to change the record.
    (status === 'paid') !== (session.payment_status === 'paid') ||
    session.mode !== 'payment' ||
    metadata.source !== 'execution-management-crm'
  ) {
    return null
  }
  if (
    typeof event.id !== 'string' ||
    typeof event.livemode !== 'boolean' ||
    typeof session.id !== 'string' ||
    typeof metadata.deal_id !== 'string' ||
    typeof metadata.contact_id !== 'string' ||
    !/^[\w.-]{1,100}$/.test(session.id) ||
    !/^[\w.-]{1,100}$/.test(metadata.deal_id) ||
    !/^[\w.-]{1,100}$/.test(metadata.contact_id) ||
    typeof session.amount_total !== 'number' ||
    !Number.isSafeInteger(session.amount_total) ||
    session.amount_total <= 0 ||
    typeof session.currency !== 'string'
  ) {
    throw new ProviderError('Paid Stripe Checkout event is missing payment details.', 400)
  }
  const configuredMode = /^(?:sk|rk)_(live|test)_/.exec(env.STRIPE_SECRET_KEY ?? '')?.[1]
  if (configuredMode && event.livemode !== (configuredMode === 'live')) return null
  return {
    status,
    eventId: event.id,
    sessionId: session.id,
    dealId: metadata.deal_id,
    contactId: metadata.contact_id,
    amountCents: session.amount_total,
    currency: session.currency,
    liveMode: event.livemode,
  }
}

export async function publishLinkedIn(env: ProviderEnv, commentary: string): Promise<string | null> {
  const key = env.COMPOSIO_API_KEY
  const account = env.COMPOSIO_LINKEDIN_CONNECTED_ACCOUNT_ID
  const author = env.COMPOSIO_LINKEDIN_AUTHOR_URN
  if (!key || !account || !author || !/^urn:li:(person|organization):[\w-]+$/.test(author)) {
    throw new ProviderError(
      'Composio requires a project API key, connected LinkedIn account ID, and author URN.',
      503,
    )
  }
  if (!commentary.trim() || commentary.length > 3_000) {
    throw new ProviderError('LinkedIn post text must contain 1 to 3,000 characters.', 400)
  }
  const response = await post(
    'https://backend.composio.dev/api/v3.1/tools/execute/LINKEDIN_CREATE_LINKED_IN_POST',
    {
      headers: { 'x-api-key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        connected_account_id: account,
        version: env.COMPOSIO_LINKEDIN_TOOL_VERSION ?? '20261210_00',
        arguments: { author, commentary, lifecycleState: 'PUBLISHED', visibility: 'PUBLIC' },
      }),
    },
    'Composio',
  )
  if (!response.ok) throw httpFailure('Composio', response.status)
  const result = await responseObject(response, 'Composio')
  if (result.successful !== true || result.error) {
    throw new ProviderError(
      'Composio did not confirm publication. Check the execution history and LinkedIn.',
      502,
      'uncertain',
    )
  }
  const data = asObject(result.data)
  const identifier = data.x_restli_id ?? asObject(data.response_dict).x_restli_id ?? data.id
  return typeof identifier === 'string' && /^urn:li:(ugcPost|share|activity):\d+$/.test(identifier)
    ? `https://www.linkedin.com/feed/update/${identifier}/`
    : null
}
