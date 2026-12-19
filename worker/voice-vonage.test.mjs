import { createHash, createHmac, randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { readVonage, vonageReply } from './voice-vonage'

const origin = 'https://crm.example.org/api/voice/vonage'
const answer = origin + '/answer'
const next = origin + '/turn?step=1'
const config = { number: '+12025550101', account: 'a1b2c3d4', secret: 's'.repeat(32) }
const call = {
  to: '12025550101',
  from: '12025550102',
  uuid: '63f61863-4a51-4f6b-86e1-46edebcf9356',
  conversation_uuid: 'CON-f972836a-550f-45fa-956c-12a2ab5b7d22',
}
const identity = { id: call.conversation_uuid, from: '+12025550102' }
const b64 = (value) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url')

function token(body, claims = {}, { secret = config.secret, alg = 'HS256' } = {}) {
  const head = b64({ alg, typ: 'JWT' })
  const payload = b64({
    iat: Math.floor(Date.now() / 1000),
    jti: randomUUID(),
    iss: 'Vonage',
    payload_hash: createHash('sha256').update(body).digest('hex'),
    api_key: config.account,
    application_id: 'aaaaaaaa-bbbb-cccc-dddd-0123456789ab',
    ...claims,
  })
  return head + '.' + payload + '.' + createHmac('sha256', secret).update(head + '.' + payload).digest('base64url')
}

function signed(url, extra = {}, claims, options) {
  const body = JSON.stringify({ ...call, ...extra })
  return new Request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token(body, claims, options) },
    body,
  })
}

const input = (fields) => ({ timestamp: '2026-12-18T12:00:00.000Z', ...fields })

it('authenticates incoming calls, speech, silence and keypad handoff', async () => {
  const empty = { ...identity, text: '', human: false }
  expect(await readVonage(signed(answer, { endpoint_type: 'phone', region_url: 'https://x' }), config)).toEqual(empty)
  expect(
    await readVonage(
      signed(next, input({ dtmf: { digits: null, timed_out: false }, speech: { timeout_reason: 'start_timeout' } })),
      config,
    ),
  ).toEqual(empty)
  expect(
    await readVonage(
      signed(
        next,
        input({
          dtmf: { digits: '', timed_out: false },
          speech: {
            timeout_reason: 'end_on_silence_timeout',
            results: [
              { text: 'coffee and tea', confidence: '0.41' },
              { text: ' Café & Tea? ', confidence: '0.89' },
            ],
          },
        }),
      ),
      config,
    ),
  ).toEqual({ ...empty, text: 'Café & Tea?' })
  expect(
    await readVonage(signed(next, input({ dtmf: { digits: '0' }, speech: { results: [{ text: 'x' }] } })), config),
  ).toEqual({ ...empty, human: true })
  expect(await readVonage(signed(next, input({ dtmf: { digits: '1' } })), config)).toEqual(empty)
  // The leg uuid can be missing after a keypad timeout.
  const { uuid, ...withoutLeg } = call
  const body = JSON.stringify({ ...withoutLeg, dtmf: { digits: '', timed_out: true } })
  const request = new Request(next, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: 'Bearer ' + token(body) },
    body,
  })
  expect(await readVonage(request, config)).toEqual(empty)
})

it('rejects changed bodies, wrong secrets, algorithms, issuers, accounts and stale tokens', async () => {
  const valid = signed(next, input({ speech: { results: [{ text: 'hello', confidence: 0.9 }] } }))
  const body = await valid.text()
  const alter = (text, headers = valid.headers) => new Request(next, { method: 'POST', headers, body: text })
  const unsigned = signed(next)
  unsigned.headers.delete('Authorization')
  const basic = signed(next)
  basic.headers.set('Authorization', basic.headers.get('Authorization').replace('Bearer', 'Basic'))
  const now = Math.floor(Date.now() / 1000)
  const unsignedToken = b64({ alg: 'none' }) + '.' + b64({ iss: 'Vonage' }) + '.'
  for (const request of [
    alter(body.replace('hello', 'hellp')),
    alter(body + ' '),
    unsigned,
    basic,
    alter(body, { 'Content-Type': 'application/json', Authorization: 'Bearer ' + unsignedToken }),
    signed(next, {}, {}, { secret: 'x'.repeat(32) }),
    signed(next, {}, {}, { alg: 'HS512' }),
    signed(next, {}, { iss: 'Someone' }),
    signed(next, {}, { api_key: 'ffffffff' }),
    signed(next, {}, { iat: now - 600 }),
    signed(next, {}, { iat: now + 600 }),
    signed(next, {}, { iat: String(now) }),
    signed(next, {}, { exp: now - 600 }),
    signed(next, {}, { nbf: now + 600 }),
    signed(next, {}, { jti: undefined }),
    signed(next, {}, { payload_hash: undefined }),
  ])
    await expect(readVonage(request, config)).rejects.toMatchObject({ status: 403 })
})

