import { canAccess } from './access'
import { HttpError, json, readJsonObject, requiredText } from './http'
import type { AuthContext, Env } from './platform'
import type { Message } from '../src/model'

const mailboxChannel = "coalesce(json_extract(message, '$.channel'), 'email')"
const receivedAt =
  "coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', json_extract(message, '$.createdAt')), '1970-01-01T00:00:00.000Z')"
const acceptedAt = "strftime('%Y-%m-%dT%H:%M:%fZ', updated_at / 1000.0, 'unixepoch')"
const pageSize = 30

// The channel-aware feed orders both sources by UTC time, then by a stable, source-specific key.
// Callers without a channel keep their original numeric mailbox positions.
function readCursor(value: string | null, unified: boolean) {
  if (value === null) return null
  if (unified) {
    const stamp = value.slice(0, 24)
    const date = new Date(stamp)
    if (
      Number.isFinite(date.getTime()) &&
      date.toISOString() === stamp &&
      /^(m\d{20}|w[\w.-]{1,100})$/.test(value.slice(24))
    )
      return value
  } else {
    const position = Number(value)
    if (Number.isSafeInteger(position) && position > 0) return position
  }
  throw new HttpError(400, 'Invalid mailbox cursor.')
}

function searchFilter(fields: string[], search: string, params: (string | number)[]) {
  const matches = fields.map((field) => `instr(lower(${field}), lower(?)) > 0`)
  params.push(...fields.map(() => search))
  return `(${matches.join(' OR ')})`
}

export async function mailboxRoute(request: Request, env: Env, auth: AuthContext) {
  const { member } = auth
  if (!canAccess(member, 'Inbox')) throw new HttpError(403, 'Inbox access is required.')
  const url = new URL(request.url)
  if (request.method === 'POST' && url.pathname === '/api/mail') {
    const input = await readJsonObject(request)
    const id = requiredText(input.id, 'message', 100)
    if (typeof input.read !== 'boolean') throw new HttpError(400, 'Choose a read status.')
    const result = await env.DB.prepare('UPDATE mailbox SET is_read=? WHERE id=? AND member_id=? AND sent=0')
      .bind(input.read ? 1 : 0, id, member.id)
      .run()
    if (!result.meta.changes) throw new HttpError(404, 'Message unavailable.')
    return json({ ok: true })
  }
  if (request.method !== 'GET') throw new HttpError(405, 'Use GET.')
  const unified = url.searchParams.has('channel')
  const channel = url.searchParams.get('channel') ?? 'all'
  const folder = url.searchParams.get('folder') ?? 'all'
  const before = readCursor(url.searchParams.get('before'), unified)
  const search = url.searchParams.get('search')?.trim() ?? ''
  if (
    !['all', 'email', 'sms'].includes(channel) ||
    search.length > 200 ||
    !['all', 'messages', 'read', 'unread', 'sent'].includes(folder)
  )
    throw new HttpError(400, 'Invalid mailbox filter.')
  const filters = ['member_id=?']
  const params: (number | string)[] = [member.id]
  if (channel !== 'all') {
    filters.push(mailboxChannel + '=?')
    params.push(channel)
  }
  const count = await env.DB.prepare(
    'SELECT count(*) AS total FROM mailbox WHERE sent=0 AND is_read=0 AND ' + filters.join(' AND '),
  )
    .bind(...params)
    .first<{ total: number }>()
  const unread = count?.total ?? 0
  if (url.pathname === '/api/mail/count') return json({ unread })
  if (folder !== 'messages') {
    filters.push('sent=?')
    params.push(folder === 'sent' ? 1 : 0)
  }
  if (folder === 'read' || folder === 'unread') {
    filters.push('is_read=?')
    params.push(folder === 'read' ? 1 : 0)
  }
  if (search) {
    const fields = ['from', 'to', 'subject', 'body'].map((field) => `json_extract(message, '$.${field}')`)
    filters.push(searchFilter(fields, search, params))
  }
  const key = unified ? `${receivedAt} || printf('m%020d',position)` : 'position'
  let feed = `SELECT ${key} AS sort_key, is_read, message FROM mailbox WHERE ${filters.join(' AND ')}`

  // Outbox entries belong to the company. Never include them in a team member's private mailbox.
  if (unified && member.role === 'admin' && (folder === 'messages' || folder === 'sent')) {
    const workflowFilters = ["status='accepted'", "channel IN ('email', 'sms')"]
    params.push(member.id)
    if (channel !== 'all') {
      workflowFilters.push('channel=?')
      params.push(channel)
    }
    if (search)
      workflowFilters.push(searchFilter(['rule_name', 'recipient', 'subject', 'body'], search, params))
    feed += `
      UNION ALL
      SELECT ${acceptedAt} || 'w' || id, 1, json_object(
        'id', 'workflow:' || id, 'memberId', ?, 'channel', channel, 'provider', provider,
        'workflow', rule_name, 'from', rule_name, 'to', recipient, 'direction', 'sent',
        'subject', subject, 'body', body, 'createdAt', ${acceptedAt}, 'fileIds', json_array()
      ) FROM automation_outbox WHERE ${workflowFilters.join(' AND ')}`
  }
  if (before !== null) params.push(before)
  const { results } = await env.DB.prepare(
    `SELECT * FROM (${feed}) ${before === null ? '' : 'WHERE sort_key < ?'}
     ORDER BY sort_key DESC LIMIT ${pageSize + 1}`,
  )
    .bind(...params)
    .all<{ sort_key: number | string; is_read: number; message: string }>()
  const messages = results
    .slice(0, pageSize)
    .map((row) => ({ ...(JSON.parse(row.message) as Message), read: !!row.is_read }))
  return json({ messages, unread, next: results.length > pageSize ? results[pageSize - 1].sort_key : null })
}
