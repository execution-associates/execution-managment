import * as Contracts from '../src/contracts'
import { Effect, Result, Schema } from 'effect'
import * as Fx from './effects'
import { canAccess } from './access'
import { HttpError, json, reply, readJsonObject, requiredText } from './http'
import type { AuthContext, Env } from './platform'
import { baseSubject, cleanSignature, maxSignatureLength, threadKey } from '../src/mail-compose'

const mailboxChannel = "coalesce(json_extract(message, '$.channel'), 'email')"
const receivedAt =
  "coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', json_extract(message, '$.createdAt')), '1970-01-01T00:00:00.000Z')"
const acceptedAt = "strftime('%Y-%m-%dT%H:%M:%fZ', updated_at / 1000.0, 'unixepoch')"
const pageSize = 30
const threadScan = 200
const threadLimit = 50

// The column is authoritative. Older messages and generated workflow entries do
// not store a read flag in the JSON payload.
const storedMail = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ ...Contracts.MailMessage.fields, read: Schema.optional(Schema.Boolean) }),
  ),
)
export function mailboxMessage(row: { message: string; is_read: number }): Contracts.MailMessage {
  return { ...storedMail(row.message), read: !!row.is_read }
}

function missingTable(error: unknown) {
  return error instanceof Error && /no such table/i.test(error.message)
}

// Signatures live in their own table (migration 0025). Before it is applied, reads return
// an empty signature and saving explains what is missing.
function signatureRoute(request: Request, env: Env, memberId: string, input?: Record<string, unknown>) {
  return Effect.gen(function* () {
    if (request.method === 'GET') {
      const signatureReadResult = yield* Effect.result(
        Effect.gen(function* () {
          const row = yield* Fx.query(() =>
            env.DB.prepare('SELECT signature FROM mail_signatures WHERE member_id=?')
              .bind(memberId)
              .first<{ signature: string }>(),
          )
          return reply(Contracts.MailSignature, { signature: row?.signature ?? '', available: true })
        }),
      )
      if (Result.isSuccess(signatureReadResult)) return signatureReadResult.success
      const error = signatureReadResult.failure

      if (missingTable(error instanceof Fx.DatabaseError ? error.cause : error))
        return reply(Contracts.MailSignature, { signature: '', available: false })
      return yield* Effect.fail(Fx.failure(error))
    }
    const signature = cleanSignature(input?.signature)
    if (signature === null)
      return yield* new HttpError(
        400,
        `Use plain text of up to ${maxSignatureLength.toLocaleString('en-US')} characters.`,
      )
    const signatureWriteResult = yield* Effect.result(
      Effect.gen(function* () {
        if (signature)
          yield* Fx.query(() =>
            env.DB.prepare(
              `INSERT INTO mail_signatures(member_id,signature,updated_at) VALUES(?,?,?)
         ON CONFLICT(member_id) DO UPDATE SET signature=excluded.signature, updated_at=excluded.updated_at`,
            )
              .bind(memberId, signature, Date.now())
              .run(),
          )
        else
          yield* Fx.query(() =>
            env.DB.prepare('DELETE FROM mail_signatures WHERE member_id=?').bind(memberId).run(),
          )
      }),
    )
    if (Result.isFailure(signatureWriteResult)) {
      const error = signatureWriteResult.failure

      if (missingTable(error instanceof Fx.DatabaseError ? error.cause : error))
        return yield* new HttpError(
          503,
          'Signatures need the latest database migration. Ask an administrator to apply it.',
        )
      return yield* Effect.fail(Fx.failure(error))
    }
    return reply(Contracts.MailSignatureSaved, { ok: true, signature })
  })
}

