import { limits } from '../src/team-chat'
import { fileName, fileObject, safeType } from './file-catalog'
import { fileRange, inlineTypes, readUpload } from './files'
import { HttpError, json } from './http'
import type { AuthContext, Env } from './platform'
import { quotaArgs, quotaSql } from './storage-quota'
import { conversationFor, guardOf, scopeOf, visible, type ChatAuth } from './chat-access'

const unsentLifetime = 24 * 3600_000
const sendWindow = unsentLifetime - 3600_000
const pending = '(SELECT coalesce(sum(size),0) FROM chat_files WHERE owner_id=? AND message_id IS NULL)'

export async function uploadChatFile(request: Request, env: Env, auth: ChatAuth, conversationId: string) {
  const gate = guardOf(auth)
  const conversation = await conversationFor(env, auth, conversationId)
  if (conversation.archived_at) throw new HttpError(409, 'This channel is archived.')
  const { upload } = await readUpload(request, limits.fileBytes).catch((error) => {
    if (error instanceof HttpError && error.status === 413)
      throw new HttpError(413, 'Files here can be up to 20 MB. Add larger ones in Files.')
    throw error
  })
  if (!upload.size) throw new HttpError(400, 'This file is empty.')
  const { member } = auth
  const file = {
    id: crypto.randomUUID(),
    name: fileName(upload.name),
    type: safeType(upload.type),
    size: upload.size,
  }
  const now = Date.now()
  // Register cleanup first. A file that is never sent disappears with it.
  const [, saved] = await env.DB.batch([
    env.DB.prepare('INSERT INTO file_cleanup(id,delete_after) VALUES(?,?)').bind(
      file.id,
      new Date(now + unsentLifetime).toISOString(),
    ),
    env.DB.prepare(
      `INSERT INTO chat_files(id,conversation_id,owner_id,name,media_type,size,created_at)
       SELECT ?,?,?,?,?,?,? WHERE ${gate.sql} AND ${quotaSql}+${pending}+?<=?`,
    ).bind(
      file.id,
      conversation.id,
      member.id,
      file.name,
      file.type,
      file.size,
      now,
      ...gate.params,
      ...quotaArgs(member.id),
      member.id,
      file.size,
      member.quotaGB * 1024 ** 3,
    ),
  ])
  if (saved.meta.changes !== 1) {
    await env.DB.prepare('DELETE FROM file_cleanup WHERE id=?').bind(file.id).run()
    throw new HttpError(413, 'The file exceeds your storage quota.')
  }
  try {
    await env.FILES.put('workspace/' + file.id, upload)
  } catch (error) {
    await discard(env, auth, file.id)
    throw error
  }
  return json({ file }, 201)
}
async function discard(env: Env, auth: AuthContext, id: string) {
  const [removed] = await env.DB.batch([
    env.DB.prepare('DELETE FROM chat_files WHERE id=? AND owner_id=? AND message_id IS NULL').bind(
      id,
      auth.member.id,
    ),
    env.DB.prepare(
      `UPDATE file_cleanup SET delete_after=? WHERE id=? AND NOT EXISTS(SELECT 1 FROM chat_files WHERE id=?)
       AND NOT EXISTS(SELECT 1 FROM workspace_files WHERE id=?)`,
    ).bind(new Date().toISOString(), id, id, id),
  ])
  return removed.meta.changes === 1
}
export async function chatFile(request: Request, env: Env, auth: ChatAuth, id: string) {
  if (request.method === 'DELETE') {
    if (!(await discard(env, auth, id))) throw new HttpError(404, 'File not found.')
    return json({ ok: true })
  }
  if (request.method !== 'GET' && request.method !== 'HEAD')
    throw new HttpError(405, 'Use GET, HEAD or DELETE.')
  const { member } = auth
  // Unsent uploads belong to their owner alone. Sent files follow the conversation.
  const file = await env.DB.prepare(
    `SELECT f.name,f.media_type,f.size FROM chat_files f JOIN chat_conversations c ON c.id=f.conversation_id
     WHERE f.id=? AND ${visible} AND (f.message_id IS NOT NULL OR f.owner_id=?)`,
  )
    .bind(id, scopeOf(auth), member.id)
    .first<{ name: string; media_type: string; size: number }>()
  if (!file) throw new HttpError(404, 'File not found.')
  const range = fileRange(request.headers.get('Range'), file.size)
  if (range === null)
    return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + file.size } })
  const type = inlineTypes.has(file.media_type) ? file.media_type : 'application/octet-stream'
  const inline = type !== 'application/octet-stream' && !new URL(request.url).searchParams.has('download')
  const headers = new Headers({
    'Content-Type': type,
    'Content-Disposition':
      (inline ? 'inline' : 'attachment') +
      "; filename*=UTF-8''" +
      encodeURIComponent(file.name.toWellFormed()).replace(
        /['()*]/g,
        (value) => '%' + value.charCodeAt(0).toString(16),
      ),
    'Content-Length': String(range?.length ?? file.size),
    'Cache-Control': 'private, no-store',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'X-Content-Type-Options': 'nosniff',
    'Accept-Ranges': 'bytes',
  })
  if (range)
    headers.set('Content-Range', `bytes ${range.offset}-${range.offset + range.length - 1}/${file.size}`)
  const status = range ? 206 : 200
  if (request.method === 'HEAD') return new Response(null, { headers, status })
  const object = await fileObject(env, id, range)
  if (!object || !('body' in object)) throw new HttpError(404, 'File not found.')
  return new Response(object.body, { headers, status })
}

