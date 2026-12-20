import * as Contracts from '../src/contracts'
import { Effect, Result } from 'effect'
import * as Fx from './effects'
import { type Carrier, type VoiceInfo, voiceGuide } from '../src/voice'
import { aiFields, readSecret, seal } from './credentials'
import { digest, HttpError, reply, readBoundedStream, readJsonObject, requiredText } from './http'
import type { AuthContext, Env } from './platform'
import { generate, guidance, prefs } from './support'
import { readTwilio, twilioReply } from './voice-twilio'
import { readVonage, vonageReply } from './voice-vonage'

type Config = NonNullable<VoiceInfo['saved']> & { secret: string; connection: string }
const storage = 'VOICE_INBOUND'
const day = 86400000,
  lifetime = 600000
const e164 = /^\+[1-9]\d{7,14}$/
const today = () => Math.floor(Date.now() / day) * day
const read = async (env: Env): Promise<Config | null> =>
  JSON.parse((await Fx.run(readSecret(env, storage))) ?? 'null')
function originOf(request: Request, env: Env) {
  const url = new URL(env.PUBLIC_URL || new URL(request.url).origin)
  return url.origin
}
function voiceState(env: Env) {
  return Effect.gen(function* () {
    const { settings, revision } = yield* prefs(env)
    const { engine, model } = settings
    const fields = engine === 'manual' || engine === 'cli' ? undefined : aiFields[engine]
    const prepared = Boolean(
      fields &&
      env[fields[0]] &&
      (model || env[fields[1]]) &&
      (settings.instructions || settings.faqs.length),
    )
    return { settings, revision, prepared }
  })
}

