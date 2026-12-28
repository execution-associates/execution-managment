import { routing, resolveMail } from './mail-routes'
import { notifyMail } from './mail-push'
import { requireAdmin } from './auth'
import { bridgeSupportEmail } from './support-channels'
import { recordWorkflowReply } from './automation'
import { quotaSql, quotaArgs, usedBytes } from './storage-quota'
import { archive, expireRecovery } from './file-recovery'
import { receiveSupport } from './support'
import PostalMime from 'postal-mime'
import type { FileEntry, Message } from '../src/model'
import { officeLimit, officeMime, officePart } from '../src/modules/office-format'
import { canAccess } from './access'
import { driveEntry, fileObject, fileName, safeType, insertFile } from './file-catalog'
import { pruneUploads } from './file-uploads'
import { digest, HttpError, json, readBody, readBoundedStream } from './http'
import {
  type AuthContext,
  type Env,
  readWorkspace,
  requireWorkspace,
  snapshot,
  writeWorkspace,
} from './platform'
import { type EmailMetadata, emailMetadata, hashEmail, maxEmailBytes } from './email-signature'

const maxUpload = 20 * 1024 * 1024
const prefix = 'workspace/'

export async function stageFile(env: Env, id: string, data: Blob | ArrayBuffer) {
  const cleanupAfter = new Date(Date.now() + 30 * 60_000).toISOString()
  await env.DB.prepare('INSERT INTO file_cleanup (id, delete_after) VALUES (?, ?) ON CONFLICT(id) DO NOTHING')
    .bind(id, cleanupAfter)
    .run()
  await env.FILES.put(`${prefix}${id}`, data)
}

function clearCleanup(env: Env, id: string, writeId: string) {
  return env.DB.prepare(
    `DELETE FROM file_cleanup WHERE id = ?
    AND EXISTS (SELECT 1 FROM workspace_state WHERE id = 1 AND last_write = ?)`,
  ).bind(id, writeId)
}

async function cleanFile(env: Env, id: string) {
  await env.FILES.delete(`${prefix}${id}`)
  await env.DB.prepare('DELETE FROM file_cleanup WHERE id = ?').bind(id).run()
}

export async function pruneFiles(env: Env) {
  await pruneUploads(env)
  await expireRecovery(env)
  const due = await env.DB.prepare(
    `SELECT id FROM file_cleanup WHERE delete_after <= ?
    AND NOT EXISTS (SELECT 1 FROM workspace_files WHERE coalesce(blob_id,workspace_files.id) = file_cleanup.id)
    AND NOT EXISTS (SELECT 1 FROM file_recovery WHERE blob_id=file_cleanup.id)
    AND NOT EXISTS (SELECT 1 FROM file_sources WHERE blob_id=file_cleanup.id)
    ORDER BY delete_after LIMIT 25`,
  )
    .bind(new Date().toISOString())
    .all<{ id: string }>()
  await Promise.all(due.results.map(({ id }) => cleanFile(env, id)))
}

async function readUpload(request: Request, limit = maxUpload) {
  const type = request.headers.get('Content-Type')
  if (!type?.toLowerCase().startsWith('multipart/form-data;'))
    throw new HttpError(415, 'Expected a multipart file upload.')
  const bytes = await readBody(request, limit + 16_384)
  const form = await new Response(bytes, { headers: { 'Content-Type': type } }).formData().catch(() => {
    throw new HttpError(400, 'Invalid multipart upload.')
  })
  const upload = form.get('file')
  if (!upload || typeof upload === 'string') throw new HttpError(400, 'Choose a file to upload.')
  if (upload.size > limit)
    throw new HttpError(
      413,
      limit === maxUpload
        ? 'Use the resumable upload endpoint for files over 20 MiB.'
        : 'This editor supports files up to 2 MB.',
    )
  return { upload, form }
}

