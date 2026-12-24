import { mailAddress } from '../src/mail-compose'
import { maxMailBytes, attachmentName } from '../src/mail-attachments'
import type { Member } from '../src/model'
import { canAccess } from './access'
import { digest, newToken } from './http'
import { readSignBlob, type RequestRow, type SignerRow } from './sign-store'
import { requireWorkspace, type Env } from './platform'
import { getProviderStatus, ProviderError, sendMessage } from './providers'

const day = 86400_000
const maxAttempts = 6
export const copyDays = 30

// Links only ever point at the configured CRM address. Plain HTTP is for local checks.
export function signOrigin(env: Env) {
  const url = URL.parse(env.PUBLIC_URL || '')
  if (!url || url.href !== url.origin + '/') return null
  const local = env.ENVIRONMENT === 'development' && ['127.0.0.1', 'localhost'].includes(url.hostname)
  return url.protocol === 'https:' || local ? url.origin : null
}
// Contracts come from the person who sent them when their address belongs to the sending domain.
export function signSender(env: Env, member?: Member) {
  const domain = env.INBOX_SEND_DOMAIN?.trim().toLowerCase()
  const own = member && mailAddress(member.email)?.toLowerCase()
  const from =
    own && domain && own.endsWith('@' + domain) && canAccess(member, 'Inbox')
      ? own
      : mailAddress(env.EMAIL_FROM || env.RECOVERY_FROM || '')
  return from && getProviderStatus({ ...env, EMAIL_FROM: from }).cloudflare ? from : null
}
export function mailBlocker(env: Env, member: Member) {
  if (!signOrigin(env)) return 'Ask your administrator to set the HTTPS address of this CRM (PUBLIC_URL).'
  if (!signSender(env, member))
    return 'Ask your administrator to connect Cloudflare Email. Signing links are only sent by email.'
  return ''
}

export function queueMail(
  env: Env,
  mail: { requestId: string; signerId: string | null; kind: string },
  when: { sql: string; params: (string | number)[] },
) {
  const now = Date.now()
  return env.DB.prepare(
    `INSERT INTO sign_mail(id,request_id,signer_id,kind,due,created_at) SELECT ?,?,?,?,?,? WHERE ${when.sql}`,
  ).bind(crypto.randomUUID(), mail.requestId, mail.signerId, mail.kind, now, now, ...when.params)
}

const html = (paragraphs: string[], link?: { url: string; label: string }) => {
  const safe = (s: string) =>
    s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
  const [first, ...rest] = paragraphs.map(
    (p) => `<p style="margin:0 0 16px">${safe(p).replaceAll('\n', '<br>')}</p>`,
  )
  const button = link
    ? `<p style="margin:0 0 20px"><a href="${safe(link.url)}" style="display:inline-block;background:#34291f;color:#fffaf3;padding:12px 22px;border-radius:24px;text-decoration:none;font-weight:600">${safe(link.label)}</a></p>`
    : ''
  return `<div style="font:16px/1.5 system-ui,-apple-system,sans-serif;color:#30281f;max-width:560px">${first}${button}${rest.join('')}</div>`
}
function base64(bytes: Uint8Array) {
  const size = 3 * 8192
  const parts: string[] = []
  for (let i = 0; i < bytes.length; i += size)
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + size))))
  return parts.join('')
}

interface MailRow {
  id: string
  request_id: string
  signer_id: string | null
  kind: 'invite' | 'reminder' | 'completed' | 'declined'
  attempts: number
}

