import { formatMail } from '../src/mail-format'
import { sendAs, routing } from './mail-routes'
import { driveEntry, fileObject } from './file-catalog'
import { attachmentLimit, attachmentName, maxMailBytes, maxMailFiles } from '../src/mail-attachments'
import { checkRecipients, mailAddress, maxMailRecipients, type MailMessage } from '../src/mail-compose'
import {
  digest,
  HttpError,
  json,
  readBoundedStream,
  readJsonObject,
  requireSameOrigin,
  requiredText,
} from './http'
import { canAccess, requireWorkspace, type AuthContext, type Env } from './platform'
import { getProviderStatus, ProviderError, sendMessage, supportsEmailCopies } from './providers'
import { threadingHeaders } from './mail-thread'

const sendsPerHour = 20
const hourMs = 60 * 60_000
const sendingTimeoutMs = 2 * 60_000
const uuid = /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
const domainPattern = /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i

interface Delivery {
  messageId: string
  payloadHash: string
  status: 'sending' | 'accepted' | 'failed' | 'uncertain'
  createdAt: number
  confirmedAt: number | null
  errorStatus: number | null
  error: string | null
}

const deliveryColumns = `
  message_id AS messageId, payload_hash AS payloadHash, status, created_at AS createdAt,
  confirmed_at AS confirmedAt, error_status AS errorStatus, error
`

const senderAuthorized = `
  EXISTS (
    SELECT 1 FROM member_sessions AS session
    JOIN workspace_state ON workspace_state.id = 1
    JOIN json_each(workspace_state.document, '$.members') AS member
      ON json_extract(member.value, '$.id') = session.member_id
    WHERE session.token_hash = ? AND session.member_id = ? AND session.member_email = ?
      AND session.revoked_at IS NULL AND session.expires_at > ?
      AND json_extract(member.value, '$.active') = 1
      AND lower(trim(json_extract(member.value, '$.email'))) = session.member_email
      AND (
        json_extract(member.value, '$.role') = 'admin'
        OR EXISTS (SELECT 1 FROM json_each(member.value, '$.access') WHERE value = 'Inbox')
      )
  )
`

function addressList(value: unknown, label: string): string[] {
  if (value === undefined || value === null) return []
  if (
    !Array.isArray(value) ||
    value.length > maxMailRecipients ||
    value.some((item) => typeof item !== 'string' || item.length > 254)
  )
    throw new HttpError(400, `List up to ${maxMailRecipients} ${label} addresses.`)
  return value as string[]
}

function attachmentIds(value: unknown): string[] {
  if (value === undefined) return []
  if (
    !Array.isArray(value) ||
    value.length > maxMailFiles ||
    value.some((id) => typeof id !== 'string' || !uuid.test(id)) ||
    new Set(value).size !== value.length
  )
    throw new HttpError(400, 'Choose distinct files from Files. ' + attachmentLimit)
  return value
}

function base64(bytes: Uint8Array) {
  // Each chunk except the last ends on a 3-byte boundary. Works on both Workers and Node.
  const size = 3 * 8192
  const parts: string[] = []
  for (let i = 0; i < bytes.length; i += size)
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + size))))
  return parts.join('')
}

async function readAttachments(env: Env, sender: AuthContext, ids: string[]) {
  const auth = sender.bot?.files ?? sender
  if (!canAccess(auth.member, 'Files')) throw new HttpError(403, 'Files access is required to attach files.')
  const unavailable = () =>
    new HttpError(404, 'An attachment is unavailable. Remove it or choose another file.')
  const files = await Promise.all(
    ids.map(async (id) => {
      const file = await driveEntry(env, auth, id)
      if (!file || (!file.shared && file.ownerId !== auth.member.id)) throw unavailable()
      return file
    }),
  )
  if (files.reduce((sum, file) => sum + file.size, 0) > maxMailBytes)
    throw new HttpError(413, attachmentLimit)
  const attachments = []
  for (const file of files) {
    const stored = await env.DB.prepare(
      'SELECT coalesce(blob_id,id) AS key FROM workspace_files WHERE id=? AND owner_id=? AND size=?',
    )
      .bind(file.id, file.ownerId, file.size)
      .first<{ key: string }>()
    if (!stored) throw unavailable()
    const blob = await fileObject(env, stored.key)
    if (!blob || blob.size !== file.size) throw unavailable()
    const bytes = await readBoundedStream(blob.body, file.size)
    if (bytes.byteLength !== file.size) throw unavailable()
    attachments.push({
      filename: attachmentName(file.name),
      type: /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(file.type) ? file.type : 'application/octet-stream',
      content: base64(new Uint8Array(bytes)),
      disposition: 'attachment' as const,
    })
  }
  return attachments
}

