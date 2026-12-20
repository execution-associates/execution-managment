import { Effect } from 'effect'
import { Ok, UploadStatus } from '../src/contracts'
import * as Fx from './effects'
import { canAccess } from './access'
import { type Env, type AuthContext, writeWorkspaceEffect } from './platform'
import { fileName, safeType, insertFile } from './file-catalog'
import { HttpError, reply, readJsonObject, requiredText } from './http'
import { quotaArgs, quotaSql, usedBytesEffect } from './storage-quota'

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

const start = Effect.fn('Drive.start')(function* (request: Request, env: Env, auth: AuthContext) {
  const { member, state, sessionHash } = auth
  const body = yield* Fx.attempt(() => readJsonObject(request, 4096))
  const name = fileName(yield* Fx.validate(requiredText, body.name, 'filename', 500))
  const type = safeType(typeof body.type === 'string' ? body.type : '')
  const size = body.size
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || size > maxPart * 10000)
    return yield* new HttpError(413, 'Choose a nonempty file up to 500,000 MiB.')
  const shared = body.shared
  if (typeof shared !== 'boolean') return yield* new HttpError(400, 'Choose file visibility.')
  const partSize = size <= 80000 * 1024 ** 2 ? 8 * 1024 ** 2 : maxPart
  const id = crypto.randomUUID()
  const quota = member.quotaGB * 1024 ** 3
  if (size > quota) return yield* new HttpError(413, 'The file exceeds your storage quota.')
  const upload = yield* Fx.attempt(() =>
    env.FILES.createMultipartUpload(key(id), {
      customMetadata: { partSize: String(partSize) },
    }),
  )
  return yield* Effect.gen(function* () {
    const row = yield* Fx.query(() =>
      env.DB.prepare(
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
          +shared,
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
        .first<Upload>(),
    )
    if (!row)
      return yield* new HttpError(
        409,
        'Check available storage, pending uploads and your session, then retry.',
      )
    return yield* reply(UploadStatus, status(row), 201)
  }).pipe(
    Effect.onError(() =>
      Effect.ignore(
        Fx.attempt(() => upload.abort()),
        { log: true },
      ),
    ),
  )
})

const discard = Effect.fn('Drive.discard')(function* (env: Env, u: Upload, cutoff: number) {
  const lock = yield* Fx.query(() =>
    env.DB.prepare(
      "UPDATE file_uploads SET state='aborting',lease=? WHERE id=? AND lease<=? AND expires<=? AND state!='done'",
    )
      .bind(Date.now() + 60000, u.id, Date.now(), cutoff)
      .run(),
  )
  if (!lock.meta.changes) return yield* conflict()
  const target = key(u.id)
  yield* Fx.attempt(() => env.FILES.resumeMultipartUpload(target, u.upload_id).abort()).pipe(
    Effect.catchTag('InfrastructureError', (error) =>
      Effect.gen(function* () {
        // R2 may already have completed the object during a lost acknowledgement.
        if (/NoSuchUpload|does not exist|10024/i.test(String(error.cause))) return
        if (!(yield* Fx.attempt(() => env.FILES.head(target)))) return yield* error
      }),
    ),
  )
  yield* Fx.attempt(() => env.FILES.delete(target))
  yield* Fx.query(() =>
    env.DB.prepare("DELETE FROM file_uploads WHERE id=? AND state='aborting'").bind(u.id).run(),
  )
})

export const pruneUploads = Effect.fn('Drive.pruneUploads')(function* (env: Env) {
  if (!env.FILES?.resumeMultipartUpload) return
  const now = Date.now()
  yield* Fx.query(() =>
    env.DB.prepare("DELETE FROM file_uploads WHERE state='done' AND expires<=?").bind(now).run(),
  )
  const rows = yield* Fx.query(() =>
    env.DB.prepare('SELECT * FROM file_uploads WHERE expires<=? AND lease<=? LIMIT 12')
      .bind(now, now)
      .all<Upload>(),
  )
  for (const u of rows.results) yield* Effect.ignore(discard(env, u, now), { log: true })
})

