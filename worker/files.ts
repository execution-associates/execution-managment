import * as Contracts from '../src/contracts'
import { Effect, Result } from 'effect'
import * as Fx from './effects'
import { bridgeSupportEmail } from './support-channels'
import { recordWorkflowReply } from './automation'
import { quotaSql, quotaArgs, usedBytes } from './storage-quota'
import { archive, expireRecovery } from './file-recovery'
import { receiveSupport } from './support'
import PostalMime from 'postal-mime'
import { Snapshot, type FileEntry, Message } from '../src/model'
import { officeLimit, officeMime, officePart } from '../src/modules/office-format'
import { canAccess, scopeWorkspace } from './access'
import { digest, HttpError, reply, readBody, readBoundedStream } from './http'
import {
  type AuthContext,
  type Env,
  loadWorkspace,
  requireWorkspaceEffect,
  snapshot,
  writeWorkspaceEffect,
} from './platform'
import { type EmailMetadata, emailMetadata, hashEmail, maxEmailBytes } from './email-signature'

const maxUpload = 20 * 1024 * 1024
const prefix = 'workspace/'

function fileName(name: string) {
  return (
    Array.from(name.replace(/[\/\\\u0000-\u001f\u007f]/g, '_').trim())
      .slice(0, 200)
      .join('') || 'file'
  )
}

function safeType(type: string) {
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(type) ? type.toLowerCase() : 'application/octet-stream'
}

function insertFile(env: Env, file: FileEntry, writeId: string) {
  return env.DB.prepare(
    `INSERT INTO workspace_files (id, owner_id, name, media_type, size, created_at)
    SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM workspace_state WHERE id = 1 AND last_write = ?)`,
  ).bind(file.id, file.ownerId, file.name, file.type, file.size, file.createdAt, writeId)
}

export function listFiles(env: Env, auth: AuthContext) {
  return Effect.gen(function* () {
    const { member, state } = auth
    return reply(Contracts.FileListResult, {
      files: scopeWorkspace(state.workspace, member).files,
      usedBytes: canAccess(member, 'Files') ? yield* Fx.wait(usedBytes(env, member.id)) : 0,
    })
  })
}

function stageFile(env: Env, id: string, data: Blob | ArrayBuffer) {
  return Effect.gen(function* () {
    const cleanupAfter = new Date(Date.now() + 30 * 60_000).toISOString()
    yield* Fx.query(() =>
      env.DB.prepare('INSERT INTO file_cleanup (id, delete_after) VALUES (?, ?) ON CONFLICT(id) DO NOTHING')
        .bind(id, cleanupAfter)
        .run(),
    )
    yield* Fx.wait(env.FILES.put(`${prefix}${id}`, data))
  })
}

function clearCleanup(env: Env, id: string, writeId: string) {
  return env.DB.prepare(
    `DELETE FROM file_cleanup WHERE id = ?
    AND EXISTS (SELECT 1 FROM workspace_state WHERE id = 1 AND last_write = ?)`,
  ).bind(id, writeId)
}

function cleanFile(env: Env, id: string) {
  return Effect.gen(function* () {
    yield* Fx.wait(env.FILES.delete(`${prefix}${id}`))
    yield* Fx.query(() => env.DB.prepare('DELETE FROM file_cleanup WHERE id = ?').bind(id).run())
  })
}

export function pruneFiles(env: Env) {
  return Effect.gen(function* () {
    yield* expireRecovery(env)
    const due = yield* Fx.query(() =>
      env.DB.prepare(
        `SELECT id FROM file_cleanup WHERE delete_after <= ?
    AND NOT EXISTS (SELECT 1 FROM workspace_files WHERE coalesce(blob_id,workspace_files.id) = file_cleanup.id)
    AND NOT EXISTS (SELECT 1 FROM file_recovery WHERE blob_id=file_cleanup.id)
    AND NOT EXISTS (SELECT 1 FROM file_sources WHERE blob_id=file_cleanup.id)
    ORDER BY delete_after LIMIT 25`,
      )
        .bind(new Date().toISOString())
        .all<{ id: string }>(),
    )
    yield* Effect.forEach(due.results, ({ id }) => cleanFile(env, id), { concurrency: 8, discard: true })
  })
}