// Check routing without changing the number, returning the current webhook, or placing a call.
function checkTwilio(config: Config, origin: string) {
  return Effect.gen(function* () {
    const path =
      'https://api.twilio.com/2010-04-01/Accounts/' +
      config.account +
      '/IncomingPhoneNumbers.json?' +
      new URLSearchParams({ PhoneNumber: config.number })
    const verificationResult = yield* Effect.result(
      Effect.gen(function* () {
        const response = yield* Fx.wait(
          fetch(path, {
            headers: { Authorization: 'Basic ' + btoa(config.account + ':' + config.secret) },
            redirect: 'error',
            signal: AbortSignal.timeout(8000),
          }),
        )
        if (!response.ok) {
          yield* Fx.wait(response.body?.cancel())
          return yield* Effect.fail(Fx.failure(Error()))
        }
        const result = yield* Fx.validate(
          JSON.parse,
          new TextDecoder().decode(yield* Fx.wait(readBoundedStream(response.body, 100000))),
        )
        const number = result.incoming_phone_numbers.find(
          (n: { phone_number: string }) => n.phone_number === config.number,
        )
        if (!number)
          return yield* reply(Contracts.VoiceCheckResult, {
            report: 'This number was not found in the connected account.',
          })
        if (!number.capabilities?.voice)
          return yield* reply(Contracts.VoiceCheckResult, { report: 'This number does not support voice calls.' })
        if (number.voice_application_sid || number.trunk_sid)
          return yield* reply(Contracts.VoiceCheckResult, {
            report: 'This number uses an app or SIP trunk. Check the existing route before changing it.',
          })
        const matches =
          number.voice_url === voiceGuide('twilio', origin).callback && number.voice_method === 'POST'
        return yield* reply(Contracts.VoiceCheckResult, {
          report: matches
            ? 'Twilio confirms a voice number with the correct POST webhook. No call was made.'
            : 'Twilio confirms this voice number. Check the incoming call webhook URL and HTTP POST method.',
        })
      }),
    )
    if (Result.isSuccess(verificationResult)) return verificationResult.success

    return yield* new HttpError(
      502,
      'Twilio could not verify this account. Check the Account SID and Auth Token.',
    )
  })
}
export function voiceAdmin(request: Request, env: Env & { CREDENTIALS_KEY?: string }, auth: AuthContext) {
  return Effect.gen(function* () {
    if (auth.member.role !== 'admin' || !auth.member.active)
      return yield* new HttpError(403, 'Administrator access required.')
    const origin = originOf(request, env)
    const { settings, prepared } = yield* voiceState(env)
    if (request.method !== 'GET' && request.method !== 'POST')
      return yield* new HttpError(405, 'Use GET or POST.')
    if (request.method === 'POST') {
      const body = yield* Fx.wait(readJsonObject(request, 4096))
      if (body.action === 'disconnect') {
        yield* Fx.query(() =>
          env.DB.prepare('DELETE FROM provider_credentials WHERE name=?').bind(storage).run(),
        )
      } else {
        const current = yield* Fx.wait(read(env))
        if (body.action === 'check' && current?.provider === 'twilio')
          return yield* checkTwilio(current, origin)
        let config: Config
        if (body.action === 'save') {
          if (current?.enabled)
            return yield* new HttpError(409, 'Pause inbound calls before changing the connection.')
          const { provider, daily } = body
          if (provider !== 'twilio' && provider !== 'vonage')
            return yield* new HttpError(400, 'Select a phone provider.')
          const number = yield* Fx.validate(requiredText, body.number, 'inbound number', 16)
          const transfer = yield* Fx.validate(requiredText, body.transfer, 'handoff number', 16)
          const account = yield* Fx.validate(requiredText, body.account, 'account', 100)
          const secret = body.secret
            ? yield* Fx.validate(requiredText, body.secret, 'signing secret', 512)
            : current?.provider === provider && current.account === account
              ? current.secret
              : ''
          if (!e164.test(number) || !e164.test(transfer) || number === transfer)
            return yield* new HttpError(400, 'Use two different phone numbers with + and country code.')
          if (!Number.isInteger(daily) || typeof daily !== 'number' || daily < 1 || daily > 500)
            return yield* new HttpError(400, 'Choose a daily limit of 1 to 500 calls.')
          if (
            provider === 'twilio'
              ? !/^AC[\da-f]{32}$/i.test(account) ||
                !/^[a-z0-9]{32}$/i.test(secret) ||
                secret === env.TWILIO_API_KEY_SECRET
              : !/^[a-z0-9]{6,32}$/i.test(account) || !/^[!-~]{16,512}$/.test(secret)
          )
            return yield* new HttpError(400, 'Check your account and webhook signing credentials.')
          config = {
            provider,
            number,
            account,
            secret,
            transfer,
            daily,
            contactActivity: body.contactActivity === true,
            enabled: false,
            connection: crypto.randomUUID(),
          }
        } else if ((body.action === 'enable' || body.action === 'pause') && current) {
          if (body.action === 'enable' && (!prepared || !origin.startsWith('https://')))
            return yield* new HttpError(
              409,
              'Use HTTPS and save a chatbot with an API model and training first.',
            )
          if (
            body.action === 'enable' &&
            (body.provider !== current.provider ||
              body.number !== current.number ||
              body.transfer !== current.transfer ||
              !!body.contactActivity !== !!current.contactActivity ||
              body.daily !== current.daily)
          )
            return yield* new HttpError(409, 'Reload the saved phone setup before enabling calls.')
          config = { ...current, enabled: body.action === 'enable', connection: crypto.randomUUID() }
        } else return yield* new HttpError(400, 'Save a phone connection first.')
        yield* Fx.wait((yield* seal(env, storage, JSON.stringify(config))).run())
      }
    }
    const config = yield* Fx.wait(read(env))
    const counts = yield* Fx.query(() =>
      env.DB.prepare(
        "SELECT count(*) AS calls,coalesce(sum(status='transfer'),0) AS transfers,max(started) AS last FROM voice_calls WHERE started>=?",
      )
        .bind(today())
        .first<Pick<Contracts.VoiceInfo, 'calls' | 'transfers' | 'last'>>(),
    )
    const saved = config
      ? {
          provider: config.provider,
          number: config.number,
          account: config.account,
          transfer: config.transfer,
          daily: config.daily,
          contactActivity: !!config.contactActivity,
          enabled: config.enabled,
        }
      : undefined
    return yield* reply(Contracts.VoiceInfo, {
      saved,
      editable: (env.CREDENTIALS_KEY?.length ?? 0) >= 32,
      origin,
      prepared,
      engine: settings.engine,
      ...counts!,
    })
  })
}
export function pruneVoice(env: Env) {
  return Effect.gen(function* () {
    yield* Fx.query(() =>
      env.DB.batch([
        env.DB.prepare("DELETE FROM crm_activity WHERE kind='call' AND at<?").bind(
          new Date(Date.now() - 30 * day).toISOString(),
        ),
        env.DB.prepare('DELETE FROM voice_receipts WHERE received<?').bind(Date.now() - lifetime),
        env.DB.prepare(
          "UPDATE voice_calls SET history='[]',status='ended' WHERE started<? AND status IN ('active','thinking')",
        ).bind(Date.now() - lifetime),
        env.DB.prepare('DELETE FROM voice_calls WHERE started<?').bind(Date.now() - 30 * day),
      ]),
    )
  })
}

