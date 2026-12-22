import { canAccess } from './access'
import { HttpError, json, readJsonObject, requiredText } from './http'
import type { AuthContext, Env } from './platform'
import type { Message } from '../src/model'
import { baseSubject, cleanSignature, maxSignatureLength, threadKey } from '../src/mail-compose'

const mailboxChannel = "coalesce(json_extract(message, '$.channel'), 'email')"
const receivedAt =
  "coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', json_extract(message, '$.createdAt')), '1970-01-01T00:00:00.000Z')"
const acceptedAt = "strftime('%Y-%m-%dT%H:%M:%fZ', updated_at / 1000.0, 'unixepoch')"
const pageSize = 30
const threadScan = 200
const threadLimit = 50

function missingTable(error: unknown) {
  return error instanceof Error && /no such table/i.test(error.message)
}

// Signatures live in their own table (migration 0025). Before it is applied, reads return
// an empty signature and saving explains what is missing.
async function signatureRoute(request: Request, env: Env, memberId: string, input?: Record<string, unknown>) {
  if (request.method === 'GET') {
    try {
      const row = await env.DB.prepare('SELECT signature FROM mail_signatures WHERE member_id=?')
        .bind(memberId)
        .first<{ signature: string }>()
      return json({ signature: row?.signature ?? '', available: true })
    } catch (error) {
      if (missingTable(error)) return json({ signature: '', available: false })
      throw error
    }
  }
  const signature = cleanSignature(input?.signature)
  if (signature === null)
    throw new HttpError(
      400,
      `Use plain text of up to ${maxSignatureLength.toLocaleString('en-US')} characters.`,
    )
  try {
    if (signature)
      await env.DB.prepare(
        `INSERT INTO mail_signatures(member_id,signature,updated_at) VALUES(?,?,?)
         ON CONFLICT(member_id) DO UPDATE SET signature=excluded.signature, updated_at=excluded.updated_at`,
      )
        .bind(memberId, signature, Date.now())
        .run()
    else await env.DB.prepare('DELETE FROM mail_signatures WHERE member_id=?').bind(memberId).run()
  } catch (error) {
    if (missingTable(error))
      throw new HttpError(
        503,
        'Signatures need the latest database migration. Ask an administrator to apply it.',
      )
    throw error
  }
  return json({ ok: true, signature })
}