function readUpload(request: Request, limit = maxUpload) {
  return Effect.gen(function* () {
    const type = request.headers.get('Content-Type')
    if (!type?.toLowerCase().startsWith('multipart/form-data;'))
      return yield* new HttpError(415, 'Expected a multipart file upload.')
    const bytes = yield* Fx.wait(readBody(request, limit + 16_384))
    const form = yield* Fx.wait(
      new Response(bytes, { headers: { 'Content-Type': type } }).formData().catch(() => {
        throw new HttpError(400, 'Invalid multipart upload.')
      }),
    )
    const upload = form.get('file')
    if (!upload || typeof upload === 'string') return yield* new HttpError(400, 'Choose a file to upload.')
    if (upload.size > limit)
      return yield* new HttpError(
        413,
        limit === maxUpload
          ? 'Each file must be 20 MiB or smaller.'
          : 'This editor supports files up to 2 MB.',
      )
    return { upload, form }
  })
}

export function uploadFile(request: Request, env: Env, auth: AuthContext) {
  return Effect.gen(function* () {
    if (!canAccess(auth.member, 'Files')) return yield* new HttpError(403, 'File access is required.')
    const { upload, form } = yield* readUpload(request)

    const entry: FileEntry = {
      id: crypto.randomUUID(),
      name: fileName(upload.name),
      size: upload.size,
      type: safeType(upload.type),
      ownerId: auth.member.id,
      shared: form.get('shared') === 'true',
      createdAt: new Date().toISOString(),
    }
    if ((yield* Fx.wait(usedBytes(env, auth.member.id))) + entry.size > auth.member.quotaGB * 1024 ** 3)
      return yield* new HttpError(413, 'The file exceeds your storage quota.')
    yield* stageFile(env, entry.id, upload)
    const committed = yield* Effect.result(
      Effect.gen(function* () {
        for (let attempt = 0; attempt < 4; attempt++) {
          const state = yield* requireWorkspaceEffect().pipe(Effect.provideService(Fx.Bindings, env))
          const member = state.workspace.members.find((row) => row.id === auth.member.id)
          if (!member || member.email !== auth.member.email || !canAccess(member, 'Files'))
            return yield* Effect.fail(new HttpError(403, 'File access is required.'))
          if ((yield* Fx.wait(usedBytes(env, member.id))) + entry.size > member.quotaGB * 1024 ** 3)
            return yield* Effect.fail(new HttpError(413, 'The file exceeds your storage quota.'))
          const next = yield* writeWorkspaceEffect(
            state,
            { ...state.workspace, files: [...state.workspace.files, entry] },
            {
              sessionHash: auth.sessionHash,
              writes: (id) => [insertFile(env, entry, id), clearCleanup(env, entry.id, id)],
            },
          ).pipe(Effect.provideService(Fx.Bindings, env))
          if (next)
            return reply(
              Contracts.FileWriteResult,
              {
                file: entry,
                fileVersion: yield* Fx.wait(fileVersion(entry, entry.id)),
                ...snapshot(next, member),
              },
              201,
            )
        }
        return yield* Effect.fail(new HttpError(409, 'The workspace changed. Try uploading again.'))
      }),
    )
    if (Result.isFailure(committed)) {
      yield* discardStaged(env, entry.id)
      return yield* Effect.fail(committed.failure)
    }
    return committed.success
  })
}

interface StoredFile {
  blob_id: string | null
  revision: number
  name: string
  media_type: string
  size: number
}

function storedFile(env: Env, id: string, ownerId: string, expectedRevision: number) {
  return Effect.gen(function* () {
    const file = yield* Fx.query(() =>
      env.DB.prepare(
        `SELECT blob_id, name, media_type, size, (SELECT revision FROM workspace_state WHERE id=1) AS revision
     FROM workspace_files WHERE id = ? AND owner_id = ?`,
      )
        .bind(id, ownerId)
        .first<StoredFile>(),
    )
    if (!file) return yield* new HttpError(404, 'File not found.')
    // Never resolve a newly private version using an older share permission.
    if (file.revision !== expectedRevision)
      return yield* new HttpError(409, 'The workspace changed. Refresh Files and try again.')
    return file
  })
}