type Turn = { role: 'user' | 'assistant'; content: string }
export function incomingVoice(request: Request, env: Env, provider: Carrier, answer: boolean) {
  return Effect.gen(function* () {
    const url = new URL(request.url),
      origin = originOf(request, env)
    const notFound = () => new HttpError(404, 'Voice unavailable.')
    if (request.method !== 'POST' || url.protocol !== 'https:' || url.origin !== origin)
      return yield* Effect.fail(notFound())
    const step = answer ? 0 : Number(url.searchParams.get('step'))
    if (
      answer
        ? url.search !== ''
        : !Number.isInteger(step) || step < 1 || step > 6 || url.search !== '?step=' + step
    )
      return yield* Effect.fail(notFound())
    const config = yield* Fx.wait(read(env))
    if (!config?.enabled || config.provider !== provider) return yield* Effect.fail(notFound())
    const {
      id: external,
      from,
      text,
      human,
    } = yield* Fx.wait((provider === 'twilio' ? readTwilio : readVonage)(request, config))
    const reply = provider === 'twilio' ? twilioReply : vonageReply
    const id = yield* Fx.wait(digest([provider, external, from].join('|')))
    const now = Date.now()
    // Vonage signs the payload but not the URL. A signed answer cannot double as a turn.
    if (provider === 'vonage') {
      const token = request.headers.get('Authorization')!.split(' ')[1]
      const key = yield* Fx.wait(digest(token.split('.')[1]))
      const fresh = yield* Fx.query(() =>
        env.DB.prepare(
          'INSERT INTO voice_receipts(id,received) VALUES(?,?) ON CONFLICT(id) DO NOTHING RETURNING id',
        )
          .bind(key, now)
          .first(),
      )
      if (!fresh) return yield* new HttpError(409, 'Voice event already processed.')
    }
    const { prepared, settings, revision } = yield* voiceState(env)
    const next = origin + '/api/voice/' + provider + '/turn?step=' + (step + 1)
    const end = () => reply({ say: 'Sorry, this call cannot continue. Please contact our team directly.' })
    if (answer) {
      const row = yield* Fx.query(() =>
        env.DB.prepare(
          "INSERT INTO voice_calls(id,provider,started,revision,connection,status) SELECT ?,?,?,?,?,'active' WHERE (SELECT count(*) FROM voice_calls WHERE started>=?) < ? ON CONFLICT(id) DO NOTHING RETURNING id",
        )
          .bind(id, provider, now, revision, config.connection, today(), config.daily)
          .first(),
      )
      if (!row) return yield* Fx.validate(end)
      if (config.contactActivity) {
        // Caller ID alone is not proof of identity. Never expose a contact to the caller or model.
        yield* Fx.query(() =>
          env.DB.prepare(
            "INSERT INTO crm_activity (contact_id,at,kind,text) SELECT min(id),?,'call',? FROM crm_contacts WHERE phone=? HAVING count(*)=1",
          )
            .bind(
              new Date(now).toISOString(),
              'Inbound call via ' + (provider === 'twilio' ? 'Twilio' : 'Vonage'),
              from.replace(/^\+/, ''),
            )
            .run()
            .catch(() => console.warn('Call activity could not be recorded.')),
        )
      }
      return yield* Fx.validate(reply, {
        say: 'Hello. I am an AI assistant. Your speech is processed to answer questions. Say human or press zero for our team. How can I help?',
        next,
      })
    }
    // Atomically claim a single turn before contacting the model or dialing the team.
    const call = yield* Fx.query(() =>
      env.DB.prepare(
        "UPDATE voice_calls SET status='thinking' WHERE id=? AND step=? AND connection=? AND status='active' AND started>? RETURNING history,revision",
      )
        .bind(id, step, config.connection, now - lifetime)
        .first<{ history: string; revision: number }>(),
    )
    if (!call) return yield* Fx.validate(end)
    const question = text.trim().slice(0, 1000)
    const history: Turn[] = settings.context === 'recent' ? yield* Fx.validate(JSON.parse, call.history) : []
    const person =
      human ||
      /\b(human|real person|operator|representative|speak to someone|live agent|talk to a person)\b/i.test(
        question,
      )
    let say = ''
    if (!person && question && prepared && call.revision === revision) {
      const system = guidance(settings)
      system.content +=
        '\nThis is a phone call. Answer in one or two short, spoken sentences under 450 characters. No links, markup or lists. Say only [HANDOFF] if a person is needed.'
      history.push({ role: 'user', content: question })
      say = (yield* generate(env, settings, [system, ...history], true).pipe(
        Effect.orElseSucceed(() => ''),
      )).trim()
      if (say.length > 450 || /\[HANDOFF\]|[<>]|https?:\/\//i.test(say)) say = ''
    }
    if ((yield* Fx.wait(read(env)))?.connection !== config.connection) return yield* Fx.validate(end)
    if ((yield* prefs(env)).revision !== revision) say = ''
    const status = !say ? 'transfer' : step === 6 ? 'ended' : 'active'
    const context =
      status === 'active' && settings.context === 'recent'
        ? JSON.stringify([...history, { role: 'assistant', content: say }].slice(-6))
        : '[]'
    const finished = yield* Fx.query(() =>
      env.DB.prepare(
        "UPDATE voice_calls SET history=?, step=step+1, status=? WHERE id=? AND status='thinking' AND step=? RETURNING id",
      )
        .bind(context, status, id, step)
        .first(),
    )
    if (!finished) return yield* Fx.validate(end)
    if (!say)
      return yield* Fx.validate(reply, {
        say: 'I will try to connect you with the team now.',
        transfer: config.transfer,
      })
    return status === 'ended'
      ? yield* Fx.validate(reply, { say: say + ' Thank you for calling. Goodbye.' })
      : yield* Fx.validate(reply, { say, next })
  })
}
