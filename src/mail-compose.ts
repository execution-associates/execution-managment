import type { Message } from './model'

// Shared by the Inbox composer and the worker so both apply the same recipient,
// signature and conversation rules.

/** A combined cap across To, Cc and Bcc. Cloudflare allows 50. Manual mail stays well below that. */
export const maxMailRecipients = 20
export const maxSignatureLength = 1_000
export const signatureDelimiter = '-- '

/** Extra fields kept on stored email entries. Bcc stays only in the sender's own Sent copy. */
export interface MailMessage extends Message {
  formatted?: boolean
  cc?: string[]
  bcc?: string[]
  /** The received message this one replies to, in the same member mailbox. */
  replyToId?: string
}

const domainPattern = /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i
const localPattern = /^[a-z\d!#$%&'*+/=?^_\x60{|}~.-]+$/i

/** Returns a normalized bare address, or null. Display names and lists are rejected. */
export function mailAddress(value: string): string | null {
  const trimmed = value.trim()
  if (trimmed.length > 254) return null
  const [local, domain, extra] = trimmed.split('@')
  if (
    !domain ||
    extra !== undefined ||
    local.length > 64 ||
    !localPattern.test(local) ||
    !domainPattern.test(domain) ||
    local.startsWith('.') ||
    local.endsWith('.') ||
    local.includes('..')
  )
    return null
  return `${local}@${domain.toLowerCase()}`
}

/** Pulls the address out of `Name <address>` or returns the trimmed value. */
export function bareAddress(value: string) {
  return (value.match(/<([^<>]+)>\s*$/)?.[1] ?? value).trim()
}

/** Splits a typed list on commas, semicolons and whitespace. Empty entries are ignored. */
export function splitAddresses(value: string) {
  return value
    .split(/[,;\s]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

export type RecipientCheck =
  { ok: true; to: string; cc: string[]; bcc: string[] } | { ok: false; error: string; invalid?: string }

/**
 * Validates every recipient. Nothing is dropped: an invalid, repeated or excess
 * address fails the whole draft so the sender can fix it.
 */
export function checkRecipients(to: string, cc: string[] = [], bcc: string[] = []): RecipientCheck {
  const primary = mailAddress(to)
  if (!primary || splitAddresses(to).length !== 1)
    return { ok: false, error: 'Enter one valid address in To. Add other people in Cc or Bcc.', invalid: to }
  const seen = new Set([primary.toLowerCase()])
  const lists: [string[], string[]] = [[], []]
  for (const [index, list] of [cc, bcc].entries()) {
    for (const value of list) {
      const address = mailAddress(value)
      if (!address)
        return { ok: false, error: 'Check the address “' + value.slice(0, 254) + '”.', invalid: value }
      if (seen.has(address.toLowerCase()))
        return {
          ok: false,
          error: 'Each address can appear only once across To, Cc and Bcc.',
          invalid: value,
        }
      seen.add(address.toLowerCase())
      lists[index].push(address)
    }
  }
  if (seen.size > maxMailRecipients)
    return {
      ok: false,
      error: `Send to at most ${maxMailRecipients} people per email, including Cc and Bcc.`,
    }
  return { ok: true, to: primary, cc: lists[0], bcc: lists[1] }
}

/** Plain text only, no control characters except newlines and tabs. */
export function cleanSignature(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .trim()
  if (text.length > maxSignatureLength || /[\x00-\x08\x0b-\x1f\x7f‪-‮⁦-⁩]/.test(text)) return null
  return text
}

/** The block appended below a new message, using the standard `-- ` delimiter. */
export function signatureBlock(signature: string) {
  return signature ? '\n\n' + signatureDelimiter + '\n' + signature : ''
}

const replyPrefix = /^\s*(?:(?:re|fwd?|aw|wg|sv|vs|antw|tr|rif|enc)(?:\[\d+\])?\s*[:：]\s*)+/i

/** The subject without reply and forward prefixes, for grouping. */
export function baseSubject(subject: string) {
  let value = subject
  for (let i = 0; i < 10; i++) {
    const next = value.replace(replyPrefix, '')
    if (next === value) break
    value = next
  }
  return value.replace(/\s+/g, ' ').trim().toLowerCase()
}

/** The other party in a conversation, as seen from this member's mailbox. */
export function counterpart(message: Pick<Message, 'direction' | 'to' | 'from' | 'replyTo'>) {
  const value = message.direction === 'sent' ? message.to : (message.replyTo ?? message.from)
  return bareAddress(value).toLowerCase()
}

/**
 * Groups a member's messages into conversations: texts by number, email by
 * subject (ignoring Re:/Fwd:) and the other party. A reply always matches its
 * original because replies go to the Reply-To address or sender.
 */
export function threadKey(
  message: Pick<Message, 'direction' | 'to' | 'from' | 'replyTo' | 'subject' | 'channel' | 'threadRoot'>,
) {
  if (message.threadRoot) return 'rfc822\n' + message.threadRoot
  if (message.channel === 'sms') return 'sms\n' + counterpart(message)
  return 'email\n' + baseSubject(message.subject) + '\n' + counterpart(message)
}

export interface Conversation<T extends Message = Message> {
  key: string
  latest: T
  messages: T[]
  unread: number
}

/** Newest conversation first. Messages within a conversation are oldest first. */
export function conversations<T extends Message>(messages: T[]): Conversation<T>[] {
  const groups = new Map<string, T[]>()
  for (const message of messages) {
    const key = threadKey(message)
    const list = groups.get(key)
    if (list) list.push(message)
    else groups.set(key, [message])
  }
  return [...groups]
    .map(([key, list]) => {
      const ordered = [...list].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      return {
        key,
        messages: ordered,
        latest: ordered[ordered.length - 1],
        unread: ordered.filter((item) => item.direction !== 'sent' && !item.read).length,
      }
    })
    .sort((a, b) => b.latest.createdAt.localeCompare(a.latest.createdAt))
}

/**
 * Reply-all recipients, excluding the member. The original sender (or Reply-To)
 * goes in To; everyone else visible on the original goes in Cc. Bcc is never
 * copied, since other recipients must not learn about it.
 */
export function replyAllRecipients(
  message: Pick<MailMessage, 'direction' | 'to' | 'from' | 'replyTo' | 'cc'>,
  me: string,
  visible: string[] = [],
  identities: string[] = [],
) {
  const self = me.trim().toLowerCase()
  const to = counterpart(message)
  const seen = new Set([self, to, ...identities.map((a) => a.toLowerCase())])
  const cc: string[] = []
  for (const value of [message.direction === 'sent' ? '' : message.to, ...(message.cc ?? []), ...visible]) {
    const address = mailAddress(bareAddress(value))
    if (!address || seen.has(address.toLowerCase())) continue
    seen.add(address.toLowerCase())
    cc.push(address)
  }
  return { to, cc }
}
