import type { FileEntry } from '../src/model'
import type { Env, AuthContext } from './platform'
import { canAccess } from './access'
import { HttpError, json } from './http'
import { usedBytes } from './storage-quota'

const fields =
  'id, owner_id AS ownerId, name, media_type AS type, size, created_at AS createdAt, drive_shared AS shared'
const shareFlag = 'EXISTS(SELECT 1 FROM file_shares WHERE file_id=workspace_files.id) AS limited'
export const visibleFile =
  'drive_shared IS NOT NULL AND (owner_id=? OR drive_shared=1 OR id IN (SELECT file_id FROM file_shares WHERE member_id=?))'
const entry = ({ limited, ...row }: FileEntry): FileEntry => ({
  ...row,
  shared: !!row.shared,
  ...(limited ? { limited: true } : {}),
})

export async function driveEntry(env: Env, auth: AuthContext, id: string) {
  if (!canAccess(auth.member, 'Files')) return
  const preview = auth.state.workspace.files.find((f) => f.id === id)
  if (preview && (preview.shared || preview.ownerId === auth.member.id)) return preview
  const row = await env.DB.prepare(`SELECT ${fields} FROM workspace_files WHERE id=? AND ${visibleFile}`)
    .bind(id, auth.member.id, auth.member.id)
    .first<FileEntry>()
  return row ? entry(row) : undefined
}

export async function listFiles(env: Env, auth: AuthContext, request: Request) {
  if (!canAccess(auth.member, 'Files')) return json({ files: [], usedBytes: 0 })
  const query = new URL(request.url).searchParams
  const one = query.get('id')
  if (one) {
    const file = await driveEntry(env, auth, one)
    if (!file) throw new HttpError(404, 'File not found.')
    const limited =
      !file.shared && (await env.DB.prepare('SELECT 1 FROM file_shares WHERE file_id=?').bind(one).first())
    return json({ file: limited ? { ...file, limited: true } : file })
  }
  const cursor = query.get('before')
  if (cursor && !/^[\w.-]{1,100}$/.test(cursor)) throw new HttpError(400, 'Invalid file cursor.')
  const owner = auth.member.id
  const page = await env.DB.prepare(
    `SELECT ${fields},${shareFlag} FROM workspace_files WHERE ${visibleFile}
  ${cursor ? 'AND (created_at,id)<(SELECT created_at,id FROM workspace_files WHERE id=? AND ' + visibleFile + ')' : ''}
  ORDER BY created_at DESC,id DESC LIMIT 251`,
  )
    .bind(owner, owner, ...(cursor ? [cursor, owner, owner] : []))
    .all<FileEntry>()
  const files = page.results.slice(0, 250).map(entry)
  return json({
    files,
    more: page.results.length > 250 ? files.at(-1)?.id : null,
    ...(!cursor ? { usedBytes: await usedBytes(env, owner) } : {}),
  })
}

// Only an internal blob ID obtained from an authorized record is accepted here.
// An adopted object is pinned to the version observed during registration.
export async function fileObject(env: Env, blobId: string, range?: { offset: number; length: number }) {
  const source = await env.DB.prepare('SELECT object_key,etag FROM file_sources WHERE blob_id=?')
    .bind(blobId)
    .first<{ object_key: string; etag: string }>()
  const object = await env.FILES.get(source?.object_key ?? 'workspace/' + blobId, {
    ...(range ? { range } : {}),
    ...(source ? { onlyIf: { etagMatches: source.etag } } : {}),
  })
  if (!object) return null
  if (!('body' in object) || (source && object.etag !== source.etag)) {
    if ('body' in object) await object.body.cancel()
    throw new HttpError(409, 'The original object changed. Ask an administrator to verify it.')
  }
  return object
}

export function fileName(name: string) {
  return (
    Array.from(name.replace(/[\/\\\u0000-\u001f\u007f]/g, '_').trim())
      .slice(0, 200)
      .join('') || 'file'
  )
}

export function safeType(type: string) {
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(type) ? type.toLowerCase() : 'application/octet-stream'
}

export function insertFile(env: Env, file: FileEntry, writeId: string, drive = true) {
  return env.DB.prepare(
    `INSERT INTO workspace_files (id, owner_id, name, media_type, size, created_at, drive_shared)
    SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM workspace_state WHERE id = 1 AND last_write = ?)`,
  ).bind(
    file.id,
    file.ownerId,
    file.name,
    file.type,
    file.size,
    file.createdAt,
    drive ? +file.shared : null,
    writeId,
  )
}
