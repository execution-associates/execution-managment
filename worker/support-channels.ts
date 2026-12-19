import { Effect, Result } from 'effect'
import * as Fx from './effects'
import PostalMime from 'postal-mime'
import type { Message } from '../src/model'
import { isAutomationOptedOut, normalizeRecipient } from './automation'
import type { EmailMetadata } from './email-signature'
import { HttpError, isObject, matchesSecret, readBody } from './http'
import { canAccess, loadWorkspace, type Env } from './platform'
import { getProviderStatus, ProviderError, sendMessage } from './providers'

export type SupportIncoming = {
  channel: 'email' | 'sms' | 'messenger'
  sender: string
  text: string
  externalId: string
  receivedAt?: number
}
type Receive = (event: SupportIncoming) => Promise<void>

function pageId(value: unknown): value is string {
  return typeof value === 'string' && /^\d{1,32}$/.test(value)
}

function supportMailbox(env: Env) {
  const address = normalizeRecipient('email', env.SUPPORT_INBOX_EMAIL || '')
  return address && address.split('@')[1] === env.INBOX_SEND_DOMAIN?.trim().toLowerCase() ? address : null
}

export function supportChannels(env: Env) {
  const mailbox = supportMailbox(env)
  const providers = getProviderStatus({ ...env, EMAIL_FROM: mailbox || undefined })
  return {
    email: Boolean(mailbox && providers.cloudflare),
    sms: Boolean(
      env.SUPPORT_SMS_ENABLED === 'true' &&
      providers.twilio &&
      env.TWILIO_AUTH_TOKEN &&
      env.TWILIO_INBOX_EMAIL &&
      normalizeRecipient('sms', env.TWILIO_FROM || ''),
    ),
    messenger: Boolean(
      pageId(env.META_PAGE_ID) &&
      env.META_PAGE_TOKEN &&
      env.META_APP_SECRET &&
      env.META_VERIFY_TOKEN &&
      env.META_VERIFY_TOKEN !== env.META_APP_SECRET &&
      env.META_VERIFY_TOKEN !== env.META_PAGE_TOKEN,
    ),
  }
}

export function metaWebhook(
  request: Request,
  env: Env,
  receive: Receive,
): Effect.Effect<Response, Fx.RequestError> {
  return Effect.gen(function* () {
    if (!supportChannels(env).messenger) return yield* new HttpError(404, 'Messenger is unavailable.')
    const headers = {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    }
    if (request.method === 'GET') {
      const query = new URL(request.url).searchParams
      const challenge = query.get('hub.challenge')
      if (
        query.get('hub.mode') !== 'subscribe' ||
        !challenge ||
        challenge.length > 256 ||
        !(yield* Fx.wait(matchesSecret(query.get('hub.verify_token') ?? '', env.META_VERIFY_TOKEN)))
      )
        return yield* new HttpError(403, 'Invalid Messenger subscription.')
      return new Response(challenge, { headers })
    }
    if (request.method !== 'POST') return yield* new HttpError(405, 'Use GET or POST.')
    const match = /^sha256=([a-f\d]{64})$/i.exec(request.headers.get('X-Hub-Signature-256') || '')
    const invalid = () => new HttpError(403, 'Invalid Messenger signature.')
    if (!match) return yield* invalid()
    const bytes = yield* Fx.wait(readBody(request, 512 * 1024))
    const signature = Uint8Array.from(match[1].match(/../g)!, (byte) => parseInt(byte, 16))
    const key = yield* Fx.wait(
      crypto.subtle.importKey(
        'raw',
        new TextEncoder().encode(env.META_APP_SECRET),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['verify'],
      ),
    )
    if (!(yield* Fx.wait(crypto.subtle.verify('HMAC', key, signature, bytes)))) return yield* invalid()
    let payload: unknown
    try {
      payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    } catch {
      return yield* new HttpError(400, 'Invalid Messenger payload.')
    }
    if (!isObject(payload) || payload.object !== 'page' || !Array.isArray(payload.entry))
      return yield* new HttpError(400, 'Expected Page events.')
    const now = Date.now()
    const seen = new Set<string>()
    for (const entry of payload.entry) {
      if (!isObject(entry) || entry.id !== env.META_PAGE_ID || !Array.isArray(entry.messaging)) continue
      for (const event of entry.messaging) {
        if (
          !isObject(event) ||
          !isObject(event.sender) ||
          !isObject(event.recipient) ||
          !isObject(event.message)
        )
          continue
        const sender = event.sender.id
        const { text, mid, is_echo } = event.message
        const receivedAt = event.timestamp
        if (
          event.recipient.id !== env.META_PAGE_ID ||
          !pageId(sender) ||
          sender === env.META_PAGE_ID ||
          typeof receivedAt !== 'number' ||
          !Number.isSafeInteger(receivedAt) ||
          receivedAt > now + 60_000 ||
          receivedAt <= now - 24 * 60 * 60_000 ||
          is_echo ||
          typeof text !== 'string' ||
          !text.trim() ||
          text.length > 10_000 ||
          typeof mid !== 'string' ||
          !mid.trim() ||
          mid.length > 512 ||
          seen.has(mid)
        )
          continue
        seen.add(mid)
        yield* Fx.wait(
          receive({ channel: 'messenger', sender, text: text.trim(), externalId: mid, receivedAt }),
        )
      }
    }
    return new Response('EVENT_RECEIVED', { headers })
  })
}