function discardStaged(env: Env, blobId: string) {
  return Effect.gen(function* () {
    const committed = yield* Fx.query(() =>
      env.DB.prepare(
        'SELECT id FROM workspace_files WHERE coalesce(blob_id,id)=? UNION ALL SELECT id FROM file_recovery WHERE blob_id=?',
      )
        .bind(blobId, blobId)
        .first(),
    )
    if (!committed) yield* Effect.ignore(cleanFile(env, blobId), { log: true })
  })
}

// A new blob is allocated on every edit. Bind the editor to that exact version
// and sharing scope without invalidating its work for unrelated CRM changes.
function fileVersion(file: FileEntry, blobId: string) {
  return digest(JSON.stringify([file.id, blobId, file.name, file.ownerId, file.shared]))
}
const replacementConflict = 'This file or workspace changed. Reopen the file or choose Save a copy.'
const attachmentConflict =
  'This file is attached to a sent or pending email. Choose Save a copy to keep the original intact.'
const mailUsesFile = `
  EXISTS (SELECT 1 FROM inbox_mail_deliveries d, json_each(d.file_ids) f
    WHERE d.file_ids IS NOT NULL AND d.status <> 'failed' AND f.value = ?)
  OR EXISTS (SELECT 1 FROM mailbox m, json_each(m.message, '$.fileIds') f
    WHERE m.sent=1 AND f.value = ?)`

function attached(env: Env, id: string) {
  return Effect.gen(function* () {
    return yield* Fx.query(() =>
      env.DB.prepare('SELECT 1 WHERE ' + mailUsesFile)
        .bind(id, id)
        .first(),
    )
  })
}

function checkOfficeFile(bytes: ArrayBuffer, kind: 'docx' | 'xlsx') {
  try {
    // Limit replacement to the editor's uncompressed, CRC-checked OOXML parts.
    const parts = officePart(bytes, '[Content_Types].xml')
    const main = officePart(bytes, kind === 'docx' ? 'word/document.xml' : 'xl/worksheets/sheet1.xml')
    if (
      !parts.includes(officeMime[kind] + '.main+xml') ||
      !main.includes(kind === 'docx' ? '<w:document ' : '<worksheet ')
    )
      throw Error()
  } catch {
    throw new HttpError(415, 'Only documents and spreadsheets created in this editor can be replaced.')
  }
}