function authorizationArgs(
  auth: AuthContext,
  from: string,
  now = Date.now(),
): [string, string, string, string] {
  return [auth.sessionHash, auth.member.id, from, new Date(now).toISOString()]
}

// A bot is authorized by its key. Everyone else by their browser session.
function authority(auth: AuthContext, from: string, now = Date.now()) {
  return auth.bot?.guard ?? { sql: senderAuthorized, params: authorizationArgs(auth, from, now) }
}

async function findDelivery(env: Env, memberId: string, requestId: string) {
  return env.DB.prepare(
    `
    SELECT ${deliveryColumns} FROM inbox_mail_deliveries WHERE member_id = ? AND request_id = ?
  `,
  )
    .bind(memberId, requestId)
    .first<Delivery>()
}

async function requireCurrentSender(env: Env, auth: AuthContext, from: string) {
  const allowed = authority(auth, from)
  const sender = await env.DB.prepare(`SELECT 1 WHERE ${allowed.sql}`)
    .bind(...allowed.params)
    .first()
  if (!sender) throw new HttpError(401, 'Your inbox session changed. Sign in again.')
}

function checkDelivery(delivery: Delivery, payloadHash: string) {
  if (delivery.payloadHash !== payloadHash) {
    throw new HttpError(409, 'This send request ID has already been used for a different message.')
  }
  if (delivery.status === 'accepted') return
  if (delivery.status === 'failed') {
    throw new HttpError(
      delivery.errorStatus ?? 502,
      delivery.error ?? 'Cloudflare did not accept the message.',
    )
  }
  if (delivery.status === 'sending' && Date.now() - delivery.createdAt < sendingTimeoutMs) {
    throw new HttpError(409, 'This email is already being sent. Wait briefly before checking again.')
  }
  throw new HttpError(
    409,
    'Email delivery could not be confirmed. Check Cloudflare Email Activity or Gmail Sent before sending again.',
  )
}

async function saveSentMessage(env: Env, message: MailMessage, ownerEmail: string, bot = false) {
  try {
    const { workspace } = await requireWorkspace(env)
    if (
      !bot &&
      workspace.members
        .find((m) => m.id === message.memberId)
        ?.email.trim()
        .toLowerCase() !== ownerEmail
    )
      throw Error('Sender changed.')
    await env.DB.prepare(
      'INSERT INTO mailbox(id,member_id,sent,is_read,message) VALUES(?,?,1,1,?) ON CONFLICT(id) DO NOTHING',
    )
      .bind(message.id, message.memberId, JSON.stringify(message))
      .run()
  } catch (error) {
    if (error instanceof HttpError && error.status === 403) throw error
    throw new HttpError(503, 'The provider accepted this email. Retry this request to save its Sent copy.')
  }
}

