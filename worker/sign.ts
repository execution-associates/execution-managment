import {
  consentStatement,
  consentVersion,
  formatSignDate,
  signStatement,
  validMark,
  type SignerView,
} from '../src/signing'
import { digest, HttpError, json, readJsonObject, requiredText } from './http'
import { assetFonts } from './pdf-fonts'
import { requireWorkspace, type Env } from './platform'
import { closeRequest, filledFields, finishRequest, pdfResponse, signedName } from './signatures'
import { dispatchSignMail, queueMail } from './sign-mail'
import { checkText } from './sign-pdf'
import {
  addEvent,
  atRevision,
  fieldsOf,
  readSignBlob,
  signersOf,
  type RequestRow,
  type SignerRow,
} from './sign-store'

// The public side. A private link is the only credential, so every answer is limited to its own signer.
const gone = () =>
  new HttpError(404, 'This signing link is not valid or has expired. Ask the sender for a new one.')
const changed = () => new HttpError(409, 'This document can no longer be signed. Reload the page to see why.')
const line = (value: unknown, name: string) => {
  const text = requiredText(value, name, 120)
  if (/[\u0000-\u001f\u007f]/.test(text)) throw new HttpError(400, `Enter a valid ${name}.`)
  return text
}
const turn = `(SELECT ordered FROM sign_requests WHERE id=sign_signers.request_id)=0 OR NOT EXISTS(
  SELECT 1 FROM sign_signers earlier WHERE earlier.request_id=sign_signers.request_id AND earlier.position<sign_signers.position AND earlier.signed_at IS NULL)`

async function open(env: Env, token: unknown) {
  if (typeof token !== 'string' || !/^[\w-]{43}$/.test(token)) throw gone()
  const link = await env.DB.prepare(
    'SELECT request_id,signer_id,expires_at FROM sign_links WHERE token_hash=?',
  )
    .bind(await digest(token))
    .first<{ request_id: string; signer_id: string; expires_at: number }>()
  const row =
    link &&
    (await env.DB.prepare('SELECT * FROM sign_requests WHERE id=?').bind(link.request_id).first<RequestRow>())
  if (!row || row.status === 'draft') throw gone()
  const now = Date.now()
  // An expired request still explains itself. Every other link stops at its own time limit.
  const ended = row.status === 'expired' || (row.status === 'sent' && row.expires_at! <= now)
  if (!ended && link.expires_at <= now) throw gone()
  const signers = await signersOf(env, row.id)
  const me = signers.find((s) => s.id === link.signer_id)
  if (!me) throw gone()
  let state: SignerView['state']
  if (ended) state = 'expired'
  else if (row.status === 'completed') state = 'completed'
  else if (row.status === 'declined' || row.status === 'cancelled') state = row.status
  else if (me.signed_at) state = 'signed'
  else if (row.ordered && signers.some((s) => s.position < me.position && !s.signed_at)) state = 'waiting'
  else state = 'sign'
  return { row, signers, me, state }
}

async function describe(env: Env, token: unknown): Promise<SignerView> {
  const { row, signers, me, state } = await open(env, token)
  const { workspace } = await requireWorkspace(env)
  const owner = workspace.members.find((m) => m.id === row.owner_id)
  const readable = state === 'sign' || state === 'signed'
  const fields = readable ? await fieldsOf(env, row.id) : []
  return {
    state,
    title: row.title,
    message: row.message,
    company: workspace.company || 'the sender',
    sender: { name: owner?.name ?? '', email: owner?.email ?? '' },
    me: { name: me.name, email: me.email, consented: Boolean(me.consented_at) },
    people: signers.map((s) => ({ name: s.name, signed: Boolean(s.signed_at) })),
    hash: row.hash,
    pages: readable ? JSON.parse(row.pages) : [],
    fields:
      state === 'sign'
        ? fields
            .filter((f) => f.signer_id === me.id)
            .map(({ signer_id, id, kind, page, x, y, w, h }) => ({
              id,
              signerId: signer_id,
              kind,
              page,
              x,
              y,
              w,
              h,
            }))
        : [],
    filled: filledFields(fields, signers),
    expiresAt: row.expires_at,
  }
}

