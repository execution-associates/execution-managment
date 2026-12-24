import type { MailMessage } from '../src/mail-compose'
import type { Env } from './platform'

const headLimit = 64 * 1024
const maxReferences = 20
const messageIdPattern = /^<[^<>\s@]{1,250}@[^<>\s@]{1,250}>$/

/** Reads the header block of a stored .eml and returns unfolded header values by lowercase name. */
export function parseHeaderBlock(head: string) {
  const end = head.search(/\r?\n\r?\n/)
  const block = (end < 0 ? head : head.slice(0, end)).replace(/\r?\n[ \t]+/g, ' ')
  const headers = new Map<string, string>()
  for (const line of block.split(/\r?\n/)) {
    const colon = line.indexOf(':')
    if (colon < 1) continue
    const name = line.slice(0, colon).trim().toLowerCase()
    if (!headers.has(name)) headers.set(name, line.slice(colon + 1).trim())
  }
  return headers
}

export function messageIds(value: string | undefined) {
  return (value?.match(/<[^<>\s]+>/g) ?? []).filter((id) => messageIdPattern.test(id))
}

/** In-Reply-To and References for a reply, from the original's own headers. Never from the browser. */
export function replyHeaders(headers: Map<string, string>): Record<string, string> | undefined {
  const [id] = messageIds(headers.get('message-id'))
  if (!id) return undefined
  const chain = [...messageIds(headers.get('references')), id].filter(
    (value, index, all) => all.indexOf(value) === index,
  )
  // Keep the root and the most recent entries, within Cloudflare's custom-header budget.
  const references = chain.length > maxReferences ? [chain[0], ...chain.slice(-(maxReferences - 1))] : chain
  return { 'In-Reply-To': id, References: references.join(' ') }
}

/**
 * Finds the received email in this member's own mailbox and reads its threading headers.
 * Threading is best effort: an unavailable original sends a plain reply instead.
 */
export async function threadingHeaders(env: Env, memberId: string, replyToId: string) {
  const row = await env.DB.prepare('SELECT message FROM mailbox WHERE id=? AND member_id=? AND sent=0')
    .bind(replyToId, memberId)
    .first<{ message: string }>()
  if (!row) return null
  const original = JSON.parse(row.message) as MailMessage
  if ((original.channel ?? 'email') !== 'email' || !original.fileIds.includes(original.id))
    return { headers: undefined }
  try {
    const stored = await env.DB.prepare(
      'SELECT coalesce(blob_id,id) AS key FROM workspace_files WHERE id=? AND owner_id=?',
    )
      .bind(original.id, memberId)
      .first<{ key: string }>()
    if (!stored) return { headers: undefined }
    const object = await env.FILES.get('workspace/' + stored.key, { range: { offset: 0, length: headLimit } })
    if (!object) return { headers: undefined }
    // The VM's stored objects offer only a stream.
    const head = new TextDecoder().decode(await new Response(object.body).arrayBuffer())
    return { headers: replyHeaders(parseHeaderBlock(head.slice(0, headLimit))) }
  } catch {
    return { headers: undefined }
  }
}
