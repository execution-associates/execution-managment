import { createHmac } from 'node:crypto'
import { expect, it } from 'vitest'
import { readTwilio, twilioReply } from './voice-twilio'

const origin = 'https://crm.example.org/api/voice/twilio'
const answer = origin + '/answer'
const next = origin + '/turn?step=1'
const config = { number: '+12025550101', account: 'AC' + 'a'.repeat(32), secret: 's'.repeat(32) }
const call = {
  AccountSid: config.account,
  To: config.number,
  From: '+12025550102',
  Direction: 'inbound',
  CallSid: 'CA' + 'b'.repeat(32),
}
const identity = { id: call.CallSid, from: call.From }

function signed(url, extra = {}, signedUrl = url) {
  const fields = { ...call, ...extra }
  const payload =
    signedUrl +
    Object.keys(fields)
      .sort()
      .map((k) => k + fields[k])
      .join('')
  const signature = createHmac('sha1', config.secret).update(payload).digest('base64')
  return new Request(url, {
    method: 'POST',
    headers: { 'X-Twilio-Signature': signature },
    body: new URLSearchParams(fields),
  })
}

it('authenticates incoming calls, speech, silence and keypad handoff', async () => {
  const empty = { ...identity, text: '', human: false }
  expect(await readTwilio(signed(answer, { SpeechResult: 'ignored on initial call' }), config)).toEqual(empty)
  expect(await readTwilio(signed(next), config)).toEqual(empty)
  expect(
    await readTwilio(
      signed(next, { SpeechResult: ' Café & Tea? ', Confidence: '0.89', FutureField: 'A+B' }),
      config,
    ),
  ).toEqual({ ...empty, text: 'Café & Tea?' })
  expect(await readTwilio(signed(next, { Digits: '0', SpeechResult: 'ignored' }), config)).toEqual({
    ...empty,
    human: true,
  })
  expect(await readTwilio(signed(next, { Digits: '1' }), config)).toEqual(empty)
})

it('rejects a changed URL, changed fields, duplicate fields, wrong secrets and missing signatures', async () => {
  const valid = signed(next, { SpeechResult: 'hello' })
  const body = await valid.text()
  const alter = (suffix) => new Request(next, { method: 'POST', headers: valid.headers, body: body + suffix })
  const unsigned = signed(next)
  unsigned.headers.delete('X-Twilio-Signature')
  for (const req of [
    signed(next, {}, origin + '/turn?step=2'),
    signed(next, {}, next.replace('crm.', 'other.')),
    alter('!'),
    alter('&To=%2B12025550101'),
    unsigned,
  ]) {
    await expect(readTwilio(req, config)).rejects.toMatchObject({ status: 403 })
  }
  await expect(readTwilio(signed(next), { ...config, secret: 'x'.repeat(32) })).rejects.toMatchObject({
    status: 403,
  })
})

it('checks channel identity and webhook format even on signed requests', async () => {
  for (const fields of [
    { AccountSid: 'AC' + '0'.repeat(32) },
    { To: call.From },
    { Direction: 'outbound-dial' },
  ])
    await expect(readTwilio(signed(answer, fields), config)).rejects.toMatchObject({ status: 403 })
  for (const fields of [{ CallSid: 'CA' }, { From: 'client:person' }, { Digits: '00' }])
    await expect(readTwilio(signed(next, fields), config)).rejects.toMatchObject({ status: 400 })
  await expect(readTwilio(new Request(answer), config)).rejects.toMatchObject({ status: 405 })
  await expect(readTwilio(new Request(answer, { method: 'POST', body: '{}' }), config)).rejects.toMatchObject(
    { status: 415 },
  )
  for (const url of [
    answer.replace('https', 'http'),
    origin + '/turn',
    next + '&step=2',
    origin + '/turn?step=-1',
  ])
    await expect(readTwilio(signed(url), config)).rejects.toMatchObject({ status: 404 })
})

it('returns bounded TwiML with escaped speech and callback, transfer or hangup', async () => {
  const response = twilioReply({ say: 'a & b \0</Say><Dial>+12025550109</Dial> 🍵', next })
  expect(response.headers.get('Content-Type')).toMatch(/xml/)
  expect(response.headers.get('Cache-Control')).toBe('no-store')
  const body = await response.text()
  expect(body).toContain('input="speech dtmf"')
  expect(body).toContain('actionOnEmptyResult="true"')
  expect(body).toContain('action="' + next + '"')
  expect(body).toContain('a &amp; b &lt;/Say&gt;&lt;Dial&gt;+12025550109&lt;/Dial&gt; 🍵')
  expect(body).not.toContain('<Dial')
  expect(await twilioReply({ say: 'Transferring', transfer: call.From }).text()).toContain(
    '<Dial timeout="20" timeLimit="900">' + call.From + '</Dial><Hangup/>',
  )
  expect(await twilioReply({ say: 'Goodbye' }).text()).toContain('<Say>Goodbye</Say><Hangup/>')
  for (const invalid of [
    { next, transfer: call.From },
    { next: 'https://user:pass@example.org/foo' },
    { transfer: '<Dial/>' },
  ])
    expect(() => twilioReply({ say: 'Test', ...invalid })).toThrow()
})