// A conversation: this member's own messages with the same base subject and other party.
function threadRoute(env: Env, memberId: string, id: string) {
  return Effect.gen(function* () {
    const anchor = yield* Fx.query(() =>
      env.DB.prepare('SELECT is_read, message FROM mailbox WHERE id=? AND member_id=?')
        .bind(id, memberId)
        .first<{ is_read: number; message: string }>(),
    )
    if (!anchor) return yield* new HttpError(404, 'Message unavailable.')
    const first = yield* Fx.validate(mailboxMessage, anchor)
    const key = threadKey(first)
    // Narrow with the longest word of the base subject, then compare exact keys.
    const word = baseSubject(first.subject)
      .split(' ')
      .reduce((longest, part) => (part.length > longest.length ? part : longest), '')
    const sms = first.channel === 'sms'
    const filter = sms
      ? `${mailboxChannel}='sms'`
      : `${mailboxChannel}='email' AND instr(lower(json_extract(message,'$.subject')), ?) > 0`
    const { results } = yield* Fx.query(() =>
      env.DB.prepare(
        `SELECT is_read, message FROM mailbox WHERE member_id=? AND ${filter} ORDER BY position DESC LIMIT ${threadScan}`,
      )
        .bind(...(sms ? [memberId] : [memberId, word]))
        .all<{ is_read: number; message: string }>(),
    )
    const messages = (yield* Fx.guard(() => results.map(mailboxMessage)))
      .filter((message) => threadKey(message) === key)
      .slice(0, threadLimit)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    return reply(Contracts.MailThread, { messages, truncated: results.length === threadScan })
  })
}

// The channel-aware feed orders both sources by UTC time, then by a stable, source-specific key.
// Callers without a channel keep their original numeric mailbox positions.
function readCursor(value: string | null, unified: boolean) {
  if (value === null) return null
  if (unified) {
    const stamp = value.slice(0, 24)
    const date = new Date(stamp)
    if (
      Number.isFinite(date.getTime()) &&
      date.toISOString() === stamp &&
      /^(m\d{20}|w[\w.-]{1,100})$/.test(value.slice(24))
    )
      return value
  } else {
    const position = Number(value)
    if (Number.isSafeInteger(position) && position > 0) return position
  }
  throw new HttpError(400, 'Invalid mailbox cursor.')
}

function searchFilter(fields: string[], search: string, params: (string | number)[]) {
  const matches = fields.map((field) => `instr(lower(${field}), lower(?)) > 0`)
  params.push(...fields.map(() => search))
  return `(${matches.join(' OR ')})`
}