async function sign(request: Request, env: Env, body: Record<string, unknown>) {
  const { row, me, state } = await open(env, body.token)
  if (state === 'signed' || state === 'completed') return
  if (state !== 'sign') throw changed()
  if (!me.consented_at) throw new HttpError(400, 'Agree to sign electronically first.')
  if (body.hash !== row.hash)
    throw new HttpError(
      409,
      'The document on this page is out of date. Reload and read it again before signing.',
    )
  const mark = validMark(body.mark)
  if (!mark) throw new HttpError(400, 'Type or draw your signature.')
  const fields = (await fieldsOf(env, row.id)).filter((f) => f.signer_id === me.id)
  const name = line(body.name, 'full name')
  const title = fields.some((f) => f.kind === 'title') ? line(body.title, 'title') : ''
  await checkText(assetFonts(env), name, title, mark.kind === 'typed' ? mark.text : '')
  await readSignBlob(env, row.blob_id, row.hash)
  const zone = typeof body.timeZone === 'string' ? body.timeZone.slice(0, 60) : 'UTC'
  const now = Date.now()
  const write = crypto.randomUUID()
  const mine = { sql: 'EXISTS(SELECT 1 FROM sign_signers WHERE id=? AND write_id=?)', params: [me.id, write] }
  const guard = atRevision(row.id, write)
  const result = await env.DB.batch([
    env.DB.prepare(
      `UPDATE sign_signers SET signed_at=?,signed_name=?,signed_title=?,signed_date=?,mark=?,write_id=?
       WHERE id=? AND signed_at IS NULL AND declined_at IS NULL AND consented_at IS NOT NULL AND (${turn})
       AND EXISTS(SELECT 1 FROM sign_requests WHERE id=? AND status='sent' AND expires_at>? AND hash=?)`,
    ).bind(
      now,
      name,
      title,
      formatSignDate(now, zone),
      JSON.stringify(mark),
      write,
      me.id,
      row.id,
      now,
      row.hash,
    ),
    addEvent(
      env,
      {
        requestId: row.id,
        signerId: me.id,
        kind: 'signed',
        request,
        at: now,
        detail: `${mark.kind === 'typed' ? 'Typed' : 'Drawn'} signature as ${name}. Document SHA-256 ${row.hash}. Statement: ${signStatement}`,
      },
      mine,
    ),
    env.DB.prepare(
      `UPDATE sign_requests SET revision=?,status=CASE WHEN EXISTS(SELECT 1 FROM sign_signers WHERE request_id=sign_requests.id AND signed_at IS NULL)
       THEN 'sent' ELSE 'finishing' END WHERE id=? AND status='sent' AND ${mine.sql}`,
    ).bind(write, row.id, ...mine.params),
    ...(row.ordered
      ? [
          env.DB.prepare(
            `INSERT INTO sign_mail(id,request_id,signer_id,kind,due,created_at)
             SELECT ?,request_id,id,'invite',?,? FROM sign_signers WHERE request_id=? AND signed_at IS NULL
             AND EXISTS(SELECT 1 FROM sign_requests WHERE id=? AND revision=? AND status='sent') ORDER BY position LIMIT 1`,
          ).bind(crypto.randomUUID(), now, now, row.id, ...guard.params),
        ]
      : []),
  ])
  if (result[0].meta.changes !== 1) throw changed()
  // The signature is saved. The scheduled job finishes or emails anything that fails from here on.
  try {
    await finishRequest(env, row.id)
    await dispatchSignMail(env, row.id)
  } catch {
    console.error('Signing follow-up will be retried.')
  }
}

