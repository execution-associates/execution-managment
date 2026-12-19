import {
  emailHeaders,
  emailMetadata,
  encodeMetadata,
  hashEmail,
  maxEmailBytes,
  signEmail,
} from './email-signature'
import { readBoundedStream } from './http'
import { Effect } from 'effect'
import { attempt, run } from './effects'

interface RelayEnv {
  INBOUND_EMAIL_URL?: string
  INBOUND_EMAIL_SECRET?: string
}

const forward = Effect.fn('Relay.forward')(function* (message: ForwardableEmailMessage, env: RelayEnv) {
  const secret = env.INBOUND_EMAIL_SECRET
  if (!env.INBOUND_EMAIL_URL || !secret || secret.length < 32)
    return yield* Effect.fail(new Error('Email relay is not configured.'))
  const target = new URL(env.INBOUND_EMAIL_URL)
  if (
    target.protocol !== 'https:' ||
    target.pathname !== '/api/inbound' ||
    target.search ||
    target.username ||
    target.password
  ) {
    return yield* Effect.fail(new Error('Use an HTTPS inbound email endpoint.'))
  }
  if (message.rawSize > maxEmailBytes) {
    message.setReject('Message is too large.')
    return
  }
  const raw = yield* attempt(() => readBoundedStream(message.raw, maxEmailBytes))
  const metadata = encodeMetadata(emailMetadata(message))
  const timestamp = String(Date.now())
  const hash = yield* attempt(() => hashEmail(raw))
  const signature = yield* attempt(() => signEmail(secret, timestamp, metadata, hash))
  const response = yield* attempt(() =>
    fetch(target, {
      method: 'POST',
      body: raw,
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
      headers: {
        'Content-Type': 'message/rfc822',
        [emailHeaders.timestamp]: timestamp,
        [emailHeaders.metadata]: metadata,
        [emailHeaders.hash]: hash,
        [emailHeaders.signature]: signature,
      },
    }),
  )
  if (response.status === 404) {
    message.setReject('Recipient mailbox is unavailable.')
    return
  }
  if (response.status === 413) {
    message.setReject('Message exceeds the mailbox limit.')
    return
  }
  if (!response.ok) return yield* Effect.fail(new Error('The workspace could not accept the message.'))
})

export default {
  email(message, env) {
    return run(forward(message, env))
  },
} satisfies ExportedHandler<RelayEnv>