export const uploadRoute = Effect.fn('Drive.upload')(function* (
  request: Request,
  env: Env,
  auth: AuthContext,
) {
  const { member, state, sessionHash } = auth
  if (!canAccess(member, 'Files')) return yield* new HttpError(403, 'File access is required.')
  if (!env.FILES.createMultipartUpload)
    return yield* new HttpError(413, 'Large uploads are unavailable in the hosted demo.')
  const path = new URL(request.url).pathname
  const method = request.method
  if (path === '/api/files/uploads' && method === 'POST') return yield* start(request, env, auth)
  const match = path.match(/^\/api\/files\/uploads\/([a-f0-9-]{36})(?:\/(complete|[1-9]\d{0,4}))?$/)
  if (!match) return yield* missing()
  const [, id, action] = match
  const u = yield* Fx.query(() =>
    env.DB.prepare('SELECT * FROM file_uploads WHERE id=? AND owner_id=? AND expires>?')
      .bind(id, member.id, Date.now())
      .first<Upload>(),
  )
  if (!u || u.state === 'aborting') return yield* missing()
  if (!action && method === 'GET') return yield* reply(UploadStatus, status(u))
  if (!action && method === 'DELETE') {
    if (u.state === 'done') return yield* conflict()
    yield* discard(env, u, Number.MAX_SAFE_INTEGER)
    return yield* reply(Ok, { ok: true })
  }
  const completing = action === 'complete' && method === 'POST'
  if (!completing && (!action || method !== 'PUT' || !Number.isInteger(+action)))
    return yield* new HttpError(405, 'Invalid upload action.')
  if (u.state === 'done' || (!completing && +action < u.next_part))
    return yield* reply(UploadStatus, status(u))
  const count = Math.ceil(u.size / u.part_size)
  if (completing ? u.next_part !== count + 1 : +action !== u.next_part || +action > count)
    return yield* conflict()
  const length = Math.min(u.part_size, u.size - (u.next_part - 1) * u.part_size)
  if (
    !completing &&
    (!request.body ||
      request.headers.get('Content-Length') !== String(length) ||
      request.headers.has('Content-Encoding'))
  )
    return yield* new HttpError(400, 'Send exactly the expected number of bytes for this part.')
  if ((yield* usedBytesEffect(env, member.id)) > member.quotaGB * 1024 ** 3)
    return yield* new HttpError(413, 'Storage quota exceeded.')
  const nonce = crypto.randomUUID()
  const locked = yield* Fx.query(() =>
    env.DB.prepare(
      "UPDATE file_uploads SET nonce=?,lease=?,expires=? WHERE id=? AND next_part=? AND state='open' AND lease<=?",
    )
      .bind(nonce, Date.now() + 15 * 60000, expired(), id, u.next_part, Date.now())
      .run(),
  )
  if (!locked.meta.changes) return yield* conflict()
  return yield* Effect.gen(function* () {
    const upload = yield* Fx.guard(() => env.FILES.resumeMultipartUpload(key(id), u.upload_id))
    if (!completing) {
      const part = yield* Fx.attempt(() => upload.uploadPart(u.next_part, request.body!))
      const results = yield* Fx.query(() =>
        env.DB.batch([
          env.DB.prepare(
            'INSERT INTO file_parts(id,part,etag) SELECT id,next_part,? FROM file_uploads WHERE id=? AND nonce=?',
          ).bind(part.etag, id, nonce),
          env.DB.prepare(
            'UPDATE file_uploads SET next_part=next_part+1,lease=0,nonce=NULL WHERE id=? AND nonce=?',
          ).bind(id, nonce),
        ]),
      )
      if (!results[1].meta.changes) return yield* conflict()
      return yield* reply(UploadStatus, status({ ...u, next_part: u.next_part + 1 }))
    }
    const parts = yield* Fx.query(() =>
      env.DB.prepare('SELECT part AS partNumber,etag FROM file_parts WHERE id=? ORDER BY part')
        .bind(id)
        .all<R2UploadedPart>(),
    )
    if (parts.results.length !== count) return yield* conflict()
    const object =
      (yield* Fx.attempt(() => env.FILES.head(key(id)))) ??
      (yield* Fx.attempt(() => upload.complete(parts.results)))
    if (object.size !== u.size)
      return yield* new HttpError(409, 'Upload length mismatch. Cancel and start again.')
    const file = {
      id,
      ownerId: member.id,
      name: u.name,
      size: u.size,
      type: u.media_type,
      shared: !!u.shared,
      createdAt: new Date().toISOString(),
    }
    const next = yield* writeWorkspaceEffect(state, state.workspace, {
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
    }).pipe(Effect.provideService(Fx.Bindings, env))
    if (!next) return yield* conflict()
    return yield* reply(UploadStatus, status({ ...u, state: 'done' }))
  }).pipe(
    Effect.onError(() =>
      Effect.ignore(
        Fx.query(() =>
          env.DB.prepare('UPDATE file_uploads SET lease=0,nonce=NULL WHERE id=? AND nonce=?')
            .bind(id, nonce)
            .run(),
        ),
        { log: true },
      ),
    ),
  )
})