async function decline(request: Request, env: Env, row: RequestRow, me: SignerRow, reason: string) {
  const now = Date.now()
  const write = crypto.randomUUID()
  const guard = atRevision(row.id, write)
  const result = await env.DB.batch([
    env.DB.prepare(
      `UPDATE sign_requests SET status='declined',closed_at=?,revision=? WHERE id=? AND status='sent' AND expires_at>?
       AND EXISTS(SELECT 1 FROM sign_signers WHERE id=? AND signed_at IS NULL)`,
    ).bind(now, write, row.id, now, me.id),
    env.DB.prepare('UPDATE sign_signers SET declined_at=? WHERE id=? AND ' + guard.sql).bind(
      now,
      me.id,
      ...guard.params,
    ),
    addEvent(
      env,
      { requestId: row.id, signerId: me.id, kind: 'declined', request, at: now, detail: reason },
      guard,
    ),
    queueMail(env, { requestId: row.id, signerId: null, kind: 'declined' }, guard),
  ])
  if (result[0].meta.changes !== 1) throw changed()
  await dispatchSignMail(env, row.id).catch(() => undefined)
}

export async function publicSign(request: Request, env: Env) {
  // Only POST does anything, so mail scanners that follow the link cannot open or sign a document.
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST.')
  const body = await readJsonObject(request, 256_000)
  const { action, token } = body
  if (action === 'view') {
    const { row, me, state } = await open(env, token)
    if (state === 'expired' && row.status === 'sent') await closeRequest(env, row, 'expired')
    if (state === 'sign' && !me.viewed_at) {
      const write = crypto.randomUUID()
      await env.DB.batch([
        env.DB.prepare(
          'UPDATE sign_signers SET viewed_at=?,write_id=? WHERE id=? AND viewed_at IS NULL',
        ).bind(Date.now(), write, me.id),
        addEvent(
          env,
          { requestId: row.id, signerId: me.id, kind: 'opened', request },
          { sql: 'EXISTS(SELECT 1 FROM sign_signers WHERE id=? AND write_id=?)', params: [me.id, write] },
        ),
      ])
    }
    return json(await describe(env, token))
  }
  if (action === 'document') {
    const { row, state } = await open(env, token)
    if (state !== 'sign' && state !== 'signed') throw changed()
    return pdfResponse(await readSignBlob(env, row.blob_id, row.hash))
  }
  if (action === 'copy') {
    const { row, state } = await open(env, token)
    if (state !== 'completed') throw new HttpError(409, 'The signed copy is ready once everyone has signed.')
    return pdfResponse(
      await readSignBlob(env, row.final_file_id!, row.final_hash!, true),
      signedName(row.title),
    )
  }
  if (action === 'consent') {
    const { row, me, state } = await open(env, token)
    if (state !== 'sign') throw changed()
    if (body.agree !== true) throw new HttpError(400, 'Tick the box to agree, or choose Decline.')
    const write = crypto.randomUUID()
    await env.DB.batch([
      env.DB.prepare(
        'UPDATE sign_signers SET consented_at=?,write_id=? WHERE id=? AND consented_at IS NULL',
      ).bind(Date.now(), write, me.id),
      addEvent(
        env,
        {
          requestId: row.id,
          signerId: me.id,
          kind: 'consented',
          request,
          detail: `${consentStatement} (disclosure ${consentVersion})`,
        },
        { sql: 'EXISTS(SELECT 1 FROM sign_signers WHERE id=? AND write_id=?)', params: [me.id, write] },
      ),
    ])
    return json(await describe(env, token))
  }
  if (action === 'decline') {
    const { row, me, state } = await open(env, token)
    if (state !== 'sign') throw changed()
    const reason =
      typeof body.reason === 'string'
        ? body.reason
            .replace(/[\u0000-\u001f\u007f]+/g, ' ')
            .trim()
            .slice(0, 500)
        : ''
    await decline(request, env, row, me, reason)
    return json(await describe(env, token))
  }
  if (action === 'sign') {
    await sign(request, env, body)
    return json(await describe(env, token))
  }
  throw new HttpError(400, 'Choose a valid action.')
}
