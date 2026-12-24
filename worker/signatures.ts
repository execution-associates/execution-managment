import { checkRecipients, mailAddress } from '../src/mail-compose'
import {
  fieldLabel,
  maxFields,
  maxSigners,
  type FieldKind,
  type FilledField,
  type Mark,
  type PageSize,
  type SignDetail,
  type SignSummary,
  type TeamSigner,
} from '../src/signing'
import type { FileEntry, Member } from '../src/model'
import { canAccess } from './access'
import { wordToPdf } from './docx-pdf'
import { driveEntry, fileName, fileObject, insertFile } from './file-catalog'
import { discardStaged, stageFile } from './files'
import { HttpError, isObject, json, readBoundedStream, readJsonObject, requiredText } from './http'
import { assetFonts } from './pdf-fonts'
import { requireWorkspace, writeWorkspace, type AuthContext, type Env } from './platform'
import { lookup } from './records'
import { copyDays, dispatchSignMail, mailBlocker, queueMail } from './sign-mail'
import { completePdf, freezePdf } from './sign-pdf'
import {
  addEvent,
  atRevision,
  eventsOf,
  fieldsOf,
  maxSignBytes,
  readSignBlob,
  sha256,
  signersOf,
  type FieldRow,
  type RequestRow,
  type SignerRow,
} from './sign-store'
import { usedBytes } from './storage-quota'

const day = 86400_000
const invitesPerHour = 60
const bad = (message: string) => new HttpError(400, message)
const conflict = () => new HttpError(409, 'This request changed. Reopen it and check the current version.')
const missing = () => new HttpError(404, 'Signature request not found.')
const visible = "(owner_id=? OR (shared=1 AND status<>'draft'))"

async function requestFor(env: Env, member: Member, id: string) {
  const row = await env.DB.prepare('SELECT * FROM sign_requests WHERE id=? AND ' + visible)
    .bind(id, member.id)
    .first<RequestRow>()
  if (!row) throw missing()
  return row
}
const publicStatus = (row: RequestRow, now = Date.now()) =>
  row.status === 'sent' && row.expires_at! <= now ? 'expired' : row.status

function summary(row: RequestRow, member: Member) {
  return {
    id: row.id,
    title: row.title,
    status: publicStatus(row),
    own: row.owner_id === member.id,
    shared: Boolean(row.shared),
    createdAt: row.created_at,
    sentAt: row.sent_at,
    expiresAt: row.expires_at,
    closedAt: row.closed_at,
    finalFileId: row.final_file_id,
  }
}
async function detail(env: Env, auth: AuthContext, id: string): Promise<SignDetail> {
  const row = await requestFor(env, auth.member, id)
  const [signers, fields, events, mail] = await Promise.all([
    signersOf(env, id),
    fieldsOf(env, id),
    eventsOf(env, id),
    env.DB.prepare(
      "SELECT signer_id,status FROM sign_mail WHERE request_id=? AND signer_id IS NOT NULL AND kind IN ('invite','reminder') ORDER BY created_at,rowid",
    )
      .bind(id)
      .all<{ signer_id: string; status: TeamSigner['mail'] }>(),
  ])
  const delivery = new Map(mail.results.map((m) => [m.signer_id, m.status]))
  return {
    ...summary(row, auth.member),
    revision: row.revision,
    message: row.message,
    ordered: Boolean(row.ordered),
    days: row.days,
    contactId: row.contact_id,
    dealId: row.deal_id,
    sourceName: row.source_name,
    sourceHash: row.source_hash,
    hash: row.hash,
    finalHash: row.final_hash,
    pages: JSON.parse(row.pages),
    notes: JSON.parse(row.notes),
    signers: signers.map((s) => ({
      id: s.id,
      name: s.name,
      email: s.email,
      viewedAt: s.viewed_at,
      consentedAt: s.consented_at,
      signedAt: s.signed_at,
      declinedAt: s.declined_at,
      mail: delivery.get(s.id) ?? '',
    })),
    fields: fields.map(({ signer_id, id, kind, page, x, y, w, h }) => ({
      id,
      signerId: signer_id,
      kind,
      page,
      x,
      y,
      w,
      h,
    })),
    events,
    blocker: canAccess(auth.member, 'Inbox')
      ? mailBlocker(env, auth.member)
      : 'Sending for signature emails people outside the team, so it needs Inbox access.',
  }
}