// Statements that attach uploads to a message committed earlier in the same batch.
export function readyFiles(ids: string[], conversationId: string, ownerId: string) {
  return {
    sql: `(SELECT count(*) FROM chat_files WHERE id IN (SELECT value FROM json_each(?)) AND conversation_id=?
      AND owner_id=? AND message_id IS NULL AND created_at>?)=?`,
    params: [JSON.stringify(ids), conversationId, ownerId, Date.now() - sendWindow, ids.length],
  }
}
export function attachFiles(env: Env, ids: string[], messageId: string, writeId: string) {
  if (!ids.length) return []
  const list = JSON.stringify(ids)
  const written = 'EXISTS(SELECT 1 FROM chat_messages WHERE id=? AND write_id=?)'
  return [
    env.DB.prepare(
      `INSERT INTO workspace_files(id,owner_id,name,media_type,size,created_at,drive_shared)
       SELECT id,owner_id,name,media_type,size,strftime('%Y-%m-%dT%H:%M:%fZ',created_at/1000.0,'unixepoch'),NULL
       FROM chat_files WHERE id IN (SELECT value FROM json_each(?)) AND ${written}`,
    ).bind(list, messageId, writeId),
    env.DB.prepare(
      `UPDATE chat_files SET message_id=?,position=(SELECT key FROM json_each(?) WHERE value=chat_files.id)
       WHERE id IN (SELECT value FROM json_each(?)) AND ${written}`,
    ).bind(messageId, list, list, messageId, writeId),
    env.DB.prepare(
      `DELETE FROM file_cleanup WHERE id IN (SELECT value FROM json_each(?)) AND ${written}`,
    ).bind(list, messageId, writeId),
  ]
}
// Run after the message is marked deleted, in the same batch.
export function removeFiles(env: Env, messageId: string) {
  const gone =
    'SELECT f.id FROM chat_files f JOIN chat_messages m ON m.id=f.message_id WHERE m.id=? AND m.deleted_at IS NOT NULL'
  return [
    env.DB.prepare(`INSERT OR IGNORE INTO file_cleanup(id,delete_after) SELECT id,? FROM (${gone})`).bind(
      new Date().toISOString(),
      messageId,
    ),
    env.DB.prepare(`DELETE FROM workspace_files WHERE id IN (${gone})`).bind(messageId),
    env.DB.prepare(`DELETE FROM chat_files WHERE id IN (${gone})`).bind(messageId),
  ]
}
export async function pruneChat(env: Env) {
  const now = Date.now()
  await env.DB.batch([
    env.DB.prepare('DELETE FROM chat_files WHERE message_id IS NULL AND created_at<?').bind(
      now - unsentLifetime,
    ),
    // Keep the newest row so a returning browser can tell that older changes are gone.
    env.DB.prepare('DELETE FROM chat_changes WHERE at<? AND seq<(SELECT max(seq) FROM chat_changes)').bind(
      now - 30 * 86400_000,
    ),
    env.DB.prepare('DELETE FROM chat_bot_calls WHERE at<?').bind(now - 30 * 86400_000),
    env.DB.prepare(
      `DELETE FROM chat_devices WHERE NOT EXISTS(SELECT 1 FROM member_sessions
       WHERE token_hash=chat_devices.session_hash AND revoked_at IS NULL AND expires_at>?)`,
    ).bind(new Date(now).toISOString()),
  ])
}
