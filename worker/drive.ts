import * as Contracts from '../src/contracts'
import { Effect } from 'effect'
import * as Fx from './effects'
import { canAccess } from './access'
import { recoverFiles } from './file-recovery'
import { folderDepthLimit, folderNameLimit, folderLimit, folderPath, descendantIds } from '../src/drive'
import { HttpError, reply, readJsonObject, requiredText } from './http'
import type { AuthContext, Env } from './platform'

type Folder = { id: string; name: string; parentId: string }
type Item = { fileId: string; folderId: string; starred: boolean }
type Layout = { folders: Folder[]; items: Item[] }
type Saved = { workspaceRevision: number; revision: number | null; layout: string | null }

const changed = () => new HttpError(409, 'Files changed. Refresh and try again.')
const folderMissing = () => new HttpError(404, 'Folder not found.')

function identifier(value: unknown, root = false) {
  if (root && value === '') return ''
  if (typeof value !== 'string' || !/^[\w.-]{1,100}$/.test(value))
    throw new HttpError(400, 'Enter a valid folder or file ID.')
  return value
}

function update(layout: Layout, input: Record<string, unknown>, visible: Set<string>) {
  const folders = new Map(layout.folders.map((folder) => [folder.id, folder]))
  const destination = (value: unknown) => {
    const id = identifier(value, true)
    if (id && !folders.has(id)) throw folderMissing()
    return id
  }

  if (input.action === 'file') {
    const fileId = identifier(input.fileId)
    if (!visible.has(fileId)) throw new HttpError(404, 'File not found.')
    const folderId = destination(input.folderId)
    if (typeof input.starred !== 'boolean') throw new HttpError(400, 'Specify whether this file is starred.')
    layout.items = layout.items.filter((item) => item.fileId !== fileId)
    if (folderId || input.starred) layout.items.push({ fileId, folderId, starred: input.starred })
    return
  }

  if (typeof input.action !== 'string' || !['create', 'folder', 'delete'].includes(input.action))
    throw new HttpError(400, 'Unknown drive action.')
  const folder = input.action === 'create' ? undefined : folders.get(identifier(input.id))
  if (input.action !== 'create' && !folder) throw folderMissing()
  if (input.action === 'delete') {
    if (
      layout.folders.some((f) => f.parentId === input.id) ||
      layout.items.some((item) => item.folderId === input.id)
    )
      throw new HttpError(409, 'Move all files and subfolders out before deleting this folder.')
    layout.folders = layout.folders.filter((f) => f.id !== input.id)
    return
  }

  const parentId = destination(input.parentId)
  const name = requiredText(input.name, 'folder name', folderNameLimit).normalize('NFC')
  if (name === '.' || name === '..' || /[\/\\\u0000-\u001f\u007f]/.test(name))
    throw new HttpError(400, 'Use a folder name without slashes or control characters.')
  const seen = new Set<string>()
  for (let id = parentId; id;) {
    if (id === folder?.id || seen.has(id))
      throw new HttpError(400, 'A folder cannot contain itself or move into a subfolder.')
    seen.add(id)
    id = folders.get(id)?.parentId ?? ''
  }
  if (
    layout.folders.some(
      (f) => f.id !== folder?.id && f.parentId === parentId && f.name.toLowerCase() === name.toLowerCase(),
    )
  )
    throw new HttpError(409, 'A folder with that name already exists here.')
  const subtree = folder ? descendantIds(layout.folders, folder.id) : undefined
  const height = subtree
    ? Math.max(...[...subtree].map((id) => folderPath(layout.folders, id).length)) -
      folderPath(layout.folders, folder!.id).length
    : 0
  if (seen.size + 1 + height > folderDepthLimit)
    throw new HttpError(400, 'Folders can be nested up to ' + folderDepthLimit + ' levels.')
  if (folder) Object.assign(folder, { name, parentId })
  else {
    if (folders.size >= folderLimit)
      throw new HttpError(409, 'You can have up to ' + folderLimit + ' folders.')
    layout.folders.push({ id: crypto.randomUUID(), name, parentId })
  }
}