export async function sendMail(request: Request, env: Env, auth: AuthContext): Promise<Response> {
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST to send email.')
  requireSameOrigin(request)
  if (!canAccess(auth.member, 'Inbox')) throw new HttpError(403, 'Inbox access is required to send email.')

  const input = await readJsonObject(request, 65_536)
  if (input.provider !== undefined && input.provider !== 'gmail' && input.provider !== 'cloudflare')
    throw new HttpError(400, 'Choose an email provider.')
  const gmail = input.provider === 'gmail'
  if (gmail && auth.member.role !== 'admin')
    throw new HttpError(403, 'Only admins can send from the connected Gmail account.')
  const provider = gmail ? 'gmail' : 'cloudflare'
  const domain = env.INBOX_SEND_DOMAIN?.trim().toLowerCase()
  if (!gmail && (!domain || !domainPattern.test(domain)))
    throw new HttpError(503, 'An inbox sending domain is required.')
  const owner = mailAddress(auth.member.email)?.toLowerCase()
  if (!owner || (!gmail && owner.split('@')[1] !== domain)) {
    throw new HttpError(403, 'Your inbox email address must belong to the configured sending domain.')
  }

  const from = typeof input.from === 'string' ? input.from.trim().toLowerCase() : owner
  if (from !== owner) {
    const config = await routing(env)
    if (
      gmail ||
      config.domain !== domain ||
      !sendAs(config, auth.member, auth.state.workspace.members).includes(from)
    )
      throw new HttpError(403, 'You cannot send from this address.')
  }
  const requestId = requiredText(input.requestId, 'send request ID', 36).toLowerCase()
  if (!uuid.test(requestId)) throw new HttpError(400, 'A UUID is required for the send request ID.')
  const recipients = checkRecipients(
    requiredText(input.to, 'recipient email address', 254),
    addressList(input.cc, 'Cc'),
    addressList(input.bcc, 'Bcc'),
  )
  if (!recipients.ok) throw new HttpError(400, recipients.error)
  const { to, cc, bcc } = recipients
  if ((cc.length || bcc.length) && !supportsEmailCopies(provider))
    throw new HttpError(
      501,
      'Cc and Bcc are not available with this email provider. Send separate emails instead.',
    )
  let replyToId: string | undefined
  if (input.replyToId !== undefined && input.replyToId !== null) {
    replyToId = requiredText(input.replyToId, 'original message', 100)
    if (!/^[\w:.-]{1,100}$/.test(replyToId)) throw new HttpError(400, 'Choose a message to reply to.')
  }
  const rawSubject = input.subject
  if (typeof rawSubject !== 'string' || /[\x00-\x1f\x7f]/.test(rawSubject)) {
    throw new HttpError(400, 'Use a single line for the subject.')
  }
  const subject = requiredText(rawSubject, 'subject', 250)
  const body = input.body
  if (
    typeof body !== 'string' ||
    !body.trim() ||
    body.length > 10_000 ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(body)
  ) {
    throw new HttpError(400, 'Enter an email message of up to 10,000 characters.')
  }

  const formatted = input.formatted === true
  if (gmail && formatted) throw new HttpError(400, 'Choose Cloudflare for formatted email.')
  const memberId = auth.member.id
  const fileIds = attachmentIds(input.fileIds)
  if (gmail && (fileIds.length || replyToId))
    throw new HttpError(400, 'Use Gmail for a new plain-text email without attachments.')
  // The claim pins attached IDs to the version read at this revision.
  // Preserve hashes of older, attachment-free retries.
  // Copies and the reply link join the hash only when used, so older retries keep their hash.
  const extra = cc.length || bcc.length || replyToId ? [{ cc, bcc, replyToId: replyToId ?? null }] : []
  const payloadHash = await digest(
    JSON.stringify([
      from,
      to,
      subject,
      body,
      ...fileIds,
      ...extra,
      ...(formatted ? [{ formatted }] : []),
      ...(gmail ? [{ provider }] : []),
    ]),
  )
  const mailbox =
    replyToId && auth.bot?.mailboxes
      ? ((
          await env.DB.prepare(
            'SELECT member_id FROM mailbox WHERE id=? AND member_id IN (SELECT value FROM json_each(?))',
          )
            .bind(replyToId, JSON.stringify(auth.bot.mailboxes))
            .first<{ member_id: string }>()
        )?.member_id ?? memberId)
      : memberId
  const providerEnv = { ...env, EMAIL_FROM: from }
  let delivery = await findDelivery(env, memberId, requestId)
  let claimed = false
  let attachments: Awaited<ReturnType<typeof readAttachments>> | undefined
  let headers: Record<string, string> | undefined
  if (!delivery) {
    if (gmail && !getProviderStatus(env).gmail) throw new HttpError(503, 'Connect Gmail first.')
    if (!gmail && !getProviderStatus(providerEnv).cloudflare) {
      throw new HttpError(503, 'Configure Cloudflare Email Sending to send from the inbox.')
    }
    if (fileIds.length) attachments = await readAttachments(env, auth, fileIds)
    if (replyToId) {
      const thread = await threadingHeaders(env, mailbox, replyToId)
      if (!thread) throw new HttpError(404, 'The message you are replying to is unavailable.')
      if (thread.headers && supportsEmailCopies('cloudflare')) headers = thread.headers
    }
    const now = Date.now()
    const allowed = authority(auth, owner, now)
    delivery = await env.DB.prepare(
      `
      INSERT INTO inbox_mail_deliveries (member_id, request_id, message_id, payload_hash, status, created_at, file_ids)
      SELECT ?, ?, ?, ?, 'sending', ?, ?
      WHERE ${allowed.sql}
        AND (? IS NULL OR (SELECT revision FROM workspace_state WHERE id=1) = ?)
        AND (SELECT count(*) FROM inbox_mail_deliveries WHERE member_id = ? AND created_at > ?) < ?
      ON CONFLICT (member_id, request_id) DO NOTHING RETURNING ${deliveryColumns}
    `,
    )
      .bind(
        memberId,
        requestId,
        crypto.randomUUID(),
        payloadHash,
        now,
        fileIds.length ? JSON.stringify(fileIds) : null,
        ...allowed.params,
        attachments || gmail || from !== owner || auth.bot ? auth.state.revision : null,
        auth.state.revision,
        memberId,
        now - hourMs,
        sendsPerHour,
      )
      .first<Delivery>()
    claimed = delivery !== null
  }

  let confirmedAt: number | null
  if (claimed && delivery) {
    let accepted: Awaited<ReturnType<typeof sendMessage>>
    try {
      const outbound: Parameters<typeof sendMessage>[2] = {
        id: delivery.messageId,
        to,
        subject,
        body,
        attachments,
        ...(formatted ? { html: formatMail(body) } : {}),
      }
      if (cc.length) outbound.cc = cc
      if (bcc.length) outbound.bcc = bcc
      if (headers) outbound.headers = headers
      accepted = await sendMessage(providerEnv, provider, outbound)
    } catch (error) {
      const knownFailure = error instanceof ProviderError && error.kind !== 'uncertain'
      const status = knownFailure ? 'failed' : 'uncertain'
      const code = knownFailure ? (error.kind === 'retry' ? 503 : 502) : 409
      const message = knownFailure
        ? error.message
        : 'Email delivery could not be confirmed. Check Cloudflare Email Activity or Gmail Sent before sending again.'
      await env.DB.prepare(
        `
        UPDATE inbox_mail_deliveries SET status = ?, error_status = ?, error = ?
        WHERE member_id = ? AND request_id = ? AND status = 'sending'
      `,
      )
        .bind(status, code, message, memberId, requestId)
        .run()
      throw new HttpError(code, message)
    }
    confirmedAt = Date.now()
    await env.DB.prepare(
      `
      UPDATE inbox_mail_deliveries SET status = 'accepted', confirmed_at = ?, provider_id = ?
      WHERE member_id = ? AND request_id = ? AND status = 'sending'
    `,
    )
      .bind(confirmedAt, accepted.providerId, memberId, requestId)
      .run()
  } else {
    await requireCurrentSender(env, auth, owner)
    delivery ??= await findDelivery(env, memberId, requestId)
    if (!delivery) {
      if ((fileIds.length || auth.bot) && (await requireWorkspace(env)).revision !== auth.state.revision)
        throw new HttpError(409, 'The workspace changed. Check your attachments and retry.')
      throw new HttpError(429, 'You can send up to 20 emails per hour. Try again later.')
    }
    checkDelivery(delivery, payloadHash)
    confirmedAt = delivery.confirmedAt
  }

  const root = replyToId
    ? await env.DB.prepare(
        "SELECT json_extract(message,'$.threadRoot') AS root FROM mailbox WHERE id=? AND member_id=?",
      )
        .bind(replyToId, mailbox)
        .first<{ root: string | null }>()
    : null
  await saveSentMessage(
    env,
    {
      id: delivery.messageId,
      memberId,
      from: gmail ? 'Connected Gmail' : from,
      ...(gmail ? { provider: 'gmail' } : {}),
      to,
      ...(cc.length ? { cc } : {}),
      ...(bcc.length ? { bcc } : {}),
      ...(replyToId ? { replyToId } : {}),
      ...(root?.root ? { threadRoot: root.root } : {}),
      subject,
      body,
      ...(formatted ? { formatted } : {}),
      read: true,
      fileIds,
      direction: 'sent',
      createdAt: new Date(confirmedAt ?? delivery.createdAt).toISOString(),
    },
    owner,
    !!auth.bot,
  )
  return json({ ok: true })
}