export function pdfResponse(bytes: Uint8Array, name?: string) {
  return new Response(bytes as Uint8Array<ArrayBuffer>, {
    headers: {
      'Content-Type': name ? 'application/octet-stream' : 'application/pdf',
      'Content-Length': String(bytes.length),
      'Content-Disposition': name
        ? "attachment; filename*=UTF-8''" +
          encodeURIComponent(name.toWellFormed()).replace(
            /['()*]/g,
            (c) => '%' + c.charCodeAt(0).toString(16),
          )
        : 'inline',
      'Cache-Control': 'private, no-store',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
// The record says when an AI app acted for someone.
const actor = (auth: AuthContext) =>
  'By ' + auth.member.name + (auth.key || auth.agent ? ', through a connected AI app' : '')
export const signedName = (title: string) =>
  fileName(Array.from(title).slice(0, 180).join('') + ' (signed).pdf')

async function create(request: Request, env: Env, auth: AuthContext) {
  const { member } = auth
  const body = await readJsonObject(request)
  const file = await driveEntry(env, auth, requiredText(body.fileId, 'file', 100))
  if (!file) throw new HttpError(404, 'File not found.')
  const name = file.name.toLowerCase()
  const word = name.endsWith('.docx')
  if (name.endsWith('.doc'))
    throw new HttpError(415, 'This is an older Word format. Save it as .docx or PDF, then upload that copy.')
  if (!word && !name.endsWith('.pdf')) throw new HttpError(415, 'Choose a PDF or a Word document (.docx).')
  const tooLarge = () => new HttpError(413, 'Documents for signature can be up to 10 MiB.')
  if (file.size > maxSignBytes) throw tooLarge()
  const stored = await env.DB.prepare(
    'SELECT coalesce(blob_id,id) AS blob FROM workspace_files WHERE id=? AND size=?',
  )
    .bind(file.id, file.size)
    .first<{ blob: string }>()
  const object = stored && (await fileObject(env, stored.blob))
  if (!object || !('body' in object)) throw new HttpError(404, 'File not found.')
  const source = new Uint8Array(await readBoundedStream(object.body, maxSignBytes))
  const title = Array.from(file.name.replace(/\.(pdf|docx)$/i, '').trim() || 'Document')
    .slice(0, 150)
    .join('')
  const converted = word ? await wordToPdf(source, assetFonts(env), title) : { bytes: source, warnings: [] }
  const { bytes, pages } = await freezePdf(converted.bytes)
  if (bytes.length > maxSignBytes) throw tooLarge()
  if ((await usedBytes(env, member.id)) + bytes.length > member.quotaGB * 1024 ** 3)
    throw new HttpError(413, 'Storage is full. Remove old files or empty Trash first.')
  const id = crypto.randomUUID()
  const blob = crypto.randomUUID()
  const now = Date.now()
  await stageFile(env, blob, new Blob([bytes as Uint8Array<ArrayBuffer>]))
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO sign_requests(id,owner_id,title,revision,shared,source_name,source_hash,blob_id,size,hash,pages,notes,created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).bind(
      id,
      member.id,
      title,
      crypto.randomUUID(),
      Number(file.shared),
      file.name,
      await sha256(source),
      blob,
      bytes.length,
      await sha256(bytes),
      JSON.stringify(pages),
      JSON.stringify(converted.warnings),
      now,
    ),
    env.DB.prepare('DELETE FROM file_cleanup WHERE id=?').bind(blob),
    addEvent(env, { requestId: id, kind: 'created', detail: 'From ' + file.name }, { sql: '1', params: [] }),
  ])
  return json({ id }, 201)
}

function draftInput(body: Record<string, unknown>, pages: PageSize[]) {
  const title = requiredText(body.title, 'document title', 200)
  if (/[\u0000-\u001f\u007f]/.test(title)) throw bad('Use a single line for the title.')
  const message = typeof body.message === 'string' ? body.message.trim() : ''
  if (message.length > 2000 || /[\u0000-\u0009\u000b-\u001f\u007f]/.test(message.replaceAll('\r', '')))
    throw bad('Keep the message under 2,000 characters.')
  const days = body.days
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > 90)
    throw bad('Links can last from 1 to 90 days.')
  if (!Array.isArray(body.signers) || body.signers.length > maxSigners)
    throw bad(`Add up to ${maxSigners} signers.`)
  const signers = body.signers.map((s) => {
    if (!isObject(s) || typeof s.id !== 'string' || !/^[\w-]{1,60}$/.test(s.id))
      throw bad('Check the signers.')
    const name = typeof s.name === 'string' ? s.name.trim() : ''
    const email = typeof s.email === 'string' ? s.email.trim().toLowerCase() : ''
    if (name.length > 120 || email.length > 254 || /[\u0000-\u001f\u007f]/.test(name + email))
      throw bad('Check the signers.')
    return { id: s.id, name, email }
  })
  if (new Set(signers.map((s) => s.id)).size !== signers.length) throw bad('Check the signers.')
  if (!Array.isArray(body.fields) || body.fields.length > maxFields)
    throw bad(`Place up to ${maxFields} fields.`)
  const fields = body.fields.map((f) => {
    const n = (key: string) =>
      isObject(f) && typeof f[key] === 'number' && Number.isFinite(f[key]) ? (f[key] as number) : NaN
    const [page, x, y, w, h] = ['page', 'x', 'y', 'w', 'h'].map(n)
    if (
      !isObject(f) ||
      !signers.some((s) => s.id === f.signerId) ||
      typeof f.kind !== 'string' ||
      !Object.hasOwn(fieldLabel, f.kind) ||
      !Number.isInteger(page) ||
      !pages[page] ||
      !(w >= 0.01 && h >= 0.005 && x >= 0 && y >= 0 && x + w <= 1.0001 && y + h <= 1.0001)
    )
      throw bad('A field is outside its page. Move it and try again.')
    return { signerId: f.signerId as string, kind: f.kind as FieldKind, page, x, y, w, h }
  })
  const link = (key: string) => {
    const value = body[key] ?? ''
    if (typeof value !== 'string' || !/^[\w.-]{0,100}$/.test(value))
      throw bad('Choose a valid contact or deal.')
    return value
  }
  return {
    title,
    message,
    days,
    signers,
    fields,
    ordered: body.ordered === true,
    shared: body.shared === true,
    contactId: link('contactId'),
    dealId: link('dealId'),
  }
}

async function checkLinks(env: Env, member: Member, contactId: string, dealId: string, row: RequestRow) {
  if (contactId && contactId !== row.contact_id) {
    if (!canAccess(member, 'Contacts') || !(await lookup(env, 'contacts', [contactId])).length)
      throw bad('Choose a contact you can open.')
  }
  if (dealId && dealId !== row.deal_id) {
    const [deal] = canAccess(member, 'Pipeline') ? await lookup(env, 'deals', [dealId]) : []
    if (!deal || (member.role === 'member' && deal.ownerId !== member.id))
      throw bad('Choose a deal you can open.')
  }
}

async function saveDraft(env: Env, auth: AuthContext, row: RequestRow, body: Record<string, unknown>) {
  if (row.status !== 'draft')
    throw new HttpError(409, 'This document was already sent and can no longer change.')
  const draft = draftInput(body, JSON.parse(row.pages))
  await checkLinks(env, auth.member, draft.contactId, draft.dealId, row)
  const filled = draft.signers.filter((s) => s.email).map((s) => s.email)
  if (new Set(filled).size !== filled.length)
    throw bad('Each signer needs a different email address. One person can have several fields.')
  const revision = crypto.randomUUID()
  const guard = atRevision(row.id, revision)
  // Browser IDs only link fields to signers. Stored IDs are always new.
  const ids = new Map(draft.signers.map((s) => [s.id, crypto.randomUUID()]))
  const result = await env.DB.batch([
    env.DB.prepare(
      `UPDATE sign_requests SET title=?,message=?,days=?,ordered=?,shared=?,contact_id=?,deal_id=?,revision=?
       WHERE id=? AND revision=? AND status='draft'`,
    ).bind(
      draft.title,
      draft.message,
      draft.days,
      Number(draft.ordered),
      Number(draft.shared),
      draft.contactId,
      draft.dealId,
      revision,
      row.id,
      String(body.revision ?? ''),
    ),
    env.DB.prepare('DELETE FROM sign_signers WHERE request_id=? AND ' + guard.sql).bind(
      row.id,
      ...guard.params,
    ),
    env.DB.prepare(
      `INSERT INTO sign_signers(id,request_id,position,name,email)
       SELECT json_extract(value,'$.id'),?,key,json_extract(value,'$.name'),json_extract(value,'$.email') FROM json_each(?) WHERE ${guard.sql}`,
    ).bind(
      row.id,
      // Unfinished rows keep a placeholder address so two blank signers can be saved.
      JSON.stringify(
        draft.signers.map((s) => ({ ...s, id: ids.get(s.id), email: s.email || ' ' + ids.get(s.id) })),
      ),
      ...guard.params,
    ),
    env.DB.prepare(
      `INSERT INTO sign_fields(id,request_id,signer_id,kind,page,x,y,w,h)
       SELECT json_extract(value,'$.id'),?,json_extract(value,'$.signer'),json_extract(value,'$.kind'),json_extract(value,'$.page'),
       json_extract(value,'$.x'),json_extract(value,'$.y'),json_extract(value,'$.w'),json_extract(value,'$.h') FROM json_each(?) WHERE ${guard.sql}`,
    ).bind(
      row.id,
      JSON.stringify(
        draft.fields.map((f) => ({ ...f, id: crypto.randomUUID(), signer: ids.get(f.signerId) })),
      ),
      ...guard.params,
    ),
  ])
  if (result[0].meta.changes !== 1) throw conflict()
}

async function send(request: Request, env: Env, auth: AuthContext, row: RequestRow, revision: unknown) {
  const { member } = auth
  if (row.status !== 'draft') throw new HttpError(409, 'This document was already sent.')
  if (!canAccess(member, 'Inbox'))
    throw new HttpError(
      403,
      'Sending for signature emails people outside the team, so it needs Inbox access.',
    )
  const blocker = mailBlocker(env, member)
  if (blocker) throw new HttpError(503, blocker)
  const [signers, fields] = await Promise.all([signersOf(env, row.id), fieldsOf(env, row.id)])
  if (!signers.length) throw bad('Add at least one signer.')
  for (const s of signers) {
    if (!s.name) throw bad('Enter a name for every signer.')
    if (!mailAddress(s.email) || !checkRecipients(s.email, [], []).ok)
      throw bad(`Enter a valid email address for ${s.name}.`)
    if (!fields.some((f) => f.signer_id === s.id && f.kind === 'signature'))
      throw bad(`Place a signature field for ${s.name}.`)
  }
  await readSignBlob(env, row.blob_id, row.hash)
  const now = Date.now()
  const recent = await env.DB.prepare(
    `SELECT count(*) AS n FROM sign_mail m JOIN sign_requests r ON r.id=m.request_id
     WHERE r.owner_id=? AND m.created_at>? AND m.kind IN ('invite','reminder')`,
  )
    .bind(member.id, now - 3600_000)
    .first<{ n: number }>()
  if ((recent?.n ?? 0) + signers.length > invitesPerHour)
    throw new HttpError(429, 'You reached the hourly limit for signing emails. Try again later.')
  const next = crypto.randomUUID()
  const guard = atRevision(row.id, next)
  // Access can end while this runs, so the write itself checks it again.
  const access = auth.key ?? {
    sql: 'EXISTS(SELECT 1 FROM member_sessions WHERE token_hash=? AND revoked_at IS NULL AND expires_at>?)',
    params: [auth.sessionHash, new Date(now).toISOString()],
  }
  const first = row.ordered ? signers.slice(0, 1) : signers
  const result = await env.DB.batch([
    env.DB.prepare(
      `UPDATE sign_requests SET status='sent',sent_at=?,expires_at=?,revision=? WHERE id=? AND revision=? AND status='draft' AND ${access.sql}`,
    ).bind(now, now + row.days * day, next, row.id, String(revision ?? ''), ...access.params),
    addEvent(env, { requestId: row.id, kind: 'sent', request, detail: actor(auth), at: now }, guard),
    ...first.map((s) => queueMail(env, { requestId: row.id, signerId: s.id, kind: 'invite' }, guard)),
  ])
  if (result[0].meta.changes !== 1) throw conflict()
  await dispatchSignMail(env, row.id)
}

async function remind(env: Env, auth: AuthContext, row: RequestRow, signerId: unknown) {
  if (publicStatus(row) !== 'sent') throw conflict()
  const blocker = mailBlocker(env, auth.member)
  if (blocker) throw new HttpError(503, blocker)
  const signers = await signersOf(env, row.id)
  const signer = signers.find((s) => s.id === signerId)
  if (!signer || signer.signed_at) throw bad('Choose someone who has not signed yet.')
  if (row.ordered && signers.some((s) => s.position < signer.position && !s.signed_at))
    throw bad('It is not this person’s turn yet.')
  const now = Date.now()
  const result = await queueMail(
    env,
    { requestId: row.id, signerId: signer.id, kind: 'reminder' },
    {
      sql: `EXISTS(SELECT 1 FROM sign_requests WHERE id=? AND status='sent') AND NOT EXISTS(
        SELECT 1 FROM sign_mail WHERE signer_id=? AND kind IN ('invite','reminder') AND status IN ('queued','sending','accepted') AND created_at>?)`,
      params: [row.id, signer.id, now - 10 * 60_000],
    },
  ).run()
  if (!result.meta.changes)
    throw new HttpError(429, 'An email went out in the last 10 minutes. Wait before reminding again.')
  await dispatchSignMail(env, row.id)
}

export function closeRequest(
  env: Env,
  row: RequestRow,
  status: 'cancelled' | 'expired',
  request?: Request,
  who = '',
) {
  const next = crypto.randomUUID()
  const now = Date.now()
  return env.DB.batch([
    env.DB.prepare(
      `UPDATE sign_requests SET status=?,closed_at=?,revision=? WHERE id=? AND status='sent'${status === 'expired' ? ' AND expires_at<=' + now : ''}`,
    ).bind(status, now, next, row.id),
    addEvent(
      env,
      { requestId: row.id, kind: status, request, detail: who, at: now },
      atRevision(row.id, next),
    ),
  ])
}

export async function signatures(request: Request, env: Env, auth: AuthContext, pathname: string) {
  const { member } = auth
  if (!canAccess(member, 'Files')) throw new HttpError(403, 'Files access is required.')
  const [id, part, extra] = pathname.slice('/api/signatures'.length).split('/').slice(1)
  if (!id) {
    if (request.method === 'POST') return create(request, env, auth)
    if (request.method !== 'GET') throw new HttpError(405, 'Use GET or POST.')
    const query = new URL(request.url).searchParams
    const filters = (['deal', 'contact'] as const).filter((k) => query.get(k))
    const before = Number(query.get('before')) || Number.MAX_SAFE_INTEGER
    const { results } = await env.DB.prepare(
      `SELECT * FROM sign_requests WHERE ${visible} AND created_at<? ${filters.map((k) => `AND ${k}_id=?`).join(' ')} ORDER BY created_at DESC LIMIT 51`,
    )
      .bind(member.id, before, ...filters.map((k) => query.get(k)!))
      .all<RequestRow>()
    const rows = results.slice(0, 50)
    const people = await env.DB.prepare(
      'SELECT request_id,name,signed_at FROM sign_signers WHERE request_id IN (SELECT value FROM json_each(?)) ORDER BY position',
    )
      .bind(JSON.stringify(rows.map((r) => r.id)))
      .all<{ request_id: string; name: string; signed_at: number | null }>()
    const list: SignSummary[] = rows.map((row) => ({
      ...summary(row, member),
      signers: people.results
        .filter((p) => p.request_id === row.id)
        .map((p) => ({ name: p.name, signedAt: p.signed_at })),
    }))
    return json({ requests: list, more: results.length > 50 ? rows[49].created_at : null })
  }
  if (!/^[\w-]{1,60}$/.test(id) || extra !== undefined) throw missing()
  if (part) {
    if (request.method !== 'GET') throw new HttpError(405, 'Use GET.')
    const row = await requestFor(env, member, id)
    if (part === 'document') return pdfResponse(await readSignBlob(env, row.blob_id, row.hash))
    if (part === 'signed' && row.final_file_id)
      return pdfResponse(
        await readSignBlob(env, row.final_file_id, row.final_hash!, true),
        signedName(row.title),
      )
    throw missing()
  }
  if (request.method === 'GET') return json(clean(await detail(env, auth, id)))
  if (request.method !== 'POST') throw new HttpError(405, 'Use GET or POST.')
  const body = await readJsonObject(request, 256_000)
  const row = await requestFor(env, member, id)
  if (body.action === 'verify') {
    // readSignBlob throws when a stored copy differs from its recorded hash.
    await readSignBlob(env, row.blob_id, row.hash)
    if (row.final_file_id) await readSignBlob(env, row.final_file_id, row.final_hash!, true)
    return json({ ok: true })
  }
  const manage = row.owner_id === member.id || (member.role === 'admin' && body.action === 'cancel')
  if (!manage) throw new HttpError(403, 'Only the person who sent this request can change it.')
  if (body.action === 'save') await saveDraft(env, auth, row, body)
  else if (body.action === 'send') await send(request, env, auth, row, body.revision)
  else if (body.action === 'remind') await remind(env, auth, row, body.signerId)
  else if (body.action === 'cancel') {
    const [result] = await closeRequest(env, row, 'cancelled', request, actor(auth))
    if (result.meta.changes !== 1) throw conflict()
  } else if (body.action === 'discard') {
    const [, result] = await env.DB.batch([
      env.DB.prepare(
        "INSERT OR IGNORE INTO file_cleanup(id,delete_after) SELECT blob_id,? FROM sign_requests WHERE id=? AND status='draft'",
      ).bind(new Date().toISOString(), id),
      env.DB.prepare("DELETE FROM sign_requests WHERE id=? AND status='draft'").bind(id),
    ])
    if (!result.meta.changes)
      throw new HttpError(409, 'Sent documents keep their record. Cancel the request instead.')
    return json({ discarded: true })
  } else throw bad('Choose a valid action.')
  return json(clean(await detail(env, auth, id)))
}
// Placeholder addresses of unfinished draft rows stay on the server.
const clean = (d: SignDetail): SignDetail => ({
  ...d,
  signers: d.signers.map((s) => ({ ...s, email: s.email.startsWith(' ') ? '' : s.email })),
})

export function filledFields(fields: FieldRow[], signers: SignerRow[]): FilledField[] {
  return fields.flatMap(({ signer_id, id, kind, page, x, y, w, h }): FilledField[] => {
    const signer = signers.find((s) => s.id === signer_id)
    if (!signer?.signed_at) return []
    const place = { id, kind, page, x, y, w, h }
    if (kind === 'signature') return [{ ...place, mark: JSON.parse(signer.mark!) as Mark }]
    return [
      {
        ...place,
        text:
          (kind === 'name'
            ? signer.signed_name
            : kind === 'title'
              ? signer.signed_title
              : signer.signed_date) ?? '',
      },
    ]
  })
}

// Runs after the last signature and again from the scheduled job until it succeeds.
export async function finishRequest(env: Env, id: string) {
  const row = await env.DB.prepare("SELECT * FROM sign_requests WHERE id=? AND status='finishing'")
    .bind(id)
    .first<RequestRow>()
  if (!row) return
  const [signers, fields, events, frozen] = await Promise.all([
    signersOf(env, id),
    fieldsOf(env, id),
    eventsOf(env, id),
    readSignBlob(env, row.blob_id, row.hash),
  ])
  const { workspace } = await requireWorkspace(env)
  const owner = workspace.members.find((m) => m.id === row.owner_id)
  const completedAt = Math.max(...signers.map((s) => s.signed_at ?? 0))
  const bytes = await completePdf(
    frozen,
    filledFields(fields, signers),
    {
      id,
      title: row.title,
      company: workspace.company || 'the sender',
      sender: owner ? `${owner.name} (${owner.email || 'no email address'})` : 'a former team member',
      sourceName: row.source_name,
      sourceHash: row.source_hash,
      hash: row.hash,
      pageCount: (JSON.parse(row.pages) as PageSize[]).length,
      sentAt: row.sent_at!,
      completedAt,
      signers: signers.map((s) => ({
        name: s.name,
        email: s.email,
        signedName: s.signed_name!,
        signedTitle: s.signed_title ?? '',
        events: events.filter(
          (e) => e.signerId === s.id && ['opened', 'consented', 'signed'].includes(e.kind),
        ),
      })),
      events: events.map((e) => ({ ...e, who: signers.find((s) => s.id === e.signerId)?.name ?? e.detail })),
    },
    assetFonts(env),
  )
  const hash = await sha256(bytes)
  const file: FileEntry = {
    id: crypto.randomUUID(),
    ownerId: row.owner_id,
    name: signedName(row.title),
    type: 'application/pdf',
    size: bytes.length,
    shared: Boolean(row.shared),
    createdAt: new Date().toISOString(),
  }
  await stageFile(env, file.id, new Blob([bytes as Uint8Array<ArrayBuffer>]))
  try {
    for (let attempt = 0; attempt < 6; attempt++) {
      const state = await requireWorkspace(env)
      // A finished contract is always kept, even over the storage allowance or after its sender left.
      const keeper =
        state.workspace.members.find((m) => m.id === row.owner_id) ??
        state.workspace.members.find((m) => m.role === 'admin' && m.active)
      if (keeper) file.ownerId = keeper.id
      const now = Date.now()
      const next = await writeWorkspace(
        env,
        state,
        { ...state.workspace, files: [...state.workspace.files, file] },
        {
          condition: {
            sql: "EXISTS(SELECT 1 FROM sign_requests WHERE id=? AND status='finishing')",
            params: [id],
          },
          writes: (writeId) => {
            const done = {
              sql: 'EXISTS(SELECT 1 FROM workspace_state WHERE id=1 AND last_write=?)',
              params: [writeId],
            }
            return [
              insertFile(env, file, writeId),
              env.DB.prepare('DELETE FROM file_cleanup WHERE id=? AND ' + done.sql).bind(file.id, writeId),
              env.DB.prepare(
                `UPDATE sign_requests SET status='completed',closed_at=?,final_file_id=?,final_hash=?,final_size=?,revision=? WHERE id=? AND ${done.sql}`,
              ).bind(completedAt, file.id, hash, bytes.length, writeId, id, writeId),
              env.DB.prepare(
                `UPDATE sign_links SET expires_at=max(expires_at,?) WHERE request_id=? AND ${done.sql}`,
              ).bind(now + copyDays * day, id, writeId),
              addEvent(
                env,
                { requestId: id, kind: 'completed', at: now, detail: 'Signed copy SHA-256 ' + hash },
                done,
              ),
              ...[...signers.map((s) => s.id), null].map((signerId) =>
                queueMail(env, { requestId: id, signerId, kind: 'completed' }, done),
              ),
            ]
          },
        },
      )
      if (next) return
      const still = await env.DB.prepare("SELECT 1 FROM sign_requests WHERE id=? AND status='finishing'")
        .bind(id)
        .first()
      if (!still) return
    }
    throw new HttpError(409, 'The workspace is busy.')
  } finally {
    await discardStaged(env, file.id)
  }
}

export async function signatureJobs(env: Env) {
  const due = await env.DB.prepare(
    "SELECT * FROM sign_requests WHERE status='sent' AND expires_at<=? LIMIT 20",
  )
    .bind(Date.now())
    .all<RequestRow>()
  for (const row of due.results) await closeRequest(env, row, 'expired')
  const waiting = await env.DB.prepare(
    "SELECT id FROM sign_requests WHERE status='finishing' ORDER BY sent_at LIMIT 2",
  ).all<{
    id: string
  }>()
  for (const { id } of waiting.results)
    await finishRequest(env, id).catch(() => console.error('A signed document could not be finished.'))
  await dispatchSignMail(env)
}