export async function uploadFile(request: Request, env: Env, auth: AuthContext) {
  if (!canAccess(auth.member, 'Files')) throw new HttpError(403, 'File access is required.')
  const { upload, form } = await readUpload(request)

  const entry: FileEntry = {
    id: crypto.randomUUID(),
    name: fileName(upload.name),
    size: upload.size,
    type: safeType(upload.type),
    ownerId: auth.member.id,
    shared: form.get('shared') === 'true',
    createdAt: new Date().toISOString(),
  }
  if ((await usedBytes(env, auth.member.id)) + entry.size > auth.member.quotaGB * 1024 ** 3)
    throw new HttpError(413, 'The file exceeds your storage quota.')
  await stageFile(env, entry.id, upload)
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const state = await requireWorkspace(env)
      const member = state.workspace.members.find((row) => row.id === auth.member.id)
      if (!member || member.email !== auth.member.email || !canAccess(member, 'Files'))
        throw new HttpError(403, 'File access is required.')
      if ((await usedBytes(env, member.id)) + entry.size > member.quotaGB * 1024 ** 3)
        throw new HttpError(413, 'The file exceeds your storage quota.')
      const next = await writeWorkspace(
        env,
        state,
        { ...state.workspace, files: [...state.workspace.files, entry] },
        {
          sessionHash: auth.sessionHash,
          condition: {
            sql: quotaSql + '+?<=?',
            params: [...quotaArgs(member.id), entry.size, member.quotaGB * 1024 ** 3],
          },
          writes: (id) => [insertFile(env, entry, id), clearCleanup(env, entry.id, id)],
        },
      )
      if (next)
        return json(
          { file: entry, fileVersion: await fileVersion(entry, entry.id), ...snapshot(next, member) },
          201,
        )
    }
    throw new HttpError(409, 'The workspace changed. Try uploading again.')
  } catch (error) {
    await discardStaged(env, entry.id)
    throw error
  }
}

interface StoredFile {
  sharing: string | null
  blob_id: string | null
  revision: number
  name: string
  media_type: string
  size: number
}

async function storedFile(env: Env, id: string, ownerId: string, expectedRevision: number) {
  const file = await env.DB.prepare(
    `SELECT blob_id, name, media_type, size, (SELECT revision FROM workspace_state WHERE id=1) AS revision,
     (SELECT version FROM file_shares WHERE file_id=workspace_files.id LIMIT 1) AS sharing
     FROM workspace_files WHERE id = ? AND owner_id = ?`,
  )
    .bind(id, ownerId)
    .first<StoredFile>()
  if (!file) throw new HttpError(404, 'File not found.')
  // Never resolve a newly private version using an older share permission.
  if (file.revision !== expectedRevision)
    throw new HttpError(409, 'The workspace changed. Refresh Files and try again.')
  return file
}

async function discardStaged(env: Env, blobId: string) {
  const committed = await env.DB.prepare(
    'SELECT id FROM workspace_files WHERE coalesce(blob_id,id)=? UNION ALL SELECT id FROM file_recovery WHERE blob_id=?',
  )
    .bind(blobId, blobId)
    .first()
  if (!committed) await cleanFile(env, blobId).catch(() => undefined)
}

// A new blob is allocated on every edit. Bind the editor to that exact version
// and sharing scope without invalidating its work for unrelated CRM changes.
function fileVersion(file: FileEntry, blobId: string, sharing?: string | null) {
  return digest(
    JSON.stringify([file.id, blobId, file.name, file.ownerId, file.shared, ...(sharing ? [sharing] : [])]),
  )
}
const replacementConflict = 'This file or workspace changed. Reopen the file or choose Save a copy.'
const attachmentConflict =
  'This file is attached to a sent or pending email. Choose Save a copy to keep the original intact.'
const mailUsesFile = `
  EXISTS (SELECT 1 FROM inbox_mail_deliveries d, json_each(d.file_ids) f
    WHERE d.file_ids IS NOT NULL AND d.status <> 'failed' AND f.value = ?)
  OR EXISTS (SELECT 1 FROM mailbox m, json_each(m.message, '$.fileIds') f
    WHERE m.sent=1 AND f.value = ?)`

