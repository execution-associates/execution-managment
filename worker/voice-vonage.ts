import { HttpError, isObject, readBody } from './http'

// Vonage Voice API inbound adapter.
// Signed webhooks: https://developer.vonage.com/en/getting-started/concepts/webhooks
// NCCO actions: https://developer.vonage.com/en/voice/voice-api/ncco-reference

const phone = /^\+[1-9]\d{7,14}$/
const answerPath = '/api/voice/vonage/answer'
const turnPath = /^\/api\/voice\/vonage\/turn\?step=(?:0|[1-9]\d*)$/
const conversation = /^CON-[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i
const leg = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i
const maxBody = 16_384
const maxToken = 4096
// Accepted clock difference between Vonage and this server, in seconds.
const maxAge = 300
const maxSkew = 60

function callback(value: string) {
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash) return
  return value.slice(url.origin.length)
}

function denied(): never {
  throw new HttpError(403, 'Unexpected Vonage call.')
}

function base64url(value: string) {
  if (!/^[\w-]*$/.test(value)) denied()
  const text = atob(value.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (value.length % 4)) % 4))
  return Uint8Array.from(text, (c) => c.charCodeAt(0))
}

function part(value: string) {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(base64url(value)))
    if (isObject(parsed)) return parsed
  } catch {}
  denied()
}

function hex(data: ArrayBuffer) {
  return Array.from(new Uint8Array(data), (b) => b.toString(16).padStart(2, '0')).join('')
}

// Verifies the HS256 JWT that Vonage sends in the Authorization header and returns its claims.
async function verifyToken(header: string | null, secret: string) {
  const token = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(header ?? '')?.[1]
  if (!token || token.length > maxToken) denied()
  const [head, body, signature] = token.split('.')
  if (part(head).alg !== 'HS256') denied()
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  )
  if (!(await crypto.subtle.verify('HMAC', key, base64url(signature), new TextEncoder().encode(head + '.' + body))))
    denied()
  return part(body)
}

function digits(value: unknown) {
  return typeof value === 'string' && /^[1-9]\d{7,14}$/.test(value) ? '+' + value : ''
}

export async function readVonage(
  request: Request,
  config: { number: string; account: string; secret: string },
): Promise<{ id: string; from: string; text: string; human: boolean }> {
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST.')
  const path = callback(request.url)
  if (!path || (path !== answerPath && !turnPath.test(path))) throw new HttpError(404, 'Unknown call route.')
  if (request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json')
    throw new HttpError(415, 'Expected a Vonage JSON webhook.')
  if (!phone.test(config.number) || !/^[\da-z]{6,32}$/i.test(config.account) || config.secret.length < 16)
    throw new HttpError(503, 'Check the Vonage voice connection.')

  // Authenticate the signature, issuer, account and age before reading the body's content.
  const claims = await verifyToken(request.headers.get('Authorization'), config.secret)
  const now = Date.now() / 1000
  const { iat, exp, nbf } = claims
  if (
    claims.iss !== 'Vonage' ||
    claims.api_key !== config.account ||
    typeof claims.jti !== 'string' ||
    !claims.jti ||
    typeof iat !== 'number' ||
    iat < now - maxAge ||
    iat > now + maxSkew ||
    (exp !== undefined && (typeof exp !== 'number' || exp < now - maxSkew)) ||
    (nbf !== undefined && (typeof nbf !== 'number' || nbf > now + maxSkew)) ||
    typeof claims.payload_hash !== 'string'
  )
    denied()

  // payload_hash is the SHA-256 of the exact request body. A changed body fails here.
  const raw = await readBody(request, maxBody)
  if (claims.payload_hash.toLowerCase() !== hex(await crypto.subtle.digest('SHA-256', raw))) denied()

  let fields: unknown
  try {
    fields = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
  } catch {
    throw new HttpError(400, 'Invalid JSON body.')
  }
  if (!isObject(fields)) throw new HttpError(400, 'Invalid JSON body.')
  if (digits(fields.to) !== config.number) denied()
  if (fields.endpoint_type !== undefined && fields.endpoint_type !== 'phone')
    throw new HttpError(400, 'Only phone calls are supported.')

  // The conversation identifier stays the same across turns. The leg uuid can be absent on input timeouts.
  const id = fields.conversation_uuid
  const from = digits(fields.from)
  if (
    typeof id !== 'string' ||
    !conversation.test(id) ||
    (fields.uuid !== undefined && (typeof fields.uuid !== 'string' || !leg.test(fields.uuid))) ||
    !from
  )
    throw new HttpError(400, 'Invalid call identifier or caller number.')
  if (path === answerPath) return { id, from, text: '', human: false }

  const dtmf = isObject(fields.dtmf) ? fields.dtmf : {}
  const key = typeof dtmf.digits === 'string' ? dtmf.digits : ''
  if (key && !/^[0-9*#]$/.test(key)) throw new HttpError(400, 'Expected one keypad digit.')
  if (key) return { id, from, text: '', human: key === '0' }

  const speech = isObject(fields.speech) ? fields.speech : {}
  let text = ''
  let best = -1
  for (const result of Array.isArray(speech.results) ? speech.results : []) {
    if (!isObject(result) || typeof result.text !== 'string') continue
    const confidence = Number(result.confidence)
    const score = Number.isFinite(confidence) ? confidence : 0
    if (score > best) {
      best = score
      text = result.text
    }
  }
  return { id, from, text: Array.from(text.trim()).slice(0, 2000).join(''), human: false }
}

// Removes control characters and angle brackets so model output cannot become SSML.
function plain(text: string) {
  return Array.from(text.replace(/[\u0000-\u0008\u000b-\u001f\u007f<>]/g, ' ').trim())
    .slice(0, 1000)
    .join('')
}

export function vonageReply({ say, next, transfer }: { say: string; next?: string; transfer?: string }): Response {
  if (next && transfer) throw new HttpError(400, 'Choose one call action.')
  const text = plain(say)
  const ncco: Record<string, unknown>[] = []
  if (text) ncco.push({ action: 'talk', text, ...(next ? { bargeIn: true } : {}) })
  if (next) {
    if (!turnPath.test(callback(next) ?? '')) throw new HttpError(400, 'Invalid voice callback.')
    ncco.push({
      action: 'input',
      type: ['speech', 'dtmf'],
      dtmf: { maxDigits: 1, timeOut: 5 },
      speech: { endOnSilence: 2, startTimeout: 5, maxDuration: 60 },
      eventUrl: [next],
      eventMethod: 'POST',
    })
  } else if (transfer) {
    if (!phone.test(transfer)) throw new HttpError(400, 'Check the handoff number.')
    ncco.push({
      action: 'connect',
      // A connected phone leg needs a Vonage number as caller ID; this picks one linked to the application.
      randomFromNumber: true,
      timeout: 20,
      limit: 900,
      endpoint: [{ type: 'phone', number: transfer.slice(1) }],
    })
  }
  // An NCCO with no further actions ends the call after the last one completes.
  return new Response(JSON.stringify(ncco), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
