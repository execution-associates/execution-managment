import { canAccess, type Env, type AuthContext, writeWorkspace } from './platform'
import { fileName, safeType, insertFile } from './file-catalog'
import { HttpError, json, readJsonObject, requiredText } from './http'
import { quotaArgs, quotaSql, usedBytes } from './storage-quota'

const day = 86400000
const maxPart = 50 * 1024 * 1024
type Upload = {
  id: string
  owner_id: string
  upload_id: string
  name: string
  media_type: string
  size: number
  shared: number
  next_part: number
  part_size: number
  state: string
  expires: number
  lease: number
}
const conflict = () => new HttpError(409, 'Upload changed or is busy. Resume it shortly.')
const missing = () => new HttpError(404, 'Upload expired or unavailable. Choose the file again.')
const expired = () => Date.now() + day
const key = (id: string) => 'workspace/' + id
const status = (u: Upload) => ({
  id: u.id,
  name: u.name,
  size: u.size,
  shared: !!u.shared,
  partSize: u.part_size,
  nextPart: u.next_part,
  complete: u.state === 'done',
  expires: u.expires,
})

async function start(request: Request, env: Env, auth: AuthContext) {
  const { member, state, sessionHash } = auth
  const body = await readJsonObject(request, 4096)
  const name = fileName(requiredText(body.name, 'filename', 500))
  const type = safeType(typeof body.type === 'string' ? body.type : '')
  const size = body.size
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || size > maxPart * 10000)
    throw new HttpError(413, 'Choose a nonempty file up to 500,000 MiB.')
  if (typeof body.shared !== 'boolean') throw new HttpError(400, 'Choose file visibility.')
  const partSize = size <= 80000 * 1024 ** 2 ? 8 * 1024 ** 2 : maxPart
  const id = crypto.randomUUID()
  const quota = member.quotaGB * 1024 ** 3
  if (size > quota) throw new HttpError(413, 'The file exceeds your storage quota.')
  const upload = await env.FILES.createMultipartUpload(key(id), {
    customMetadata: { partSize: String(partSize) },
  })
  try {
    const row = await env.DB.prepare(
      `INSERT INTO file_uploads(id,owner_id,upload_id,name,media_type,size,shared,part_size,expires)
   SELECT ?,?,?,?,?,?,?,?,? WHERE ${quotaSql}+?<=? AND
   (SELECT count(*) FROM file_uploads WHERE owner_id=? AND state!='done')<20 AND
   EXISTS(SELECT 1 FROM workspace_state WHERE id=1 AND revision=?) AND
   EXISTS(SELECT 1 FROM member_sessions WHERE token_hash=? AND member_id=? AND revoked_at IS NULL AND expires_at>?)
   RETURNING *`,
    )
      .bind(
        id,
        member.id,
        upload.uploadId,
        name,
        type,
        size,
        +body.shared,
        partSize,
        expired(),
        ...quotaArgs(member.id),
        size,
        quota,
        member.id,
        state.revision,
        sessionHash,
        member.id,
        new Date().toISOString(),
      )
      .first<Upload>()
    if (!row)
      throw new HttpError(409, 'Check available storage, pending uploads and your session, then retry.')
    return json(status(row), 201)
  } catch (e) {
    await upload.abort().catch(() => {})
    throw e
  }
}

async function discard(env: Env, u: Upload, cutoff: number) {
  const lock = await env.DB.prepare(
    "UPDATE file_uploads SET state='aborting',lease=? WHERE id=? AND lease<=? AND expires<=? AND state!='done'",
  )
    .bind(Date.now() + 60000, u.id, Date.now(), cutoff)
    .run()
  if (!lock.meta.changes) throw conflict()
  const target = key(u.id)
  try {
    await env.FILES.resumeMultipartUpload(target, u.upload_id).abort()
  } catch (e) {
    // R2 may already have completed the object during a lost acknowledgement.
    if (!/NoSuchUpload|does not exist|10024/i.test(String(e)) && !(await env.FILES.head(target))) throw e
  }
  await env.FILES.delete(target)
  await env.DB.prepare("DELETE FROM file_uploads WHERE id=? AND state='aborting'").bind(u.id).run()
}

export async function pruneUploads(env: Env) {
  if (!env.FILES?.resumeMultipartUpload) return
  const now = Date.now()
  await env.DB.prepare("DELETE FROM file_uploads WHERE state='done' AND expires<=?").bind(now).run()
  const rows = await env.DB.prepare('SELECT * FROM file_uploads WHERE expires<=? AND lease<=? LIMIT 12')
    .bind(now, now)
    .all<Upload>()
  for (const u of rows.results) await discard(env, u, now).catch(() => {})
}

