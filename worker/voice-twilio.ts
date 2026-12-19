import * as Fx from './effects'
import { HttpError } from './http'
import { verifyTwilioWebhook } from './sms-inbound'

const phone = /^\+[1-9]\d{7,14}$/
const answerPath = '/api/voice/twilio/answer'
const turnPath = /^\/api\/voice\/twilio\/turn\?step=(?:0|[1-9]\d*)$/

function callback(value: string) {
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash) return
  return value.slice(url.origin.length)
}

export async function readTwilio(
  request: Request,
  config: { number: string; account: string; secret: string },
) {
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST.')
  const path = callback(request.url)
  if (!path || (path !== answerPath && !turnPath.test(path))) throw new HttpError(404, 'Unknown call route.')
  if (
    request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase() !==
    'application/x-www-form-urlencoded'
  )
    throw new HttpError(415, 'Expected a Twilio form submission.')
  if (!phone.test(config.number) || !/^AC[\da-f]{32}$/i.test(config.account) || config.secret.length < 32)
    throw new HttpError(503, 'Check the Twilio voice connection.')

  // This authenticates the original URL (including the step) and every form field.
  const fields = await Fx.run(verifyTwilioWebhook(request, config.secret))
  if (
    fields.get('AccountSid') !== config.account ||
    fields.get('Direction') !== 'inbound' ||
    fields.get('To') !== config.number
  )
    throw new HttpError(403, 'Unexpected Twilio call.')

  const id = fields.get('CallSid') ?? ''
  const from = fields.get('From') ?? ''
  if (!/^CA[\da-f]{32}$/i.test(id) || !phone.test(from))
    throw new HttpError(400, 'Invalid call identifier or caller number.')
  if (path === answerPath) return { id, from, text: '', human: false }
  const key = fields.get('Digits') ?? ''
  if (key && !/^[0-9*#]$/.test(key)) throw new HttpError(400, 'Expected one keypad digit.')
  return { id, from, text: key ? '' : (fields.get('SpeechResult') ?? '').trim(), human: key === '0' }
}

function xml(text: string) {
  return text
    .replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

export function twilioReply({ say, next, transfer }: { say: string; next?: string; transfer?: string }) {
  if (next && transfer) throw new HttpError(400, 'Choose one call action.')
  const spoken = '<Say>' + xml(Array.from(say).slice(0, 1000).join('')) + '</Say>'
  let instructions = spoken
  if (next) {
    if (!turnPath.test(callback(next) ?? '')) throw new HttpError(400, 'Invalid voice callback.')
    instructions =
      '<Gather input="speech dtmf" method="POST" numDigits="1" timeout="5" speechTimeout="2" actionOnEmptyResult="true" action="' +
      xml(next) +
      '">' +
      spoken +
      '</Gather>'
  } else if (transfer) {
    if (!phone.test(transfer)) throw new HttpError(400, 'Check the handoff number.')
    instructions += '<Dial timeout="20" timeLimit="900">' + transfer + '</Dial>'
  }
  return new Response(
    '<?xml version="1.0" encoding="UTF-8"?><Response>' + instructions + '<Hangup/></Response>',
    {
      headers: {
        'Content-Type': 'text/xml; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    },
  )
}
