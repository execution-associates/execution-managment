import { Effect } from 'effect'
import * as Fx from './effects'
import { bridgeSupportSms } from './support-channels'
import { receiveSupport } from './support'
import type { Member, Message } from '../src/model'
import { normalizeRecipient, recordAutomationOptOut, recordWorkflowReply } from './automation'
import { HttpError, readBody } from './http'
import { canAccess, loadWorkspace, type Env } from './platform'

export const twilioPath = '/api/twilio/inbound'
const encoder = new TextEncoder()

function configuration(env: Env) {
  const token = env.TWILIO_AUTH_TOKEN
  const account = env.TWILIO_ACCOUNT_SID
  const to = normalizeRecipient('sms', env.TWILIO_FROM ?? '')
  const email = normalizeRecipient('email', env.TWILIO_INBOX_EMAIL ?? '')
  const base = URL.parse(env.PUBLIC_URL || env.AUTOMATION_PUBLIC_URL || '')
  if (
    !token ||
    token.length < 32 ||
    token === env.TWILIO_API_KEY_SECRET ||
    !account ||
    !/^AC[0-9a-f]{32}$/i.test(account) ||
    !to ||
    !email ||
    !base ||
    base.protocol !== 'https:' ||
    base.href !== base.origin + '/'
  )
    return null
  return { token, account, to, email, url: base.origin + twilioPath }
}

export function receivesSms(env: Env, member: Member) {
  return canAccess(member, 'Inbox') && configuration(env)?.email === member.email.trim().toLowerCase()
}

// Twilio signs the exact public URL followed by every decoded, case-sorted form field.
// Web Crypto keeps verification identical on Workers and Node.
export function verifyTwilioWebhook(request: Request, token: string) {
  return Effect.gen(function* () {
    const signature = request.headers.get('X-Twilio-Signature') ?? ''
    const invalid = () => new HttpError(403, 'Invalid Twilio signature.')
    if (!/^[A-Za-z0-9+/]{27}=$/.test(signature)) return yield* invalid()
    const params = new URLSearchParams(new TextDecoder().decode(yield* Fx.wait(readBody(request, 32_768))))
    params.sort()
    let payload = request.url
    let previous = ''
    for (const [name, value] of params) {
      if (!name || previous === name) return yield* invalid()
      previous = name
      payload += name + value
    }
    const key = yield* Fx.wait(
      crypto.subtle.importKey('raw', encoder.encode(token), { name: 'HMAC', hash: 'SHA-1' }, false, [
        'verify',
      ]),
    )
    const bytes = Uint8Array.from(atob(signature), (c) => c.charCodeAt(0))
    if (!(yield* Fx.wait(crypto.subtle.verify('HMAC', key, bytes, encoder.encode(payload)))))
      return yield* invalid()
    return params
  })
}

export function twilioInbound(request: Request, env: Env) {
  return Effect.gen(function* () {
    const config = configuration(env)
    if (!config || request.url !== config.url) return yield* new HttpError(404, 'Inbound SMS unavailable.')
    if (request.method !== 'POST') return yield* new HttpError(405, 'Use POST.')
    if (
      request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase() !==
      'application/x-www-form-urlencoded'
    )
      return yield* new HttpError(415, 'Expected a form submission.')
    const params = yield* verifyTwilioWebhook(request, config.token)
    if (params.get('AccountSid') !== config.account || params.get('To') !== config.to)
      return yield* new HttpError(403, 'Unexpected Twilio destination.')
    const sid = params.get('MessageSid') ?? ''
    const from = params.get('From') ?? ''
    const body = params.get('Body')
    if (
      !/^(SM|MM)[a-f0-9]{32}$/i.test(sid) ||
      normalizeRecipient('sms', from) !== from ||
      body === null ||
      (params.has('SmsStatus') && params.get('SmsStatus') !== 'received')
    )
      return yield* new HttpError(400, 'Invalid incoming text message.')

    // Record opt-outs even if the inbox owner temporarily loses access.
    if (
      params.get('OptOutType') === 'STOP' ||
      /^(STOP|STOPALL|UNSUBSCRIBE|CANCEL|END|QUIT|REVOKE|OPTOUT)$/i.test(body.trim())
    )
      yield* recordAutomationOptOut(env, 'sms', from)

    const message: Omit<Message, 'memberId'> = {
      id: 'twilio-' + sid,
      channel: 'sms',
      provider: 'twilio',
      subject: 'Text message',
      from,
      to: config.to,
      body: Number(params.get('NumMedia')) > 0 ? [body, '[Media omitted]'].filter(Boolean).join('\n') : body,
      createdAt: new Date().toISOString(),
      read: false,
      fileIds: [],
    }
    // A concurrent workspace write invalidates the routing decision. Recheck membership
    // locally rather than relying on Twilio to retry the webhook.
    for (let attempt = 0; attempt < 3; attempt++) {
      const state = yield* loadWorkspace().pipe(Effect.provideService(Fx.Bindings, env))
      const member = state?.workspace.members.find((m) => m.email.trim().toLowerCase() === config.email)
      if (!state || !member || !canAccess(member, 'Inbox'))
        return yield* new HttpError(503, 'Text inbox unavailable.')
      const insert = env.DB.prepare(
        `INSERT INTO mailbox (id,member_id,sent,is_read,message)
     SELECT ?,?,0,0,? FROM workspace_state WHERE id=1 AND revision=?
     ON CONFLICT(id) DO NOTHING`,
      ).bind(message.id, member.id, JSON.stringify({ ...message, memberId: member.id }), state.revision)
      const [stored] = yield* Fx.query(() =>
        env.DB.batch([insert, recordWorkflowReply(env, message.id, member.id, 'sms', from)]),
      )
      const delivered =
        stored.meta.changes ||
        (yield* Fx.query(() => env.DB.prepare('SELECT 1 FROM mailbox WHERE id=?').bind(message.id).first()))
      if (stored.meta.changes && env.SUPPORT_SMS_ENABLED === 'true')
        yield* bridgeSupportSms(env, params, (event) => Fx.run(receiveSupport(env, event)))
      if (delivered)
        return new Response('<Response/>', {
          headers: { 'Content-Type': 'text/xml', 'Cache-Control': 'no-store' },
        })
    }
    return yield* new HttpError(503, 'Text inbox changed. Retry delivery.')
  })
}