export async function uploadRoute(request: Request, env: Env, auth: AuthContext) {
  const { member, state, sessionHash } = auth
  if (!canAccess(member, 'Files')) throw new HttpError(403, 'File access is required.')
  if (!env.FILES.createMultipartUpload)
    throw new HttpError(413, 'Large uploads are unavailable in the hosted demo.')
  const path = new URL(request.url).pathname
  const method = request.method
  if (path === '/api/files/uploads' && method === 'POST') return start(request, env, auth)
  const match = path.match(/^\/api\/files\/uploads\/([a-f0-9-]{36})(?:\/(complete|[1-9]\d{0,4}))?$/)
  if (!match) throw missing()
  const [, id, action] = match
  const u = await env.DB.prepare('SELECT * FROM file_uploads WHERE id=? AND owner_id=? AND expires>?')
    .bind(id, member.id, Date.now())
    .first<Upload>()
  if (!u || u.state === 'aborting') throw missing()
  if (!action && method === 'GET') return json(status(u))
  if (!action && method === 'DELETE') {
    if (u.state === 'done') throw conflict()
    await discard(env, u, Number.MAX_SAFE_INTEGER)
    return json({ ok: true })
  }
  const completing = action === 'complete' && method === 'POST'
  if (!completing && (!action || method !== 'PUT' || !Number.isInteger(+action)))
    throw new HttpError(405, 'Invalid upload action.')
  if (u.state === 'done') return json(status(u))
  const count = Math.ceil(u.size / u.part_size)
  if (!completing && +action < u.next_part) return json(status(u))
  if (completing ? u.next_part !== count + 1 : +action !== u.next_part || +action > count) throw conflict()
  const length = Math.min(u.part_size, u.size - (u.next_part - 1) * u.part_size)
  if (
    !completing &&
    (!request.body ||
      request.headers.get('Content-Length') !== String(length) ||
      request.headers.has('Content-Encoding'))
  )
    throw new HttpError(400, 'Send exactly the expected number of bytes for this part.')
  if ((await usedBytes(env, member.id)) > member.quotaGB * 1024 ** 3)
    throw new HttpError(413, 'Storage quota exceeded.')
  const nonce = crypto.randomUUID()
  const locked = await env.DB.prepare(
    "UPDATE file_uploads SET nonce=?,lease=?,expires=? WHERE id=? AND next_part=? AND state='open' AND lease<=?",
  )
    .bind(nonce, Date.now() + 15 * 60000, expired(), id, u.next_part, Date.now())
    .run()
  if (!locked.meta.changes) throw conflict()
  const upload = env.FILES.resumeMultipartUpload(key(id), u.upload_id)
  try {
    if (!completing) {
      const part = await upload.uploadPart(u.next_part, request.body!)
      const results = await env.DB.batch([
        env.DB.prepare(
          'INSERT INTO file_parts(id,part,etag) SELECT id,next_part,? FROM file_uploads WHERE id=? AND nonce=?',
        ).bind(part.etag, id, nonce),
        env.DB.prepare(
          'UPDATE file_uploads SET next_part=next_part+1,lease=0,nonce=NULL WHERE id=? AND nonce=?',
        ).bind(id, nonce),
      ])
      if (!results[1].meta.changes) throw conflict()
      return json(status({ ...u, next_part: u.next_part + 1 }))
    }
    const parts = await env.DB.prepare(
      'SELECT part AS partNumber,etag FROM file_parts WHERE id=? ORDER BY part',
    )
      .bind(id)
      .all<R2UploadedPart>()
    if (parts.results.length !== count) throw conflict()
    const object = (await env.FILES.head(key(id))) ?? (await upload.complete(parts.results))
    if (object.size !== u.size) throw new HttpError(409, 'Upload length mismatch. Cancel and start again.')
    const file = {
      id,
      ownerId: member.id,
      name: u.name,
      size: u.size,
      type: u.media_type,
      shared: !!u.shared,
      createdAt: new Date().toISOString(),
    }
    const next = await writeWorkspace(env, state, state.workspace, {
      sessionHash,
      condition: {
        sql: `EXISTS(SELECT 1 FROM file_uploads WHERE id=? AND nonce=? AND state='open') AND ${quotaSql}<=?`,
        params: [id, nonce, ...quotaArgs(member.id), member.quotaGB * 1024 ** 3],
      },
      writes: (writeId) => [
        insertFile(env, file, writeId),
        env.DB.prepare(
          "UPDATE file_uploads SET state='done',lease=0,nonce=NULL WHERE id=? AND nonce=? AND EXISTS(SELECT 1 FROM workspace_state WHERE last_write=?)",
        ).bind(id, nonce, writeId),
        env.DB.prepare(
          "DELETE FROM file_parts WHERE id=? AND EXISTS(SELECT 1 FROM file_uploads WHERE id=? AND state='done')",
        ).bind(id, id),
      ],
    })
    if (!next) throw conflict()
    return json(status({ ...u, state: 'done' }))
  } catch (e) {
    await env.DB.prepare('UPDATE file_uploads SET lease=0,nonce=NULL WHERE id=? AND nonce=?')
      .bind(id, nonce)
      .run()
    throw e
  }
}