export function mailboxRoute(request: Request, env: Env, auth: AuthContext) {
  return Effect.gen(function* () {
    const { member } = auth
    if (!canAccess(member, 'Inbox')) return yield* new HttpError(403, 'Inbox access is required.')
    const url = new URL(request.url)
    if (request.method === 'POST' && url.pathname === '/api/mail') {
      const input = yield* Fx.wait(readJsonObject(request))
      if ('signature' in input) return yield* signatureRoute(request, env, member.id, input)
      const id = yield* Fx.validate(requiredText, input.id, 'message', 100)
      if (typeof input.read !== 'boolean') return yield* new HttpError(400, 'Choose a read status.')
      const result = yield* Fx.query(() =>
        env.DB.prepare('UPDATE mailbox SET is_read=? WHERE id=? AND member_id=? AND sent=0')
          .bind(input.read ? 1 : 0, id, member.id)
          .run(),
      )
      if (!result.meta.changes) return yield* new HttpError(404, 'Message unavailable.')
      return reply(Contracts.Ok, { ok: true })
    }
    if (request.method !== 'GET') return yield* new HttpError(405, 'Use GET.')
    if (url.pathname === '/api/mail' && url.searchParams.has('signature'))
      return yield* signatureRoute(request, env, member.id)
    const thread = url.searchParams.get('thread')
    if (url.pathname === '/api/mail' && thread !== null) {
      if (!/^[\w:.-]{1,100}$/.test(thread)) return yield* new HttpError(400, 'Invalid message.')
      return yield* threadRoute(env, member.id, thread)
    }
    const unified = url.searchParams.has('channel')
    const channel = url.searchParams.get('channel') ?? 'all'
    const folder = url.searchParams.get('folder') ?? 'all'
    const before = yield* Fx.validate(readCursor, url.searchParams.get('before'), unified)
    const search = url.searchParams.get('search')?.trim() ?? ''
    if (
      !['all', 'email', 'sms'].includes(channel) ||
      search.length > 200 ||
      !['all', 'messages', 'read', 'unread', 'sent'].includes(folder)
    )
      return yield* new HttpError(400, 'Invalid mailbox filter.')
    const filters = ['member_id=?']
    const params: (number | string)[] = [member.id]
    if (channel !== 'all') {
      filters.push(mailboxChannel + '=?')
      params.push(channel)
    }
    const count = yield* Fx.query(() =>
      env.DB.prepare(
        'SELECT count(*) AS total FROM mailbox WHERE sent=0 AND is_read=0 AND ' + filters.join(' AND '),
      )
        .bind(...params)
        .first<{ total: number }>(),
    )
    const unread = count?.total ?? 0
    if (url.pathname === '/api/mail/count') return reply(Contracts.MailCount, { unread })
    if (folder !== 'messages') {
      filters.push('sent=?')
      params.push(folder === 'sent' ? 1 : 0)
    }
    if (folder === 'read' || folder === 'unread') {
      filters.push('is_read=?')
      params.push(folder === 'read' ? 1 : 0)
    }
    if (search) {
      // Cc and Bcc are searchable only within the member's own mailbox, which is the only scope here.
      const fields = ['from', 'to', 'subject', 'body'].map((field) => `json_extract(message, '$.${field}')`)
      fields.push(
        `coalesce(json_extract(message, '$.cc'), '')`,
        `coalesce(json_extract(message, '$.bcc'), '')`,
      )
      filters.push(searchFilter(fields, search, params))
    }
    const key = unified ? `${receivedAt} || printf('m%020d',position)` : 'position'
    let feed = `SELECT ${key} AS sort_key, is_read, message FROM mailbox WHERE ${filters.join(' AND ')}`

    // Outbox entries belong to the company. Never include them in a team member's private mailbox.
    if (unified && member.role === 'admin' && (folder === 'messages' || folder === 'sent')) {
      const workflowFilters = ["status='accepted'", "channel IN ('email', 'sms')"]
      params.push(member.id)
      if (channel !== 'all') {
        workflowFilters.push('channel=?')
        params.push(channel)
      }
      if (search)
        workflowFilters.push(searchFilter(['rule_name', 'recipient', 'subject', 'body'], search, params))
      feed += `
      UNION ALL
      SELECT ${acceptedAt} || 'w' || id, 1, json_object(
        'id', 'workflow:' || id, 'memberId', ?, 'channel', channel, 'provider', provider,
        'workflow', rule_name, 'from', rule_name, 'to', recipient, 'direction', 'sent',
        'subject', subject, 'body', body, 'createdAt', ${acceptedAt}, 'fileIds', json_array()
      ) FROM automation_outbox WHERE ${workflowFilters.join(' AND ')}`
    }
    if (before !== null) params.push(before)
    const { results } = yield* Fx.query(() =>
      env.DB.prepare(
        `SELECT * FROM (${feed}) ${before === null ? '' : 'WHERE sort_key < ?'}
     ORDER BY sort_key DESC LIMIT ${pageSize + 1}`,
      )
        .bind(...params)
        .all<{ sort_key: number | string; is_read: number; message: string }>(),
    )
    const messages = yield* Fx.guard(() => results.slice(0, pageSize).map(mailboxMessage))
    const next = results.length > pageSize ? results[pageSize - 1].sort_key : null
    if (typeof next === 'number') return json({ messages, unread, next })
    return reply(Contracts.MailPage, {
      messages,
      unread,
      next,
    })
  })
}