// A conversation: this member's own messages with the same base subject and other party.
async function threadRoute(env: Env, memberId: string, id: string) {
  const anchor = await env.DB.prepare(
    'SELECT is_read, message, folder FROM mailbox WHERE id=? AND member_id=?',
  )
    .bind(id, memberId)
    .first<{ is_read: number; message: string; folder: string }>()
  if (!anchor) throw new HttpError(404, 'Message unavailable.')
  const first = JSON.parse(anchor.message) as Message
  if (first.threadRoot) {
    const { results } = await env.DB.prepare(
      `SELECT message,is_read,folder FROM mailbox WHERE member_id=? AND json_extract(message,'$.threadRoot')=?
      AND (folder='trash')=(?='trash') ORDER BY json_extract(message,'$.createdAt') DESC LIMIT ?`,
    )
      .bind(memberId, first.threadRoot, anchor.folder, threadLimit + 1)
      .all<{ message: string; is_read: number; folder: string }>()
    return json({
      messages: results
        .slice(0, threadLimit)
        .reverse()
        .map((r) => ({ ...JSON.parse(r.message), read: !!r.is_read, mailFolder: r.folder })),
      truncated: results.length > threadLimit,
    })
  }
  const key = threadKey(first)
  // Narrow with the longest word of the base subject, then compare exact keys.
  const word = baseSubject(first.subject)
    .split(' ')
    .reduce((longest, part) => (part.length > longest.length ? part : longest), '')
  const sms = first.channel === 'sms'
  const filter = sms
    ? `${mailboxChannel}='sms'`
    : `${mailboxChannel}='email' AND instr(lower(json_extract(message,'$.subject')), ?) > 0`
  const { results } = await env.DB.prepare(
    `SELECT is_read, message FROM mailbox WHERE member_id=? AND folder=? AND ${filter} ORDER BY position DESC LIMIT ${threadScan}`,
  )
    .bind(...(sms ? [memberId, anchor.folder] : [memberId, anchor.folder, word]))
    .all<{ is_read: number; message: string }>()
  const messages = results
    .map((row) => ({ ...(JSON.parse(row.message) as Message), read: !!row.is_read }))
    .filter((message) => threadKey(message) === key)
    .slice(0, threadLimit)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  return json({ messages, truncated: results.length === threadScan })
}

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
    if ('signature' in input) return signatureRoute(request, env, member.id, input)
    const id = requiredText(input.id, 'message', 100)
    if (typeof input.flagged === 'boolean') {
      const result = await env.DB.prepare(
        "UPDATE mailbox SET message=json_set(message,'$.flagged',json(?)) WHERE id=? AND member_id=?",
      )
        .bind(JSON.stringify(input.flagged), id, member.id)
        .run()
      if (!result.meta.changes) throw new HttpError(404, 'Message unavailable.')
      return json({ ok: true })
    }
    if (input.move === 'purge') {
      const target = "EXISTS(SELECT 1 FROM mailbox WHERE id=? AND member_id=? AND folder='trash')"
      const original =
        "id=? AND owner_id=? AND media_type='message/rfc822' AND drive_shared IS NULL AND " + target
      const [, , deleted] = await env.DB.batch([
        env.DB.prepare(
          'INSERT OR IGNORE INTO file_cleanup(id,delete_after) SELECT id,? FROM workspace_files WHERE ' +
            original,
        ).bind(new Date(Date.now() + 1800000).toISOString(), id, member.id, id, member.id),
        env.DB.prepare('DELETE FROM workspace_files WHERE ' + original).bind(id, member.id, id, member.id),
        env.DB.prepare("DELETE FROM mailbox WHERE id=? AND member_id=? AND folder='trash'").bind(
          id,
          member.id,
        ),
      ])
      if (!deleted.meta.changes) throw new HttpError(404, 'Message unavailable.')
      return json({ ok: true })
    }
    if (input.move !== undefined) {
      if (!['archive', 'trash', 'inbox'].includes(String(input.move)) || typeof input.move !== 'string')
        throw new HttpError(400, 'Invalid folder.')
      const changed = await env.DB.prepare('UPDATE mailbox SET folder=? WHERE member_id=? AND id=?')
        .bind(input.move, member.id, id)
        .run()
      if (!changed.meta.changes) throw new HttpError(404, 'Message unavailable.')
      return json({ ok: true })
    }
    if (typeof input.read !== 'boolean') throw new HttpError(400, 'Choose a read status.')
    const result = await env.DB.prepare('UPDATE mailbox SET is_read=? WHERE id=? AND member_id=? AND sent=0')
      .bind(input.read ? 1 : 0, id, member.id)
      .run()
    if (!result.meta.changes) throw new HttpError(404, 'Message unavailable.')
    return json({ ok: true })
  }
  if (request.method !== 'GET') throw new HttpError(405, 'Use GET.')
  if (url.pathname === '/api/mail' && url.searchParams.has('signature'))
    return signatureRoute(request, env, member.id)
  if (url.pathname === '/api/mail' && url.searchParams.has('folders')) {
    const { results } = await env.DB.prepare(
      'SELECT DISTINCT label FROM mail_import_labels WHERE member_id=? ORDER BY label COLLATE NOCASE',
    )
      .bind(member.id)
      .all<{ label: string }>()
    return json({ folders: results.map((r) => r.label) })
  }
  const thread = url.searchParams.get('thread')
  if (url.pathname === '/api/mail' && thread !== null) {
    if (!/^[\w:.-]{1,100}$/.test(thread)) throw new HttpError(400, 'Invalid message.')
    return threadRoute(env, member.id, thread)
  }
  const unified = url.searchParams.has('channel')
  const channel = url.searchParams.get('channel') ?? 'all'
  const folder = url.searchParams.get('folder') ?? 'all'
  const before = readCursor(url.searchParams.get('before'), unified)
  const search = url.searchParams.get('search')?.trim() ?? ''
  if (
    !['all', 'email', 'sms'].includes(channel) ||
    search.length > 200 ||
    ![
      'all',
      'messages',
      'read',
      'unread',
      'sent',
      'archive',
      'trash',
      'flagged',
      'source',
      'drafts',
      'junk',
    ].includes(folder)
  )
    throw new HttpError(400, 'Invalid mailbox filter.')
  const stored = ['archive', 'trash', 'drafts', 'junk', 'source', 'flagged'].includes(folder)
  const filters = ['member_id=?', 'folder=?']
  const params: (number | string)[] = [member.id, 'inbox']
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
  if (folder === 'source' || folder === 'flagged') {
    filters.splice(1, 1)
    params.splice(1, 1)
    if (folder === 'source') {
      const label = url.searchParams.get('label')
      if (!label || label.length > 512) throw new HttpError(400, 'Choose a source folder.')
      filters.push('id IN (SELECT message_id FROM mail_import_labels WHERE member_id=? AND label=?)')
      params.push(member.id, label)
    } else filters.push("folder!='trash' AND json_extract(message,'$.flagged')=1")
  } else if (stored) params[1] = folder
  if (!stored && folder !== 'messages') {
    filters.push('sent=?')
    params.push(folder === 'sent' ? 1 : 0)
  }
  if (folder === 'read' || folder === 'unread') {
    filters.push('is_read=?')
    params.push(folder === 'read' ? 1 : 0)
  }
  if (search) {
    // Cc and Bcc are searchable only within the member's own mailbox, which is the only scope here.
    const fields = ['from', 'to', 'subject', 'body'].map((field) => `json_extract(message, '$.${field}')`)
    fields.push(`coalesce(json_extract(message, '$.cc'), '')`, `coalesce(json_extract(message, '$.bcc'), '')`)
    filters.push(searchFilter(fields, search, params))
  }
  const key = unified ? `${receivedAt} || printf('m%020d',position)` : 'position'
  let feed = `SELECT ${key} AS sort_key, is_read, json_set(message,'$.mailFolder',folder) AS message FROM mailbox WHERE ${filters.join(' AND ')}`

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
