import * as Contracts from '../src/contracts'
import { Effect } from 'effect'
import * as Fx from './effects'
import { fileObject } from './file-catalog'
import type { FileEntry } from '../src/model'
import { HttpError, reply } from './http'
import { type AuthContext, type Env, writeWorkspaceEffect, snapshot } from './platform'

const retention = 30 * 86400_000
const committed = 'EXISTS (SELECT 1 FROM workspace_state WHERE id=1 AND last_write=?)'
const missing = () => new HttpError(404, 'Recovery item no longer available.')
type Recovery = {
  id: string
  blob_id: string
  file_id: string
  name: string
  media_type: string
  size: number
  kind: 'trash' | 'version'
}

export function archive(env: Env, file: FileEntry, blobId: string, kind: Recovery['kind'], writeId: string) {
  const now = Date.now()
  const insert = env.DB.prepare(
    `INSERT INTO file_recovery(id,blob_id,file_id,owner_id,name,media_type,size,kind,archived_at,expires_at)
 SELECT ?,?,?,?,?,?,?,?,?,? WHERE ${committed}`,
  ).bind(
    crypto.randomUUID(),
    blobId,
    file.id,
    file.ownerId,
    file.name,
    file.type,
    file.size,
    kind,
    now,
    now + retention,
    writeId,
  )
  if (kind === 'trash') return [insert]
  // Keep a bounded history, retiring the oldest objects via the cleanup queue.
  const excess = `id IN (SELECT id FROM file_recovery WHERE file_id=? AND kind='version' ORDER BY rowid DESC LIMIT -1 OFFSET 20) AND ${committed}`
  return [insert, ...retire(env, excess, [file.id, writeId])]
}

function retire(env: Env, where: string, params: (string | number)[]) {
  return [
    env.DB.prepare(
      `INSERT OR IGNORE INTO file_cleanup(id,delete_after) SELECT blob_id,? FROM file_recovery WHERE (${where}) AND blob_id NOT IN (SELECT blob_id FROM file_sources)`,
    ).bind(new Date().toISOString(), ...params),
    env.DB.prepare('DELETE FROM file_recovery WHERE ' + where).bind(...params),
  ]
}

export function expireRecovery(env: Env) {
  return Effect.gen(function* () {
    yield* Fx.query(() => env.DB.batch(retire(env, 'expires_at<=?', [Date.now()])))
  })
}

export function recoverFiles(
  request: Request,
  env: Env,
  auth: AuthContext,
  input: Record<string, unknown> | null,
) {
  return Effect.gen(function* () {
    const { member, state, sessionHash } = auth
    const query = new URL(request.url).searchParams
    const id = input?.id ?? query.get('download')
    const now = Date.now()
    if (!input && !id) {
      const file = query.get('file')
      const page = Number(query.get('page') || 1)
      if (!Number.isSafeInteger(page) || page < 1 || page > 1_000_000)
        return yield* new HttpError(400, 'Choose a valid page.')
      const items = yield* Fx.query(() =>
        env.DB.prepare(
          `SELECT id,name,size,kind,file_id AS fileId,archived_at AS archivedAt,expires_at AS expiresAt
 FROM file_recovery WHERE owner_id=? AND expires_at>? AND ${file ? "kind='version' AND file_id=?" : "kind='trash'"} ORDER BY archived_at DESC,rowid DESC LIMIT 51 OFFSET ?`,
        )
          .bind(member.id, now, ...(file ? [file] : []), (page - 1) * 50)
          .all<Contracts.RecoveryItem>(),
      )
      return yield* reply(Contracts.RecoveryList, {
        items: items.results.slice(0, 50),
        more: items.results.length > 50,
      })
    }
    if (typeof id !== 'string') return yield* Effect.fail(missing())
    const guard = 'id=? AND owner_id=? AND expires_at>?'
    const params = [id, member.id, now]
    const item = yield* Fx.query(() =>
      env.DB.prepare('SELECT * FROM file_recovery WHERE ' + guard)
        .bind(...params)
        .first<Recovery>(),
    )
    if (!item) return yield* Effect.fail(missing())
    if (input?.action === 'purge') {
      // The fresh receipt ID makes stale requests harmless after a restore.
      const where =
        item.kind === 'trash'
          ? `owner_id=? AND file_id=? AND EXISTS (SELECT 1 FROM file_recovery WHERE ${guard})`
          : guard
      const results = yield* Fx.query(() =>
        env.DB.batch(
          retire(env, where, item.kind === 'trash' ? [member.id, item.file_id, ...params] : params),
        ),
      )
      if (!results[1].meta.changes) return yield* Effect.fail(missing())
      return yield* reply(Contracts.Ok, { ok: true })
    }
    if (input && input.action !== 'restore') return yield* new HttpError(400, 'Unknown recovery action.')
    const object = yield* fileObject(env, item.blob_id)
    if (!object || object.size !== item.size) return yield* Effect.fail(missing())
    if (!input)
      return new Response(object.body, {
        headers: {
          'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(item.name),
          'Content-Type': 'application/octet-stream',
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'private, no-store',
          'Content-Security-Policy': "default-src 'none'; sandbox",
        },
      })
    yield* Fx.wait(object.body.cancel())
    // Transfer ownership of the stored blob atomically without duplicating bytes.
    // Versions return as separate private files, never overwriting current work.
    const version = item.kind === 'version'
    const file: FileEntry = {
      id: version ? crypto.randomUUID() : item.file_id,
      ownerId: member.id,
      name: version ? 'Recovered ' + Array.from(item.name).slice(-190).join('') : item.name,
      type: item.media_type,
      size: item.size,
      shared: false,
      createdAt: new Date().toISOString(),
    }
    if (state.workspace.files.some((f) => f.id === file.id)) return yield* Effect.fail(missing())
    const next = yield* writeWorkspaceEffect(
      state,
      { ...state.workspace, files: [...state.workspace.files, file] },
      {
        sessionHash,
        condition: { sql: 'EXISTS (SELECT 1 FROM file_recovery WHERE ' + guard + ')', params },
        writes: (writeId) => [
          env.DB.prepare(
            `INSERT INTO workspace_files(id,owner_id,name,media_type,size,created_at,blob_id,drive_shared) SELECT ?,?,?,?,?,?,?,0 WHERE ${committed}`,
          ).bind(file.id, member.id, file.name, file.type, file.size, file.createdAt, item.blob_id, writeId),
          env.DB.prepare('DELETE FROM file_recovery WHERE id=? AND ' + committed).bind(id, writeId),
        ],
      },
    ).pipe(Effect.provideService(Fx.Bindings, env))
    if (!next) return yield* new HttpError(409, 'Files changed. Refresh and try again.')
    return yield* reply(Contracts.FileRestoreResult, { file, ...snapshot(next, member) })
  })
}