async function attached(env: Env, id: string) {
  return env.DB.prepare('SELECT 1 WHERE ' + mailUsesFile)
    .bind(id, id)
    .first()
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

export async function replaceFile(request: Request, env: Env, auth: AuthContext, id: string) {
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST to save changes.')
  const { member, state } = auth
  const file = await driveEntry(env, auth, id)
  if (!file || file.ownerId !== member.id) throw new HttpError(404, 'File not found.')
  const kind = file.name.toLowerCase().endsWith('.docx')
    ? 'docx'
    : file.name.toLowerCase().endsWith('.xlsx')
      ? 'xlsx'
      : null
  if (!kind || file.size > officeLimit || ![officeMime[kind], 'application/octet-stream'].includes(file.type))
    throw new HttpError(415, 'Only editable Word documents and Excel spreadsheets can be replaced.')
  const { form, upload } = await readUpload(request, officeLimit)
  const expectedVersion = form.get('expectedVersion')
  if (expectedVersion === null && form.get('expectedRevision') !== String(state.revision))
    throw new HttpError(409, replacementConflict)
  if (!upload.name.toLowerCase().endsWith('.' + kind) || upload.type !== officeMime[kind])
    throw new HttpError(415, 'Save changes in the original file format.')
  const current = await storedFile(env, id, member.id, state.revision)
  if (
    expectedVersion !== null &&
    expectedVersion !== (await fileVersion(file, current.blob_id ?? id, current.sharing))
  )
    throw new HttpError(409, replacementConflict)
  if (current.media_type !== file.type || current.name !== file.name || current.size !== file.size)
    throw new HttpError(409, replacementConflict)
  if (await attached(env, id)) throw new HttpError(409, attachmentConflict)
  if ((await usedBytes(env, member.id)) + upload.size > member.quotaGB * 1024 ** 3)
    throw new HttpError(413, 'Storage is full. Delete old versions or empty Trash to save changes.')
  const oldBlobId = current.blob_id ?? id
  const source = await fileObject(env, oldBlobId)
  if (!source || source.size !== current.size) throw new HttpError(409, replacementConflict)
  checkOfficeFile(await readBoundedStream(source.body, officeLimit), kind)
  const bytes = await upload.arrayBuffer()
  checkOfficeFile(bytes, kind)
  const updated = { ...file, size: upload.size, type: officeMime[kind] }
  const workspace = {
    ...state.workspace,
    files: state.workspace.files.map((item) => (item.id === id ? updated : item)),
  }
  const blobId = crypto.randomUUID()
  // Never overwrite the live object. Publish the new key and retire the old one atomically.
  await stageFile(env, blobId, bytes)
  try {
    const next = await writeWorkspace(env, state, workspace, {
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
    })
    if (!next) throw new HttpError(409, (await attached(env, id)) ? attachmentConflict : replacementConflict)
    return json({
      file: current.sharing ? { ...updated, limited: true } : updated,
      fileVersion: await fileVersion(updated, blobId, current.sharing),
      ...snapshot(next, member),
    })
  } catch (error) {
    // A lost acknowledgement might still have committed the switch.
    await discardStaged(env, blobId)
    throw error
  }
}

export function fileRange(value: string | null, size: number) {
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

const mediaType = (type: string) =>
  type === 'audio/x-m4a' ? 'audio/mp4' : type === 'audio/x-wav' ? 'audio/wav' : type
export const viewable = (type: string) => inlineTypes.has(mediaType(type))

// The caller has already decided that this request may read the file.
export async function sendStoredFile(
  request: Request,
  env: Env,
  file: { name: string; media_type: string; size: number },
  blobId: string,
  extra: Record<string, string>,
) {
  const range = fileRange(request.headers.get('Range'), file.size)
  if (range === null)
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${file.size}` } })
  const type = viewable(file.media_type) ? mediaType(file.media_type) : 'application/octet-stream'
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
    ...extra,
  })
  if (range)
    headers.set('Content-Range', `bytes ${range.offset}-${range.offset + range.length - 1}/${file.size}`)
  const status = range ? 206 : 200
  if (request.method === 'HEAD') return new Response(null, { headers, status })
  const object = await fileObject(env, blobId, range)
  if (!object || !('body' in object)) throw new HttpError(404, 'File not found.')
  if (object.httpEtag) headers.set('ETag', object.httpEtag)
  return new Response(object.body, { headers, status })
}

export async function downloadFile(request: Request, env: Env, auth: AuthContext, id: string) {
  const { member } = auth
  const entry = await driveEntry(env, auth, id)
  const mail =
    canAccess(member, 'Inbox') &&
    (await env.DB.prepare('SELECT id FROM mailbox WHERE member_id=? AND id=?').bind(member.id, id).first())
  if (!entry && !mail) throw new HttpError(404, 'File not found.')
  const file = await storedFile(env, id, entry?.ownerId ?? member.id, auth.state.revision)
  const response = await sendStoredFile(request, env, file, file.blob_id ?? id, {
    'X-Workspace-Revision': String(auth.state.revision),
    ...(entry && entry.ownerId === member.id
      ? { 'X-File-Version': await fileVersion(entry, file.blob_id ?? id, file.sharing) }
      : {}),
  })
  // Members can ask for a PDF in the browser's own viewer. It stays sandboxed and only the CRM may frame
  // it. Every other request, public links included, still gets a download.
  const query = new URL(request.url).searchParams
  if (
    response.ok &&
    file.media_type === 'application/pdf' &&
    query.has('preview') &&
    !query.has('download')
  ) {
    const { headers } = response
    headers.set('Content-Type', 'application/pdf')
    headers.set('Content-Disposition', headers.get('Content-Disposition')!.replace(/^attachment/, 'inline'))
    headers.set('Content-Security-Policy', "default-src 'none'; sandbox; frame-ancestors 'self'")
  }
  return response
}

export async function deleteFile(env: Env, auth: AuthContext, id: string, request?: Request) {
  const { member, state } = auth
  const entry = await driveEntry(env, auth, id)
  if (!entry || entry.ownerId !== member.id) {
    throw new HttpError(404, 'File not found.')
  }
  const file = await storedFile(env, id, member.id, state.revision)
  const expected = request ? new URL(request.url).searchParams.get('expectedRevision') : null
  if ((file.blob_id || expected !== null) && expected !== String(state.revision))
    throw new HttpError(409, 'This file or workspace changed. Refresh Files before deleting.')
  const blobId = file.blob_id ?? id
  if (await attached(env, id))
    throw new HttpError(409, 'This file is attached to a sent or pending email. Keep the original in Files.')
  const next = await writeWorkspace(
    env,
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
  )
  if (!next) throw new HttpError(409, 'The workspace changed. Try deleting again.')
  return json(snapshot(next, member))
}

export async function emailPreview(raw: ArrayBuffer, metadata: EmailMetadata) {
  // Only text leaves this parser. Preserve the complete original in private storage.
  const fallback = {
    subject: metadata.subject,
    body: 'Open the original email to view its content and attachments.',
  }
  // The SMTP envelope can contain a provider bounce address. The visible
  // From and explicit Reply-To headers are the addresses a user expects.
  const large = raw.byteLength > 3 * 1024 * 1024
  try {
    const mail = await PostalMime.parse(large ? raw.slice(0, 128 * 1024) : raw, {
      maxNestingDepth: 20,
      maxPartCount: 200,
      maxHeadersSize: 128 * 1024,
      forceRfc822Attachments: true,
    })
    const text = !large && mail.text?.trim()
    const address = (value?: string) =>
      value && value.length <= 254 && /^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(value) ? value : undefined
    const from = address(mail.from?.address)
    const reply = mail.replyTo?.length === 1 ? mail.replyTo[0] : undefined
    const replyTo = reply && 'address' in reply ? address(reply.address) : undefined
    return {
      ...(from ? { from } : {}),
      ...(replyTo && replyTo !== from ? { replyTo } : {}),
      subject: (mail.subject || fallback.subject).slice(0, 512),
      body: text ? text.slice(0, 10000) : fallback.body,
    }
  } catch {
    return fallback
  }
}

export async function receiveEmail(message: ForwardableEmailMessage, env: Env) {
  try {
    if (message.rawSize > maxEmailBytes) throw new HttpError(413, 'Message is too large.')
    const raw = await readBoundedStream(message.raw, maxEmailBytes)
    await storeInboundEmail(env, emailMetadata(message), raw)
  } catch (error) {
    if (error instanceof HttpError && (error.status === 404 || error.status === 413)) {
      message.setReject(error.message)
      return
    }
    throw error
  }
}

interface ArchivedMail {
  memberId: string
  sent: boolean
  date: string
  read: boolean
  sessionHash: string
  revision: number
}

export async function importEmail(req: Request, env: Env, auth: AuthContext) {
  requireAdmin(auth)
  if (req.method !== 'POST') throw new HttpError(405, 'Use POST.')
  const h = req.headers
  const memberId = h.get('X-Mail-Member') || ''
  const direction = h.get('X-Mail-Direction')
  if (!memberId || !['sent', 'received'].includes(direction ?? ''))
    throw new HttpError(400, 'Choose a mailbox and direction.')
  const raw = await readBody(req, maxEmailBytes)
  const parsed = await PostalMime.parse(raw.slice(0, 128 * 1024), {
    maxNestingDepth: 20,
    maxPartCount: 200,
    maxHeadersSize: 128 * 1024,
  }).catch(() => {
    throw new HttpError(400, 'Cannot parse this email. Check the original message headers.')
  })
  const date = new Date(h.get('X-Mail-Date') || parsed.date || '')
  if (!raw.byteLength || !Number.isFinite(+date) || !parsed.from?.address)
    throw new HttpError(400, 'An original message with sender and valid date is required.')
  const to = parsed.to?.find((a) => 'address' in a)
  const recipient = h.get('X-Mail-Recipient') || (to && 'address' in to ? to.address : '') || ''
  if (!recipient && direction === 'sent') throw new HttpError(400, 'Supply the sent recipient.')
  const saved = await storeInboundEmail(
    env,
    {
      sender: parsed.from.address,
      recipient,
      subject: parsed.subject || '(No subject)',
      contentType: '',
      transferEncoding: '',
    },
    raw,
    {
      memberId,
      sent: direction === 'sent',
      date: date.toISOString(),
      read: h.get('X-Mail-Read') !== '0',
      sessionHash: auth.sessionHash,
      revision: auth.state.revision,
    },
  )
  return json({ imported: !!saved })
}

export async function storeInboundEmail(
  env: Env,
  metadata: EmailMetadata,
  raw: ArrayBuffer,
  history?: ArchivedMail,
) {
  const recipient = metadata.recipient.trim().toLowerCase()
  const hash = await hashEmail(raw)
  const createdAt = history?.date ?? new Date().toISOString()
  const preview = await emailPreview(raw, metadata)
  const sent = !!history?.sent
  const read = sent || !!history?.read
  const staged = new Set<string>()
  for (let attempt = 0; attempt < 4; attempt++) {
    const current = await readWorkspace(env)
    if (!current) throw new HttpError(404, 'Recipient mailbox is unavailable.')
    if (history && history.revision !== current.revision) throw new HttpError(409, 'Please retry the import.')
    const members = current.workspace.members
    const targets = history
      ? members.filter((m) => m.id === history.memberId && canAccess(m, 'Inbox'))
      : resolveMail(await routing(env), members, recipient)
    if (!targets.length) throw new HttpError(404, 'Recipient mailbox is unavailable.')
    const entries: { file: FileEntry; member: (typeof members)[number]; message: Message }[] = []
    for (const member of targets) {
      const id = await digest(member.id + '\n' + (sent ? 'sent\n' : '') + hash)
      if (await env.DB.prepare('SELECT id FROM mailbox WHERE id=?').bind(id).first()) continue
      if ((await usedBytes(env, member.id)) + raw.byteLength > member.quotaGB * 1024 ** 3)
        throw new HttpError(413, 'Recipient mailbox is full.')
      const file: FileEntry = {
        id,
        ownerId: member.id,
        name: 'original-message.eml',
        size: raw.byteLength,
        type: 'message/rfc822',
        shared: false,
        createdAt,
      }
      const message: Message = {
        id,
        memberId: member.id,
        from: metadata.sender,
        to: recipient || member.email,
        ...preview,
        createdAt,
        read,
        fileIds: [id],
        ...(sent ? { direction: 'sent' as const } : {}),
      }
      entries.push({ member, file, message })
    }
    if (!entries.length) return false
    for (const { file } of entries) {
      if (!staged.has(file.id)) {
        await stageFile(env, file.id, raw)
        staged.add(file.id)
      }
    }
    const next = await writeWorkspace(env, current, current.workspace, {
      sessionHash: history?.sessionHash,
      writes: (writeId) =>
        entries.flatMap(({ file, member, message }) => [
          insertFile(env, file, writeId, false),
          clearCleanup(env, file.id, writeId),
          env.DB.prepare(
            'INSERT INTO mailbox(id,member_id,sent,is_read,message) SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM workspace_state WHERE id=1 AND last_write=?)',
          ).bind(file.id, member.id, +sent, +read, JSON.stringify(message), writeId),
          ...(history ? [] : [recordWorkflowReply(env, file.id, member.id, 'email', metadata.sender)]),
        ]),
    })
    if (!next) continue
    if (!history) {
      await Promise.allSettled(
        entries.map(({ member }) => notifyMail(env, member.id, member.email.trim().toLowerCase())),
      )
      if (env.SUPPORT_INBOX_EMAIL)
        await bridgeSupportEmail(env, metadata, raw, entries[0].message, (event) =>
          receiveSupport(env, event),
        )
    }
    return true
  }
  throw new HttpError(409, 'The workspace changed. Retry inbound email delivery.')
}
