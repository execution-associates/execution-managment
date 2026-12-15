import { isObject, toHex } from './http'

export const maxEmailBytes = 20 * 1024 * 1024
export const emailHeaders = {
  timestamp: 'X-Execution-Email-Timestamp',
  metadata: 'X-Execution-Email-Metadata',
  hash: 'X-Execution-Email-Digest',
  signature: 'X-Execution-Email-Signature',
}

export interface EmailMetadata {
  sender: string
  recipient: string
  subject: string
  contentType: string
  transferEncoding: string
}

export function emailMetadata(
  message: Pick<ForwardableEmailMessage, 'from' | 'to' | 'headers'>,
): EmailMetadata {
  return {
    sender: message.from.slice(0, 512),
    recipient: message.to.slice(0, 512),
    subject: (message.headers.get('Subject') ?? '(No subject)').slice(0, 2_000),
    contentType: (message.headers.get('Content-Type') ?? '').slice(0, 512),
    transferEncoding: (message.headers.get('Content-Transfer-Encoding') ?? '').slice(0, 100),
  }
}

export function encodeMetadata(metadata: EmailMetadata) {
  const bytes = new TextEncoder().encode(JSON.stringify(metadata))
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

export function decodeMetadata(encoded: string): EmailMetadata | null {
  if (!/^[a-z0-9_-]{1,16000}$/i.test(encoded)) return null
  try {
    const bytes = Uint8Array.from(atob(encoded.replace(/-/g, '+').replace(/_/g, '/')), (char) =>
      char.charCodeAt(0),
    )
    const metadata: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    if (!isObject(metadata)) return null
    const { sender, recipient, subject, contentType, transferEncoding } = metadata
    if (
      typeof sender !== 'string' ||
      sender.length > 512 ||
      typeof recipient !== 'string' ||
      !recipient.length ||
      recipient.length > 512 ||
      typeof subject !== 'string' ||
      subject.length > 2_000 ||
      typeof contentType !== 'string' ||
      contentType.length > 512 ||
      typeof transferEncoding !== 'string' ||
      transferEncoding.length > 100
    )
      return null
    return { sender, recipient, subject, contentType, transferEncoding }
  } catch {
    return null
  }
}

export async function signEmail(secret: string, timestamp: string, metadata: string, payloadHash: string) {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(`execution-mail-v1\n${timestamp}\n${metadata}\n${payloadHash}`),
  )
  return toHex(signature)
}

export async function hashEmail(bytes: ArrayBuffer) {
  return toHex(await crypto.subtle.digest('SHA-256', bytes))
}