// Both bridges run after normal delivery to the private inbox. A support queue
// failure must never cause the provider to resend an already delivered message.
export function bridgeSupportSms(env: Env, params: URLSearchParams, receive: Receive) {
  return Effect.gen(function* () {
    if (!supportChannels(env).sms) return
    const inboundResult = yield* Effect.result(
      Effect.gen(function* () {
        const sender = params.get('From') ?? ''
        const externalId = params.get('MessageSid')
        const text = params.get('Body')?.trim()
        if (
          !externalId ||
          !text ||
          sender === params.get('To') ||
          params.get('To') !== normalizeRecipient('sms', env.TWILIO_FROM || '') ||
          normalizeRecipient('sms', sender) !== sender ||
          params.has('OptOutType') ||
          Number(params.get('NumMedia')) > 0 ||
          /^(STOP|STOPALL|UNSUBSCRIBE|CANCEL|END|QUIT|REVOKE|OPTOUT|HELP|INFO|START|UNSTOP|YES)$/i.test(
            text,
          ) ||
          (yield* isAutomationOptedOut(env, 'sms', sender))
        )
          return
        yield* Fx.wait(receive({ channel: 'sms', sender, text, externalId }))
      }),
    )
    if (Result.isFailure(inboundResult)) {
      console.error('Could not queue an inbound support text. Check the original inbox.')
    }
  })
}

export function bridgeSupportEmail(
  env: Env,
  metadata: EmailMetadata,
  raw: ArrayBuffer,
  message: Message,
  receive: Receive,
) {
  return Effect.gen(function* () {
    const mailbox = supportMailbox(env)
    if (!mailbox || metadata.recipient.trim().toLowerCase() !== mailbox || raw.byteLength > 256 * 1024) return
    const inboundResult = yield* Effect.result(
      Effect.gen(function* () {
        const sender = normalizeRecipient('email', metadata.sender)
        if (
          !sender ||
          sender === mailbox ||
          /^(mailer-daemon|postmaster|no[-_.]?reply|do[-_.]?not[-_.]?reply)([+@])/i.test(sender) ||
          message.replyTo ||
          message.to !== mailbox ||
          normalizeRecipient('email', message.from) !== sender
        )
          return
        // Inspect the original headers. The normal inbox preview can fall back to the
        // envelope address even when From is missing or the MIME parser failed.
        const mail = yield* Fx.wait(
          PostalMime.parse(raw, {
            maxNestingDepth: 20,
            maxPartCount: 200,
            maxHeadersSize: 128 * 1024,
            forceRfc822Attachments: true,
          }),
        )
        if (
          !mail.text?.trim() ||
          normalizeRecipient('email', mail.from?.address || '') !== sender ||
          mail.headers.filter((h) => h.key === 'from').length !== 1 ||
          mail.headers.some(
            (h) =>
              /^(reply-to|list-.+|x-auto.+|precedence|resent-.+)$/i.test(h.key) ||
              (h.key === 'auto-submitted' && h.value.trim().toLowerCase() !== 'no'),
          ) ||
          /^(automatic reply|auto[- ]?reply|out of office|undeliverable)\b/i.test(message.subject.trim()) ||
          (yield* isAutomationOptedOut(env, 'email', sender))
        )
          return
        const text = [message.subject.trim().slice(0, 512), mail.text.trim()]
          .filter(Boolean)
          .join('\n\n')
          .slice(0, 3_000)
        yield* Fx.wait(receive({ channel: 'email', sender, text, externalId: message.id }))
      }),
    )
    if (Result.isFailure(inboundResult)) {
      console.error('Could not queue an inbound support email. Check the original inbox.')
    }
  })
}