export function replaceFile(request: Request, env: Env, auth: AuthContext, id: string) {
  return Effect.gen(function* () {
    if (request.method !== 'POST') return yield* new HttpError(405, 'Use POST to save changes.')
    const { member, state } = auth
    const file = state.workspace.files.find((item) => item.id === id && item.ownerId === member.id)
    if (!canAccess(member, 'Files') || !file) return yield* new HttpError(404, 'File not found.')
    const kind = file.name.toLowerCase().endsWith('.docx')
      ? 'docx'
      : file.name.toLowerCase().endsWith('.xlsx')
        ? 'xlsx'
        : null
    if (
      !kind ||
      file.size > officeLimit ||
      ![officeMime[kind], 'application/octet-stream'].includes(file.type)
    )
      return yield* new HttpError(415, 'Only editable Word documents and Excel spreadsheets can be replaced.')
    const { form, upload } = yield* readUpload(request, officeLimit)
    const expectedVersion = form.get('expectedVersion')
    if (expectedVersion === null && form.get('expectedRevision') !== String(state.revision))
      return yield* new HttpError(409, replacementConflict)
    if (!upload.name.toLowerCase().endsWith('.' + kind) || upload.type !== officeMime[kind])
      return yield* new HttpError(415, 'Save changes in the original file format.')
    const current = yield* storedFile(env, id, member.id, state.revision)
    if (
      expectedVersion !== null &&
      expectedVersion !== (yield* Fx.wait(fileVersion(file, current.blob_id ?? id)))
    )
      return yield* new HttpError(409, replacementConflict)
    if (current.media_type !== file.type || current.name !== file.name || current.size !== file.size)
      return yield* new HttpError(409, replacementConflict)
    if (yield* attached(env, id)) return yield* new HttpError(409, attachmentConflict)
    if ((yield* Fx.wait(usedBytes(env, member.id))) + upload.size > member.quotaGB * 1024 ** 3)
      return yield* new HttpError(413, 'Storage is full. Delete old versions or empty Trash to save changes.')
    const oldBlobId = current.blob_id ?? id
    const source = yield* Fx.wait(env.FILES.get(prefix + oldBlobId))
    if (!source || source.size !== current.size) return yield* new HttpError(409, replacementConflict)
    yield* Fx.validate(checkOfficeFile, yield* Fx.wait(readBoundedStream(source.body, officeLimit)), kind)
    const bytes = yield* Fx.wait(upload.arrayBuffer())
    yield* Fx.validate(checkOfficeFile, bytes, kind)
    const updated = { ...file, size: upload.size, type: officeMime[kind] }
    const workspace = {
      ...state.workspace,
      files: state.workspace.files.map((item) => (item.id === id ? updated : item)),
    }
    const blobId = crypto.randomUUID()
    // Never overwrite the live object. Publish the new key and retire the old one atomically.
    yield* stageFile(env, blobId, bytes)
    const switched = yield* Effect.result(
      Effect.gen(function* () {
        const next = yield* writeWorkspaceEffect(state, workspace, {
          sessionHash: auth.sessionHash,
          condition: { sql: 'NOT (' + mailUsesFile + ')', params: [id, id] },
          writes: (writeId) => [
            env.DB.prepare(
              `UPDATE workspace_files SET blob_id=?, size=?, media_type=? WHERE id=? AND owner_id=?
           AND EXISTS (SELECT 1 FROM workspace_state WHERE id = 1 AND last_write = ?)`,
            ).bind(blobId, updated.size, updated.type, id, member.id, writeId),
            clearCleanup(env, blobId, writeId),
            ...archive(env, file, oldBlobId, 'version', writeId),
          ],
        }).pipe(Effect.provideService(Fx.Bindings, env))
        if (!next)
          return yield* Effect.fail(
            new HttpError(409, (yield* attached(env, id)) ? attachmentConflict : replacementConflict),
          )
        return reply(Contracts.FileWriteResult, {
          file: updated,
          fileVersion: yield* Fx.wait(fileVersion(updated, blobId)),
          ...snapshot(next, member),
        })
      }),
    )
    if (Result.isFailure(switched)) {
      yield* discardStaged(env, blobId)
      return yield* Effect.fail(switched.failure)
    }
    return switched.success
  })
}

function fileRange(value: string | null, size: number) {
  const match = value?.match(/^bytes=(\d*)-(\d*)$/)
  if (!match || (!match[1] && !match[2])) return undefined
  const offset = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
  if (!Number.isSafeInteger(offset) || offset > end || offset >= size) return null
  return { offset, length: end - offset + 1 }
}

const inlineTypes = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'audio/mpeg',
  'audio/mp4',
  'audio/ogg',
  'audio/wav',
  'video/mp4',
  'video/webm',
])

