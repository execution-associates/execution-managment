import { folderDepthLimit, folderLimit, folderNameLimit, type DriveListing } from '../src/drive'
import { Effect } from 'effect'
import * as Fx from './effects'
import { AdoptionResult } from '../src/contracts'
import { canAccess } from './access'
import { writeWorkspaceEffect, type AuthContext, type Env } from './platform'
import { fileName, safeType } from './file-catalog'
import { digest, HttpError, isObject, reply, readJsonObject, requiredText } from './http'
import { quotaSql, quotaArgs, usedBytesEffect } from './storage-quota'

const invalid = (message: string) => new HttpError(400, message)
function path(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > folderDepthLimit)
    throw invalid('Use a folder path of up to 20 names.')
  return value.map((raw) => {
    const name = requiredText(raw, 'folder', folderNameLimit).normalize('NFC')
    if (name !== raw || name === '.' || name === '..' || fileName(name) !== name)
      throw invalid('Invalid folder name.')
    return name
  })
}

export const adoptFiles = Effect.fn('Drive.adopt')(function* (request: Request, env: Env, auth: AuthContext) {
  if (auth.member.role !== 'admin' || !canAccess(auth.member, 'Files'))
    return yield* new HttpError(403, 'Administrator access required.')
  if (request.method !== 'POST') return yield* new HttpError(405, 'Use POST.')
  // A host must explicitly designate a separate legacy namespace. No bucket listing.
  const prefix = env.FILE_ADOPTION_PREFIX
  if (
    !prefix ||
    !/^([a-zA-Z0-9_-]+\/)+$/.test(prefix) ||
    /^(workspace|finance|social|social-media)\//i.test(prefix) ||
    !env.FILES.head
  )
    return yield* new HttpError(403, 'File adoption has not been enabled for this storage prefix.')
  const body = yield* Fx.attempt(() => readJsonObject(request, 192000))
  const owner = auth.state.workspace.members.find(
    (m) => m.id === body.ownerId && m.active && canAccess(m, 'Files'),
  )
  if (!owner) return yield* invalid('Choose an active file owner with Files access.')
  const shared = body.space === 'team'
  if (body.space !== 'private' && !shared) return yield* invalid('Specify private or team space.')
  const layoutKey = shared ? ':team:' : owner.id
  const files = body.files ?? [],
    folders = body.folders ?? []
  if (
    !Array.isArray(files) ||
    !Array.isArray(folders) ||
    files.length > 32 ||
    folders.length > 100 ||
    !(files.length + folders.length)
  )
    return yield* invalid('Send up to 32 files and 100 folder paths per batch.')
  const saved = yield* Fx.query(() =>
    env.DB.prepare('SELECT revision,layout FROM member_drives WHERE member_id=?')
      .bind(layoutKey)
      .first<{ revision: number; layout: string }>(),
  )
  const layout: DriveListing = saved
    ? yield* Fx.validate(JSON.parse, saved.layout)
    : { folders: [], items: [] }
  const previous = layout.folders.length
  const byParent = new Map(layout.folders.map((f) => [f.parentId + '/' + f.name.toLowerCase(), f]))
  function place(parts: string[]) {
    let parentId = ''
    for (const name of parts) {
      const k = parentId + '/' + name.toLowerCase()
      let folder = byParent.get(k)
      if (folder && folder.name !== name)
        throw new HttpError(409, 'Two folder names differ only in case. Rename one in the manifest.')
      if (!folder) {
        if (layout.folders.length >= folderLimit) throw new HttpError(413, 'Folder limit exceeded.')
        folder = { id: crypto.randomUUID(), parentId, name }
        layout.folders.push(folder)
        byParent.set(k, folder)
      }
      parentId = folder.id
    }
    return parentId
  }
  for (const f of folders) yield* Fx.validate(place, yield* Fx.validate(path, f))
  const keys = new Set<string>()
  const rows = yield* Fx.guard(() =>
    files.map((item: unknown) => {
      if (!isObject(item)) throw invalid('Invalid file.')
      const { key, size, createdAt, name, type } = item
      if (
        typeof key !== 'string' ||
        !key.startsWith(prefix) ||
        !/^[\w-][\w.-]{0,254}$/.test(key.slice(prefix.length)) ||
        keys.has(key)
      )
        throw invalid('Use distinct object keys directly under the allowed prefix.')
      keys.add(key)
      if (
        typeof size !== 'number' ||
        !Number.isSafeInteger(size) ||
        size < 0 ||
        typeof createdAt !== 'string' ||
        !/^\d{4}-\d\d-\d\dT.*(Z|[+-]\d\d:\d\d)$/.test(createdAt) ||
        !Number.isFinite(Date.parse(createdAt))
      )
        throw invalid('Invalid size or creation timestamp.')
      if (
        typeof name !== 'string' ||
        !name ||
        name === '.' ||
        name === '..' ||
        fileName(name) !== name ||
        typeof type !== 'string' ||
        safeType(type) !== type.toLowerCase()
      )
        throw invalid('Use a valid filename and MIME type.')
      const metadata = {
        name,
        type: type.toLowerCase(),
        size,
        createdAt: new Date(createdAt).toISOString(),
        folder: path(item.folder ?? []),
      }
      const registration = JSON.stringify({ ownerId: owner.id, shared, ...metadata })
      return { key, ...metadata, registration }
    }),
  )
  const existing = yield* Fx.query(() =>
    env.DB.prepare(
      'SELECT object_key,registration,blob_id,etag FROM file_sources WHERE object_key IN (SELECT value FROM json_each(?))',
    )
      .bind(JSON.stringify([...keys]))
      .all<{ object_key: string; registration: string; blob_id: string; etag: string }>(),
  )
  const byKey = new Map(existing.results.map((r) => [r.object_key, r]))
  const checked = yield* Effect.forEach(
    rows,
    (row) =>
      Effect.gen(function* () {
        const prior = byKey.get(row.key)
        const registration = yield* Fx.attempt(() => digest(row.registration))
        if (prior && prior.registration !== registration)
          return yield* new HttpError(409, 'Conflicting registration for ' + row.key)
        const object = yield* Fx.attempt(() => env.FILES.head(row.key))
        if (!object || object.size !== row.size || !object.etag || (prior && prior.etag !== object.etag))
          return yield* new HttpError(409, 'Missing or changed object: ' + row.key)
        return {
          ...row,
          registration,
          id: prior?.blob_id ?? crypto.randomUUID(),
          etag: object.etag,
          skip: !!prior,
        }
      }),
    { concurrency: 8 },
  )
  const fresh = checked.filter((r) => !r.skip)
  const bytes = fresh.reduce((n, r) => n + r.size, 0)
  for (const row of fresh) {
    const folderId = yield* Fx.validate(place, row.folder)
    if (folderId) layout.items.push({ folderId, fileId: row.id, starred: false })
  }
  const document = JSON.stringify(layout)
  if (new TextEncoder().encode(document).length > 1500000)
    return yield* new HttpError(413, 'Drive layout is too large.')
  const quota = owner.quotaGB * 1024 ** 3
  if (bytes && (yield* usedBytesEffect(env, owner.id)) + bytes > quota)
    return yield* new HttpError(413, 'Increase the owner storage quota before adopting files.')
  const result = {
    created: fresh.length,
    skipped: checked.length - fresh.length,
    foldersCreated: layout.folders.length - previous,
    bytes,
  }
  if (body.dryRun === true) return yield* reply(AdoptionResult, { ...result, dryRun: true })
  if (body.dryRun !== false) return yield* invalid('Set dryRun explicitly to true or false.')
  const response = { ...result, files: checked.map(({ key, id, skip }) => ({ key, id, skipped: skip })) }
  if (!fresh.length && !result.foldersCreated) return yield* reply(AdoptionResult, response)
  const items = JSON.stringify(fresh)
  const committed = 'EXISTS(SELECT 1 FROM workspace_state WHERE id=1 AND last_write=?)'
  const next = yield* writeWorkspaceEffect(auth.state, auth.state.workspace, {
    sessionHash: auth.sessionHash,
    condition: {
      sql: `coalesce((SELECT revision FROM member_drives WHERE member_id=?),0)=? AND ${quotaSql}+?<=?`,
      params: [layoutKey, saved?.revision ?? 0, ...quotaArgs(owner.id), bytes, quota],
    },
    writes: (token) => [
      env.DB.prepare(
        `INSERT INTO member_drives(member_id,revision,layout) SELECT ?,?,? WHERE ${committed}
    ON CONFLICT(member_id) DO UPDATE SET revision=excluded.revision,layout=excluded.layout`,
      ).bind(layoutKey, (saved?.revision ?? 0) + 1, document, token),
      env.DB.prepare(
        `INSERT INTO file_sources(blob_id,object_key,etag,registration)
    SELECT value->>'id',value->>'key',value->>'etag',value->>'registration' FROM json_each(?) WHERE ${committed}`,
      ).bind(items, token),
      env.DB.prepare(
        `INSERT INTO workspace_files(id,owner_id,name,media_type,size,created_at,drive_shared)
    SELECT value->>'id',?,value->>'name',value->>'type',value->>'size',value->>'createdAt',? FROM json_each(?) WHERE ${committed}`,
      ).bind(owner.id, +shared, items, token),
    ],
  }).pipe(Effect.provideService(Fx.Bindings, env))
  if (!next)
    return yield* new HttpError(409, 'Workspace, drive or quota changed. Refresh and replay the batch.')
  return yield* reply(AdoptionResult, response)
})
