import { requireAdmin } from './auth'
import { canAccess, type AuthContext, type Env } from './platform'
import { digest, HttpError, json, isObject, readBody, readJsonObject } from './http'
import { maxEmailBytes, hashEmail } from './email-signature'
import { emailPreview, stageFile } from './files'
import { parseHeaderBlock, messageIds } from './mail-thread'
import { quotaSql, quotaArgs, usedBytes } from './storage-quota'
import type { Message } from '../src/model'

function label(v: unknown, max = 512): v is string {
  return typeof v === 'string' && v.length <= max && !!v.trim() && !/[\x00-\x1f\x7f]/.test(v)
}
function metadata(encoded: string | null) {
  let m: unknown
  try {
    if (!encoded || encoded.length > 12000) throw Error()
    m = JSON.parse(decodeURIComponent(encoded))
  } catch {
    throw new HttpError(400, 'Missing or invalid X-Mail-Metadata.')
  }
  if (
    !isObject(m) ||
    !label(m.sourceId) ||
    !label(m.memberId, 100) ||
    !label(m.date, 50) ||
    !/^\d{4}-\d\d-\d\dT.+(?:Z|[+-]\d\d:\d\d)$/.test(m.date) ||
    !Number.isFinite(Date.parse(m.date)) ||
    typeof m.read !== 'boolean' ||
    typeof m.flagged !== 'boolean' ||
    (m.direction !== 'sent' && m.direction !== 'received') ||
    !label(m.role, 12) ||
    !['inbox', 'sent', 'drafts', 'archive', 'trash', 'junk', 'other'].includes(m.role) ||
    !label(m.folder) ||
    (m.folders !== undefined &&
      (!Array.isArray(m.folders) || m.folders.length > 50 || !m.folders.every((x) => label(x)))) ||
    (m.recipient !== undefined && !label(m.recipient, 320))
  )
    throw new HttpError(400, 'Invalid historical message metadata.')
  return {
    memberId: m.memberId,
    sourceId: m.sourceId,
    role: m.role,
    labels: [...new Set<string>([m.folder, ...(m.folders ?? [])])],
    date: new Date(m.date).toISOString(),
    read: m.read,
    flagged: m.flagged,
    sent: m.direction === 'sent',
    recipient: m.recipient,
  }
}
function memberFor(auth: AuthContext, id: unknown) {
  const member = auth.state.workspace.members.find((m) => m.id === id && m.active && canAccess(m, 'Inbox'))
  if (!member) throw new HttpError(404, 'Active member with Inbox access required.')
  return member
}
export async function archiveRoute(request: Request, env: Env, auth: AuthContext) {
  requireAdmin(auth)
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST.')
  if (new URL(request.url).pathname.endsWith('/check')) {
    const { memberId, keys } = await readJsonObject(request)
    const member = memberFor(auth, memberId)
    if (
      !Array.isArray(keys) ||
      keys.length > 100 ||
      !keys.every((k) => typeof k === 'string' && /^[a-f0-9]{64}$/.test(k))
    )
      throw new HttpError(400, 'Check up to 100 source hashes.')
    const rows = await env.DB.prepare(
      'SELECT source_hash,fingerprint FROM mail_imports WHERE member_id=? AND source_hash IN (SELECT value FROM json_each(?))',
    )
      .bind(member.id, JSON.stringify(keys))
      .all<{ source_hash: string; fingerprint: string }>()
    return json({
      version: 1,
      used: await usedBytes(env, member.id),
      limit: member.quotaGB * 1024 ** 3,
      receipts: Object.fromEntries(rows.results.map((r) => [r.source_hash, r.fingerprint])),
    })
  }
  if (request.headers.get('content-type') !== 'message/rfc822')
    throw new HttpError(415, 'Supply raw message/rfc822.')
  const encoded = request.headers.get('X-Mail-Metadata')
  const m = metadata(encoded)
  const member = memberFor(auth, m.memberId)
  const raw = await readBody(request, maxEmailBytes)
  if (!raw.byteLength) throw new HttpError(400, 'Empty original message.')
  const source = await digest(m.sourceId)
  const hash = await hashEmail(raw)
  const fingerprint = await digest(encoded + '\n' + hash)
  const existing = async () => {
    const row = await env.DB.prepare(
      'SELECT fingerprint FROM mail_imports WHERE member_id=? AND source_hash=?',
    )
      .bind(member.id, source)
      .first<{ fingerprint: string }>()
    if (row && row.fingerprint !== fingerprint)
      throw new HttpError(409, 'This source ID already has different content or metadata.')
    return !!row
  }
  if (await existing()) return json({ imported: false })
  // Concurrent imports must not replace the same blob before the receipt decides
  // which attempt wins. The losing blob stays in file_cleanup for the sweeper.
  const attempt = crypto.randomUUID()
  const id = await digest('archive\n' + member.id + '\n' + source + '\n' + hash + '\n' + attempt)
  const headers = parseHeaderBlock(new TextDecoder().decode(raw.slice(0, 128 * 1024)))
  if (!headers.size) throw new HttpError(400, 'No message headers. Check the export.')
  const root = ['references', 'in-reply-to', 'message-id'].flatMap((k) => messageIds(headers.get(k)))[0]
  const to = m.recipient || headers.get('to')?.slice(0, 1000) || ''
  const preview = await emailPreview(raw, {
    sender: '',
    recipient: to,
    subject: headers.get('subject')?.slice(0, 512) || '(No subject)',
    contentType: '',
    transferEncoding: '',
  })
  const message: Message = {
    id,
    memberId: member.id,
    from: headers.get('from')?.slice(0, 512) || (m.sent ? member.email : ''),
    to,
    ...preview,
    createdAt: m.date,
    read: m.read,
    flagged: m.flagged,
    sourceFolders: m.labels,
    sourceRole: m.role,
    fileIds: [id],
    ...(root ? { threadRoot: await digest(root) } : {}),
    ...(m.sent ? { direction: 'sent' } : {}),
  }
  const folder = ['archive', 'trash', 'drafts', 'junk'].includes(m.role) ? m.role : 'inbox'
  const quota = member.quotaGB * 1024 ** 3
  if ((await usedBytes(env, member.id)) + raw.byteLength > quota)
    throw new HttpError(413, 'Recipient mailbox is full.')
  await stageFile(env, id, raw)
  // One transaction. The unique attempt prevents a concurrent replay from committing
  // any rows belonging to a different request. No workspace write or delivery hooks.
  const guard = 'EXISTS(SELECT 1 FROM mail_imports WHERE message_id=? AND attempt=?)'
  const [receipt] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO mail_imports(member_id,source_hash,fingerprint,attempt,message_id)
      SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM workspace_state WHERE id=1 AND revision=?)
      AND EXISTS(SELECT 1 FROM member_sessions WHERE token_hash=? AND revoked_at IS NULL AND expires_at>?)
      AND (${quotaSql})+?<=? ON CONFLICT(member_id,source_hash) DO NOTHING`,
    ).bind(
      member.id,
      source,
      fingerprint,
      attempt,
      id,
      auth.state.revision,
      auth.sessionHash,
      new Date().toISOString(),
      ...quotaArgs(member.id),
      raw.byteLength,
      quota,
    ),
    env.DB.prepare(
      "INSERT INTO workspace_files(id,owner_id,name,media_type,size,created_at,drive_shared) SELECT ?,?,'original-message.eml','message/rfc822',?,?,NULL WHERE " +
        guard,
    ).bind(id, member.id, raw.byteLength, m.date, id, attempt),
    env.DB.prepare(
      'INSERT INTO mailbox(id,member_id,sent,is_read,message,folder) SELECT ?,?,?,?,?,? WHERE ' + guard,
    ).bind(id, member.id, +m.sent, +m.read, JSON.stringify(message), folder, id, attempt),
    env.DB.prepare(
      'INSERT INTO mail_import_labels(member_id,label,message_id) SELECT ?,value,? FROM json_each(?) WHERE ' + guard,
    ).bind(member.id, id, JSON.stringify(m.labels), id, attempt),
    env.DB.prepare(
      'DELETE FROM file_cleanup WHERE id=? AND EXISTS(SELECT 1 FROM workspace_files WHERE id=?)',
    ).bind(id, id),
  ])
  if (!receipt.meta.changes && !(await existing()))
    throw new HttpError(409, 'Check session and quota and retry this batch.')
  return json({ imported: !!receipt.meta.changes })
}