export function driveRoute(request: Request, env: Env, auth: AuthContext) {
  return Effect.gen(function* () {
    const { member, state, sessionHash } = auth
    if (!canAccess(member, 'Files')) return yield* new HttpError(403, 'File access is required.')
    if (request.method !== 'GET' && request.method !== 'POST')
      return yield* new HttpError(405, 'Use GET or POST.')
    const input = request.method === 'POST' ? yield* Fx.wait(readJsonObject(request, 2048)) : null
    const space = new URL(request.url).searchParams.get('space')
    if (space && space !== 'team' && space !== 'recovery')
      return yield* new HttpError(400, 'Unknown Drive view.')
    const team = space === 'team'
    // Member IDs cannot contain a colon.
    const layoutKey = team ? ':team:' : member.id
    const session = `s.token_hash = ? AND s.member_id = ? AND s.member_email = ?
    AND s.revoked_at IS NULL AND s.expires_at > ?`
    const sessionValues = () => [
      sessionHash,
      member.id,
      member.email.trim().toLowerCase(),
      new Date().toISOString(),
    ]
    const saved = yield* Fx.query(() =>
      env.DB.prepare(
        `SELECT w.revision AS workspaceRevision, d.revision, d.layout
     FROM member_sessions s JOIN workspace_state w ON w.id = 1
     LEFT JOIN member_drives d ON d.member_id = ? WHERE ${session}`,
      )
        .bind(layoutKey, ...sessionValues())
        .first<Saved>(),
    )
    if (!saved) return yield* new HttpError(401, 'Your session has expired. Sign in again.')
    if (saved.workspaceRevision !== state.revision) return yield* Effect.fail(changed())
    if (space === 'recovery') return yield* recoverFiles(request, env, auth, input)

    // Mail originals also live in workspace_files. Only the Files collection grants
    // access here. Drop deleted and unshared IDs from responses and the next write.
    const visible = new Set(
      state.workspace.files.filter((f) => (!team && f.ownerId === member.id) || f.shared).map((f) => f.id),
    )
    const indexed = yield* Fx.query(() =>
      env.DB.prepare(
        'SELECT id,owner_id FROM workspace_files WHERE drive_shared=1 OR (drive_shared=0 AND owner_id=?)',
      )
        .bind(team ? '' : member.id)
        .all<{ id: string; owner_id: string }>(),
    )
    for (const item of indexed.results) visible.add(item.id)
    const layout: Layout = saved.layout
      ? yield* Fx.validate(JSON.parse, saved.layout)
      : { folders: [], items: [] }
    layout.items = layout.items.filter((item) => visible.has(item.fileId))
    if (input) {
      if (team) {
        if (input.action === 'file' && input.starred !== false)
          return yield* new HttpError(400, 'Stars are personal. Use My Drive.')
        if (
          member.role === 'member' &&
          !(
            input.action === 'file' &&
            (indexed.results.some((f) => f.id === input.fileId && f.owner_id === member.id) ||
              state.workspace.files.some((f) => f.id === input.fileId && f.shared && f.ownerId === member.id))
          )
        )
          return yield* new HttpError(403, 'Ask a manager to organize team folders.')
      }
      yield* Fx.validate(update, layout, input, visible)
      const document = JSON.stringify(layout)
      if (new TextEncoder().encode(document).byteLength > 1_500_000)
        return yield* new HttpError(
          413,
          'Your file organization is too large. Remove unused folders or stars.',
        )
      // Compare both revisions in the same statement. A concurrent move or a
      // sharing/access change must never overwrite another edit or orphan a child.
      const result = yield* Fx.query(() =>
        env.DB.prepare(
          `INSERT INTO member_drives (member_id, revision, layout)
       SELECT ?, 1, ? FROM member_sessions s JOIN workspace_state w ON w.id = 1
       WHERE ${session} AND w.revision = ?
       ON CONFLICT(member_id) DO UPDATE SET revision = member_drives.revision + 1, layout = excluded.layout
       WHERE member_drives.revision = ?`,
        )
          .bind(layoutKey, document, ...sessionValues(), state.revision, saved.revision ?? 0)
          .run(),
      )
      if (result.meta.changes !== 1) return yield* Effect.fail(changed())
    }
    return yield* reply(Contracts.DriveListing, layout)
  })
}