it('checks the destination and webhook format even on signed requests', async () => {
  for (const fields of [{ to: call.from }, { to: '+12025550101' }, { to: undefined }])
    await expect(readVonage(signed(answer, fields), config)).rejects.toMatchObject({ status: 403 })
  for (const fields of [
    { conversation_uuid: 'CON-1' },
    { conversation_uuid: undefined },
    { uuid: 'not-a-uuid' },
    { from: 'Unknown' },
    { from: undefined },
    { endpoint_type: 'sip' },
    { dtmf: { digits: '00' } },
  ])
    await expect(readVonage(signed(next, fields), config)).rejects.toMatchObject({ status: 400 })
  const list = '[1]'
  const array = new Request(next, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token(list) },
    body: list,
  })
  await expect(readVonage(array, config)).rejects.toMatchObject({ status: 400 })
  await expect(readVonage(new Request(answer), config)).rejects.toMatchObject({ status: 405 })
  for (const url of [
    origin + '/turn?step=1&x=1',
    origin + '/turn',
    origin + '/other',
    'http://crm.example.org/api/voice/vonage/answer',
    'https://crm.example.org/api/voice/twilio/answer',
  ])
    await expect(readVonage(signed(url), config)).rejects.toMatchObject({ status: 404 })
  const form = new Request(answer, { method: 'POST', body: new URLSearchParams(call) })
  await expect(readVonage(form, config)).rejects.toMatchObject({ status: 415 })
  for (const broken of [{ number: '12025550101' }, { account: '' }, { secret: 'short' }])
    await expect(readVonage(signed(answer), { ...config, ...broken })).rejects.toMatchObject({ status: 503 })
  const large = signed(next, { padding: 'x'.repeat(20_000) })
  await expect(readVonage(large, config)).rejects.toMatchObject({ status: 413 })
})

it('builds talk, input, transfer and closing NCCOs', async () => {
  const read = async (response) => {
    expect(response.headers.get('Content-Type')).toBe('application/json; charset=utf-8')
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    return response.json()
  }
  expect(await read(vonageReply({ say: 'Hello <speak>\u0007 & bye', next }))).toEqual([
    { action: 'talk', text: 'Hello  speak   & bye', bargeIn: true },
    {
      action: 'input',
      type: ['speech', 'dtmf'],
      dtmf: { maxDigits: 1, timeOut: 5 },
      speech: { endOnSilence: 2, startTimeout: 5, maxDuration: 60 },
      eventUrl: [next],
      eventMethod: 'POST',
    },
  ])
  expect(await read(vonageReply({ say: 'Connecting you.', transfer: '+12025550199' }))).toEqual([
    { action: 'talk', text: 'Connecting you.' },
    {
      action: 'connect',
      randomFromNumber: true,
      timeout: 20,
      limit: 900,
      endpoint: [{ type: 'phone', number: '12025550199' }],
    },
  ])
  expect(await read(vonageReply({ say: 'Goodbye.' }))).toEqual([{ action: 'talk', text: 'Goodbye.' }])
  expect((await read(vonageReply({ say: 'é'.repeat(2000) })))[0].text).toHaveLength(1000)
  for (const bad of [
    { say: 'x', next, transfer: '+12025550199' },
    { say: 'x', next: 'http://crm.example.org/api/voice/vonage/turn?step=1' },
    { say: 'x', next: origin + '/answer' },
    { say: 'x', next: 'https://crm.example.org/api/voice/twilio/turn?step=1' },
    { say: 'x', transfer: '12025550199' },
    { say: 'x', transfer: 'sip:someone@example.org' },
  ])
    expect(() => vonageReply(bad)).toThrow(expect.objectContaining({ status: 400 }))
})
