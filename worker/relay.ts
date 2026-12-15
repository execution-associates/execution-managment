import {
  emailHeaders,
  emailMetadata,
  encodeMetadata,
  hashEmail,
  maxEmailBytes,
  signEmail,
} from './email-signature'
import { readBoundedStream } from './http'

interface RelayEnv {
  INBOUND_EMAIL_URL?: string
  INBOUND_EMAIL_SECRET?: string
}

export default {
  async email(message, env) {
    const secret = env.INBOUND_EMAIL_SECRET
    if (!env.INBOUND_EMAIL_URL || !secret || secret.length < 32)
      throw new Error('Email relay is not configured.')
    const target = new URL(env.INBOUND_EMAIL_URL)
    if (
      target.protocol !== 'https:' ||
      target.pathname !== '/api/inbound' ||
      target.search ||
      target.username ||
      target.password
    ) {
      throw new Error('Use an HTTPS inbound email endpoint.')
    }
    if (message.rawSize > maxEmailBytes) {
      message.setReject('Message is too large.')
      return
    }
    const raw = await readBoundedStream(message.raw, maxEmailBytes)
    const metadata = encodeMetadata(emailMetadata(message))
    const timestamp = String(Date.now())
    const hash = await hashEmail(raw)
    const signature = await signEmail(secret, timestamp, metadata, hash)
    const response = await fetch(target, {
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
    })
    if (response.status === 404) {
      message.setReject('Recipient mailbox is unavailable.')
      return
    }
    if (response.status === 413) {
      message.setReject('Message exceeds the mailbox limit.')
      return
    }
    if (!response.ok) throw new Error('The workspace could not accept the message.')
  },
} satisfies ExportedHandler<RelayEnv>