function sendMessenger(env: Env, sender: string, text: string) {
  return Effect.gen(function* () {
    if (!pageId(sender) || sender === env.META_PAGE_ID)
      return yield* Effect.fail(new ProviderError('Invalid Messenger recipient.', 400))
    const uncertain = () => new ProviderError('Messenger delivery could not be confirmed.', 502, 'uncertain')
    let response: Response
    const sentResult = yield* Effect.result(
      Fx.wait(
        fetch(`https://graph.facebook.com/v25.0/${env.META_PAGE_ID}/messages`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${env.META_PAGE_TOKEN}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            recipient: { id: sender },
            messaging_type: 'RESPONSE',
            message: { text },
          }),
          redirect: 'error',
          signal: AbortSignal.timeout(12_000),
        }),
      ),
    )
    if (Result.isFailure(sentResult)) {
      return yield* Effect.fail(uncertain())
    } else {
      response = sentResult.success
    }
    if (response.status >= 500 || response.status === 408) return yield* Effect.fail(uncertain())
    if (!response.ok)
      return yield* Effect.fail(new ProviderError(`Messenger rejected this reply (HTTP ${response.status}).`))
    const body: unknown = yield* Fx.wait(response.json().catch(() => null))
    if (
      !isObject(body) ||
      body.recipient_id !== sender ||
      typeof body.message_id !== 'string' ||
      !body.message_id
    )
      return yield* Effect.fail(uncertain())
  })
}

export function deliverSupport(
  env: Env,
  channel: SupportIncoming['channel'],
  sender: string,
  text: string,
): Effect.Effect<void, Fx.RequestError> {
  return Effect.gen(function* () {
    if (!supportChannels(env)[channel])
      return yield* Effect.fail(new ProviderError('Configure the support channel first.', 503))
    const limit = { sms: 1600, messenger: 2000, email: 10_000 }[channel]
    if (!text.trim() || text.length > limit || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text))
      return yield* Effect.fail(new ProviderError(`Enter a valid reply of up to ${limit} characters.`, 400))
    if (channel === 'messenger') return yield* sendMessenger(env, sender, text)
    const to = normalizeRecipient(channel, sender)
    const from = channel === 'email' ? supportMailbox(env) : normalizeRecipient('sms', env.TWILIO_FROM || '')
    if (!to || !from || to === from)
      return yield* Effect.fail(new ProviderError('Invalid support recipient.', 400))
    const inbox = channel === 'email' ? from : env.TWILIO_INBOX_EMAIL!.trim().toLowerCase()
    const state = yield* loadWorkspace().pipe(Effect.provideService(Fx.Bindings, env))
    if (
      !state?.workspace.members.some((m) => m.email.trim().toLowerCase() === inbox && canAccess(m, 'Inbox'))
    )
      return yield* Effect.fail(new ProviderError('Support inbox is unavailable.', 403))
    if (yield* isAutomationOptedOut(env, channel, to))
      return yield* Effect.fail(new ProviderError('This recipient has opted out.', 403))
    const message = { id: crypto.randomUUID(), to, body: text, subject: 'Re: Your support request' }
    if (channel === 'email') yield* Fx.wait(sendMessage({ ...env, EMAIL_FROM: from }, 'cloudflare', message))
    else
      yield* Fx.wait(
        sendMessage(
          { ...env, TWILIO_FROM: from, TWILIO_MESSAGING_SERVICE_SID: undefined },
          'twilio',
          message,
        ),
      )
  })
}