export function downloadFile(request: Request, env: Env, auth: AuthContext, id: string) {
  return Effect.gen(function* () {
    const {
      member,
      state: { workspace },
    } = auth
    const entry = workspace.files.find((row) => row.id === id)
    const visible = canAccess(member, 'Files') && entry && (entry.shared || entry.ownerId === member.id)
    const mail =
      canAccess(member, 'Inbox') &&
      (yield* Fx.query(() =>
        env.DB.prepare('SELECT id FROM mailbox WHERE member_id=? AND sent=0 AND id=?')
          .bind(member.id, id)
          .first(),
      ))
    if (!visible && !mail) return yield* new HttpError(404, 'File not found.')
    const file = yield* storedFile(env, id, entry?.ownerId ?? member.id, auth.state.revision)
    const range = fileRange(request.headers.get('Range'), file.size)
    if (range === null)
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${file.size}` } })
    const type = inlineTypes.has(file.media_type) ? file.media_type : 'application/octet-stream'
    const disposition =
      type === 'application/octet-stream' || new URL(request.url).searchParams.has('download')
        ? 'attachment'
        : 'inline'
    const normalized = new TextDecoder().decode(new TextEncoder().encode(file.name))
    const filename = encodeURIComponent(normalized).replace(
      /['()*]/g,
      (value) => `%${value.charCodeAt(0).toString(16)}`,
    )
    const headers = new Headers({
      'Content-Type': type,
      'Content-Disposition': `${disposition}; filename*=UTF-8''${filename}`,
      'Content-Length': String(range?.length ?? file.size),
      'Cache-Control': 'private, no-store',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      'Accept-Ranges': 'bytes',
      'X-Workspace-Revision': String(auth.state.revision),
    })
    if (visible && entry.ownerId === member.id)
      headers.set('X-File-Version', yield* Fx.wait(fileVersion(entry, file.blob_id ?? id)))
    if (range)
      headers.set('Content-Range', `bytes ${range.offset}-${range.offset + range.length - 1}/${file.size}`)
    const status = range ? 206 : 200
    if (request.method === 'HEAD') return new Response(null, { headers, status })
    const object = yield* Fx.wait(
      env.FILES.get(`${prefix}${file.blob_id ?? id}`, range ? { range } : undefined),
    )
    if (!object || !('body' in object)) return yield* new HttpError(404, 'File not found.')
    if (object.httpEtag) headers.set('ETag', object.httpEtag)
    return new Response(object.body, { headers, status })
  })
}

export function deleteFile(env: Env, auth: AuthContext, id: string, request?: Request) {
  return Effect.gen(function* () {
    const { member, state } = auth
    const entry = state.workspace.files.find((entry) => entry.id === id && entry.ownerId === member.id)
    if (!canAccess(member, 'Files') || !entry) {
      return yield* new HttpError(404, 'File not found.')
    }
    const file = yield* storedFile(env, id, member.id, state.revision)
    const expected = request ? new URL(request.url).searchParams.get('expectedRevision') : null
    if ((file.blob_id || expected !== null) && expected !== String(state.revision))
      return yield* new HttpError(409, 'This file or workspace changed. Refresh Files before deleting.')
    const blobId = file.blob_id ?? id
    if (yield* attached(env, id))
      return yield* new HttpError(
        409,
        'This file is attached to a sent or pending email. Keep the original in Files.',
      )
    const next = yield* writeWorkspaceEffect(
      state,
      { ...state.workspace, files: state.workspace.files.filter((file) => file.id !== id) },
      {
        sessionHash: auth.sessionHash,
        condition: { sql: 'NOT (' + mailUsesFile + ')', params: [id, id] },
        writes: (writeId) => [
          ...archive(env, entry, blobId, 'trash', writeId),
          env.DB.prepare(
            `DELETE FROM workspace_files WHERE id = ? AND owner_id = ?
        AND EXISTS (SELECT 1 FROM workspace_state WHERE id = 1 AND last_write = ?)`,
          ).bind(id, member.id, writeId),
        ],
      },
    ).pipe(Effect.provideService(Fx.Bindings, env))
    if (!next) return yield* new HttpError(409, 'The workspace changed. Try deleting again.')
    return reply(Snapshot, snapshot(next, member))
  })
}

export function emailPreview(raw: ArrayBuffer, metadata: EmailMetadata) {
  return Effect.gen(function* () {
    // Only text leaves this parser. Preserve the complete original in private storage.
    const fallback = {
      subject: metadata.subject,
      body: 'Open the original email to view its content and attachments.',
    }
    // The SMTP envelope can contain a provider bounce address. The visible
    // From and explicit Reply-To headers are the addresses a user expects.
    const large = raw.byteLength > 3 * 1024 * 1024
    const parsedResult = yield* Effect.result(
      Effect.gen(function* () {
        const mail = yield* Fx.wait(
          PostalMime.parse(large ? raw.slice(0, 128 * 1024) : raw, {
            maxNestingDepth: 20,
            maxPartCount: 200,
            maxHeadersSize: 128 * 1024,
            forceRfc822Attachments: true,
          }),
        )
        const text = !large && mail.text?.trim()
        const address = (value?: string) =>
          value && value.length <= 254 && /^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(value)
            ? value
            : undefined
        const from = address(mail.from?.address)
        const reply = mail.replyTo?.length === 1 ? mail.replyTo[0] : undefined
        const replyTo = reply && 'address' in reply ? address(reply.address) : undefined
        return {
          ...(from ? { from } : {}),
          ...(replyTo && replyTo !== from ? { replyTo } : {}),
          subject: (mail.subject || fallback.subject).slice(0, 512),
          body: text ? text.slice(0, 10000) : fallback.body,
        }
      }),
    )
    if (Result.isSuccess(parsedResult)) return parsedResult.success

    return fallback
  })
}

export function receiveEmail(message: ForwardableEmailMessage, env: Env) {
  return Effect.gen(function* () {
    const receivedResult = yield* Effect.result(
      Effect.gen(function* () {
        if (message.rawSize > maxEmailBytes)
          return yield* Effect.fail(new HttpError(413, 'Message is too large.'))
        const raw = yield* Fx.wait(readBoundedStream(message.raw, maxEmailBytes))
        yield* storeInboundEmail(env, emailMetadata(message), raw)
      }),
    )
    if (Result.isFailure(receivedResult)) {
      const error = receivedResult.failure

      if (error instanceof HttpError && (error.status === 404 || error.status === 413)) {
        message.setReject(error.message)
        return
      }
      return yield* Effect.fail(Fx.failure(error))
    }
  })
}

export function storeInboundEmail(env: Env, metadata: EmailMetadata, raw: ArrayBuffer) {
  return Effect.gen(function* () {
    const recipient = metadata.recipient.trim().toLowerCase()
    const state = yield* loadWorkspace().pipe(Effect.provideService(Fx.Bindings, env))
    const recipientMember = state?.workspace.members.find(
      (member) => member.email.trim().toLowerCase() === recipient && canAccess(member, 'Inbox'),
    )
    if (!recipientMember) return yield* new HttpError(404, 'Recipient mailbox is unavailable.')
    const id = yield* Fx.wait(digest(`${recipientMember.id}\n${yield* Fx.wait(hashEmail(raw))}`))
    const receivedAt = new Date().toISOString()
    const file: FileEntry = {
      id,
      ownerId: recipientMember.id,
      name: 'original-message.eml',
      size: raw.byteLength,
      type: 'message/rfc822',
      shared: false,
      createdAt: receivedAt,
    }
    const messageEntry: Message = {
      id: file.id,
      memberId: recipientMember.id,
      from: metadata.sender,
      to: recipient,
      ...(yield* emailPreview(raw, metadata)),
      createdAt: receivedAt,
      read: false,
      fileIds: [file.id],
    }
    for (let attempt = 0; attempt < 4; attempt++) {
      const current = yield* requireWorkspaceEffect().pipe(Effect.provideService(Fx.Bindings, env))
      if (yield* Fx.query(() => env.DB.prepare('SELECT id FROM mailbox WHERE id=?').bind(id).first())) return
      const member = current.workspace.members.find(
        (row) => row.id === recipientMember.id && row.email.trim().toLowerCase() === recipient,
      )
      if (!member || !canAccess(member, 'Inbox'))
        return yield* new HttpError(404, 'Recipient mailbox is unavailable.')
      if ((yield* Fx.wait(usedBytes(env, member.id))) + file.size > member.quotaGB * 1024 ** 3)
        return yield* new HttpError(413, 'Recipient mailbox is full.')
      if (attempt === 0) yield* stageFile(env, file.id, raw)
      const next = yield* writeWorkspaceEffect(current, current.workspace, {
        writes: (writeId) => [
          insertFile(env, file, writeId),
          clearCleanup(env, file.id, writeId),
          env.DB.prepare(
            'INSERT INTO mailbox(id,member_id,sent,is_read,message) SELECT ?,?,0,0,? WHERE EXISTS (SELECT 1 FROM workspace_state WHERE id=1 AND last_write=?)',
          ).bind(id, member.id, JSON.stringify(messageEntry), writeId),
          recordWorkflowReply(env, id, member.id, 'email', metadata.sender),
        ],
      }).pipe(Effect.provideService(Fx.Bindings, env))
      if (next) {
        if (env.SUPPORT_INBOX_EMAIL)
          yield* bridgeSupportEmail(env, metadata, raw, messageEntry, (event) =>
            Fx.run(receiveSupport(env, event)),
          )
        return
      }
    }
    return yield* new HttpError(409, 'The workspace changed. Retry inbound email delivery.')
  })
}