async function deliver(env: Env, mail: MailRow, now: number, copies: Map<string, string>) {
  const claim = await env.DB.prepare(
    "UPDATE sign_mail SET status='sending',due=?,attempts=attempts+1 WHERE id=? AND status='queued'",
  )
    .bind(now, mail.id)
    .run()
  if (!claim.meta.changes) return
  const finish = (status: string, due = now) =>
    env.DB.prepare("UPDATE sign_mail SET status=?,due=? WHERE id=? AND status='sending'").bind(
      status,
      due,
      mail.id,
    )
  const request = await env.DB.prepare('SELECT * FROM sign_requests WHERE id=?')
    .bind(mail.request_id)
    .first<RequestRow>()
  const signer = mail.signer_id
    ? await env.DB.prepare('SELECT * FROM sign_signers WHERE id=?').bind(mail.signer_id).first<SignerRow>()
    : null
  const asking = mail.kind === 'invite' || mail.kind === 'reminder'
  if (!request || (asking && (request.status !== 'sent' || !signer || signer.signed_at))) {
    await finish('skipped').run()
    return
  }
  const { workspace } = await requireWorkspace(env)
  const member = workspace.members.find((m) => m.id === request.owner_id)
  const origin = signOrigin(env)
  const from = signSender(env, member?.active ? member : undefined)
  const to = mailAddress(signer?.email ?? member?.email ?? '')
  if (!origin || !from || !to) {
    await finish('failed').run()
    return
  }
  const company = workspace.company || new URL(origin).hostname
  const sender = member?.name || company
  let link: { url: string; label: string } | undefined
  if (signer) {
    const token = newToken()
    const expires = asking ? request.expires_at! : (request.closed_at ?? now) + copyDays * day
    await env.DB.prepare('INSERT INTO sign_links(token_hash,request_id,signer_id,expires_at) VALUES(?,?,?,?)')
      .bind(await digest(token), request.id, signer.id, expires)
      .run()
    // The fragment never reaches server logs, and opening the link changes nothing by itself.
    link = {
      url: origin + '/sign.html#' + token,
      label: asking ? 'Review and sign' : 'View the signed copy',
    }
  }
  const title = request.title.replace(/[\u0000-\u001f\u007f]/g, ' ')
  const greeting = `Hello ${signer?.name ?? sender},`
  let subject: string
  let lines: string[]
  let attachments: Parameters<typeof sendMessage>[2]['attachments']
  if (asking) {
    subject = (mail.kind === 'reminder' ? 'Reminder: please sign ' : 'Please sign: ') + title
    const until = new Date(request.expires_at!).toLocaleDateString('en-US', {
      dateStyle: 'long',
      timeZone: 'UTC',
    })
    lines = [
      `${greeting}\n\n${sender} at ${company} is asking you to sign “${title}”. No account is needed.`,
      ...(request.message ? [request.message] : []),
      `The link expires on ${until}. It is private to you and signs in your name, so do not forward this email.`,
      `Questions about the document? Write to ${member?.email || from}. If you were not expecting this, ignore it.`,
    ]
  } else if (mail.kind === 'completed') {
    subject = 'Completed: ' + title
    const attach = request.final_size! <= maxMailBytes
    if (attach && !copies.has(request.id))
      copies.set(
        request.id,
        base64(await readSignBlob(env, request.final_file_id!, request.final_hash!, true)),
      )
    if (attach)
      attachments = [
        {
          filename: attachmentName(title) + ' (signed).pdf',
          type: 'application/pdf',
          content: copies.get(request.id)!,
          disposition: 'attachment',
        },
      ]
    lines = [
      `${greeting}\n\nEveryone has signed “${title}”. ${attach ? 'The signed copy is attached.' : signer ? 'The signed copy is too large to attach. Use the link to save it.' : 'The signed copy is in Files.'}`,
      ...(signer
        ? [`The link works for ${copyDays} days. Save the copy for your records.`]
        : [`It is also saved in Files.`]),
      `The last pages record who signed and when. SHA-256 of the signed copy: ${request.final_hash}`,
    ]
  } else {
    subject = 'Declined: ' + title
    const who = await env.DB.prepare(
      'SELECT name FROM sign_signers WHERE request_id=? AND declined_at IS NOT NULL',
    )
      .bind(request.id)
      .first<{ name: string }>()
    lines = [
      `${greeting}\n\n${who?.name ?? 'A signer'} declined to sign “${title}”. Nobody else can sign it now.`,
      'Open Files → Signatures in the CRM to read their reason.',
    ]
  }
  try {
    await sendMessage({ ...env, EMAIL_FROM: from }, 'cloudflare', {
      id: mail.id,
      to,
      subject: subject.slice(0, 250),
      body: (link ? [lines[0], link.label + ': ' + link.url, ...lines.slice(1)] : lines).join('\n\n'),
      html: html(lines, link),
      attachments,
    })
  } catch (error) {
    const kind = error instanceof ProviderError ? error.kind : 'uncertain'
    // Never resend after an unknown outcome. The sender can choose to send a reminder.
    if (kind === 'retry' && mail.attempts + 1 < maxAttempts)
      await finish('queued', now + 60_000 * 2 ** mail.attempts).run()
    else await finish(kind === 'uncertain' ? 'uncertain' : 'failed').run()
    return
  }
  await env.DB.batch([
    finish('accepted'),
    ...(asking
      ? [
          env.DB.prepare('INSERT INTO sign_events(request_id,signer_id,kind,at) VALUES(?,?,?,?)').bind(
            request.id,
            signer!.id,
            mail.kind === 'invite' ? 'emailed' : 'reminded',
            Date.now(),
          ),
        ]
      : []),
  ])
}

export async function dispatchSignMail(env: Env, requestId?: string) {
  const now = Date.now()
  await env.DB.prepare("UPDATE sign_mail SET status='uncertain' WHERE status='sending' AND due<?")
    .bind(now - 600_000)
    .run()
  const { results } = await env.DB.prepare(
    `SELECT id,request_id,signer_id,kind,attempts FROM sign_mail WHERE status='queued' AND due<=?
     ${requestId ? 'AND request_id=?' : ''} ORDER BY due LIMIT 12`,
  )
    .bind(now, ...(requestId ? [requestId] : []))
    .all<MailRow>()
  const copies = new Map<string, string>()
  for (const mail of results) {
    try {
      await deliver(env, mail, now, copies)
    } catch {
      await env.DB.prepare("UPDATE sign_mail SET status=?,due=? WHERE id=? AND status='sending'")
        .bind(
          mail.attempts + 1 < maxAttempts ? 'queued' : 'failed',
          now + 60_000 * 2 ** mail.attempts,
          mail.id,
        )
        .run()
    }
  }
}
