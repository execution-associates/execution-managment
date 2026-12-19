import * as Fx from './effects'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createHmac, createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import runtime from './runtime'
import { openDatabase } from '../vm/storage.mjs'
import { pruneVoice } from './voice'

const origin = 'https://crm.example.org'
const config = {
  provider: 'twilio',
  number: '+12025550101',
  account: 'AC' + 'a'.repeat(32),
  secret: 's'.repeat(32),
  transfer: '+12025550103',
  daily: 1,
}
const sid = 'CA' + 'b'.repeat(32)
const voice = '/api/voice'
let env, path, cookie, fetcher
const send = (req) => runtime.fetch(req, env, {})
function request(body, route = voice) {
  return send(
    new Request(origin + route, {
      method: body ? 'POST' : 'GET',
      headers: { Origin: origin, 'Content-Type': 'application/json', cookie },
      body: body && JSON.stringify(body),
    }),
  )
}
async function ok(res) {
  const r = await res
  const text = await r.text()
  expect(r.status, text).toBe(200)
  expect(text).not.toContain(config.secret)
  return JSON.parse(text)
}
function twilio(step = 0, extra = {}) {
  const url = origin + voice + '/twilio/' + (step ? 'turn?step=' + step : 'answer')
  const data = {
    AccountSid: config.account,
    CallSid: sid,
    To: config.number,
    From: '+12025550102',
    Direction: 'inbound',
    ...extra,
  }
  const signed =
    url +
    Object.keys(data)
      .sort()
      .map((key) => key + data[key])
      .join('')
  return send(
    new Request(url, {
      method: 'POST',
      headers: { 'X-Twilio-Signature': createHmac('sha1', config.secret).update(signed).digest('base64') },
      body: new URLSearchParams(data),
    }),
  ).then((r) => r.text())
}
async function prepare(settings = config) {
  await ok(
    request(
      {
        action: 'settings',
        settings: {
          name: 'Desk',
          web: false,
          email: false,
          sms: false,
          messenger: false,
          instructions: 'Open 9 to 5',
          engine: 'openrouter',
          model: '',
          automatic: false,
        },
      },
      '/api/support',
    ),
  )
  const saved = await ok(request({ action: 'save', ...settings }))
  expect(saved.saved.enabled).toBe(false)
  await ok(request({ action: 'enable', ...saved.saved }))
}
beforeEach(async () => {
  fetcher = vi.fn(async () => {
    throw Error('Offline')
  })
  vi.stubGlobal('fetch', fetcher)
  path = mkdtempSync(join(tmpdir(), 'crm-voice-'))
  env = {
    DB: openDatabase(path),
    ADMIN_TOKEN: crypto.randomUUID(),
    ADMIN_EMAIL: 'user@example.org',
    CREDENTIALS_KEY: crypto.randomUUID(),
    OPENROUTER_API_KEY: 'mock',
    OPENROUTER_MODEL: 'example/test',
    PUBLIC_URL: origin,
  }
  cookie = (await request({ token: env.ADMIN_TOKEN }, '/api/login')).headers.get('set-cookie').split(';')[0]
})
afterEach(() => {
  vi.unstubAllGlobals()
  env.DB.close()
  rmSync(path, { recursive: true, force: true })
})
it('requires training and a paused connection, checks the number without exposing credentials or making calls', async () => {
  expect((await request({ action: 'save', ...config, transfer: config.number })).status).toBe(400)
  await ok(request({ action: 'save', ...config }))
  expect((await request({ action: 'enable', ...config })).status).toBe(409)
  await prepare()
  expect((await request({ action: 'save', ...config })).status).toBe(409)
  fetcher.mockResolvedValueOnce(
    Response.json({
      incoming_phone_numbers: [
        {
          phone_number: config.number,
          capabilities: { voice: true },
          voice_url: origin + voice + '/twilio/answer',
          voice_method: 'POST',
        },
      ],
    }),
  )
  expect((await ok(request({ action: 'check' }))).report).toContain('correct POST')
  expect(fetcher).toHaveBeenCalledOnce()
  expect(fetcher.mock.calls[0][0]).toContain('https://api.twilio.com/2010-04-01/Accounts/')
  expect(fetcher.mock.calls[0][1].method ?? 'GET').toBe('GET')
  await ok(request({ action: 'pause' }))
  expect(await twilio()).not.toContain('<Gather')
  expect((await ok(request({ action: 'disconnect' }))).saved).toBeUndefined()
})
it('records only opt-in call metadata for one exact phone match and expires it', async () => {
  await prepare({ ...config, contactActivity: true })
  await env.DB.prepare('INSERT INTO crm_contacts(id,data,updated) VALUES(?,?,?)')
    .bind('ada', JSON.stringify({ id: 'ada', phone: '+1 (202) 555-0102' }), '')
    .run()
  expect(await twilio()).toContain('AI assistant')
  const row = await env.DB.prepare('SELECT * FROM crm_activity').first()
  expect(row).toMatchObject({ contact_id: 'ada', kind: 'call', text: 'Inbound call via Twilio' })
  await env.DB.prepare("UPDATE crm_activity SET at='2020-01-01'").run()
  await Fx.run(pruneVoice(env))
  expect(await env.DB.prepare('SELECT * FROM crm_activity').first()).toBeNull()
})
it('discloses AI, handles one speech turn, rejects retries, enforces daily limit and routes zero to a person', async () => {
  await prepare()
  fetcher.mockResolvedValueOnce(Response.json({ choices: [{ message: { content: 'Open until five.' } }] }))
  expect(await twilio()).toContain('AI assistant')
  expect(await twilio(0, { CallSid: 'CA' + 'c'.repeat(32) })).not.toContain('<Gather')
  expect(await twilio(1, { SpeechResult: 'Hours?' })).toContain('Open until five.')
  expect(await twilio(1, { SpeechResult: 'Again?' })).not.toContain('<Gather')
  expect(await twilio(2, { Digits: '0' })).toContain(config.transfer)
  expect(await twilio(2, { Digits: '0' })).not.toContain(config.transfer)
  expect(fetcher).toHaveBeenCalledOnce()
  expect(await ok(request())).toMatchObject({ calls: 1, transfers: 1 })
  const row = await env.DB.prepare('SELECT * FROM voice_calls').first()
  expect(row.history).toBe('[]')
  expect(JSON.stringify(row)).not.toContain('+12025550102')
  await env.DB.prepare('UPDATE voice_calls SET started=0').run()
  await Fx.run(pruneVoice(env))
  expect(await env.DB.prepare('SELECT * FROM voice_calls').first()).toBeNull()
})
it('offers a human when the model is down', async () => {
  await prepare()
  await twilio()
  expect(await twilio(1, { SpeechResult: 'Hours?' })).toContain(config.transfer)
  expect(fetcher).toHaveBeenCalledOnce()
})
it('only accepts a signed Vonage event once across answer and input paths', async () => {
  const account = 'a1b2c3d4'
  await prepare({ ...config, provider: 'vonage', account })
  const encoded = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
  function signed(extra = {}) {
    const body = JSON.stringify({
      to: '12025550101',
      from: '12025550102',
      conversation_uuid: 'CON-f972836a-550f-45fa-956c-12a2ab5b7d22',
      endpoint_type: 'phone',
      ...extra,
    })
    const data =
      encoded({ alg: 'HS256', typ: 'JWT' }) +
      '.' +
      encoded({
        iss: 'Vonage',
        api_key: account,
        iat: Math.floor(Date.now() / 1000),
        jti: crypto.randomUUID(),
        payload_hash: createHash('sha256').update(body).digest('hex'),
      })
    return {
      method: 'POST',
      body,
      headers: {
        'Content-Type': 'application/json',
        Authorization:
          'Bearer ' + data + '.' + createHmac('sha256', config.secret).update(data).digest('base64url'),
      },
    }
  }
  const base = origin + voice + '/vonage/',
    initial = signed()
  expect((await ok(send(new Request(base + 'answer', initial))))[0].text).toContain('AI assistant')
  expect((await send(new Request(base + 'turn?step=1', initial))).status).toBe(409)
  const result = await ok(send(new Request(base + 'turn?step=1', signed({ dtmf: { digits: '0' } }))))
  expect(result[1].endpoint[0].number).toBe(config.transfer.slice(1))
  expect(fetcher).not.toHaveBeenCalled()
})
