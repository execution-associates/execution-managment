export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

export function json(data: unknown, status = 200, headers?: HeadersInit) {
  const responseHeaders = new Headers(headers)
  responseHeaders.set('Cache-Control', 'no-store')
  responseHeaders.set('X-Content-Type-Options', 'nosniff')
  return Response.json(data, { status, headers: responseHeaders })
}

export function requireSameOrigin(request: Request) {
  const origin = request.headers.get('Origin')
  const expected = new URL(request.url).origin
  if ((origin !== null && origin !== expected) || request.headers.get('Sec-Fetch-Site') === 'cross-site') {
    throw new HttpError(403, 'Cross-origin requests are unavailable.')
  }
}

// The website answers on WEBSITE_ORIGIN and on each comma-separated alias. Canonical links keep
// WEBSITE_ORIGIN. The CRM's own origin is never public, even if it is listed by mistake.
export function isWebsiteOrigin(
  env: { PUBLIC_URL?: string; WEBSITE_ORIGIN?: string; WEBSITE_ALIAS_ORIGINS?: string },
  origin: string,
) {
  if (!env.WEBSITE_ORIGIN) return false
  if (new URL(env.WEBSITE_ORIGIN).origin === origin) return true
  if (!origin.startsWith('https://') || (env.PUBLIC_URL && new URL(env.PUBLIC_URL).origin === origin))
    return false
  return (env.WEBSITE_ALIAS_ORIGINS ?? '')
    .split(',')
    .some((alias) => URL.parse(alias.trim())?.origin === origin)
}

export async function readBody(request: Request, maxBytes: number): Promise<ArrayBuffer> {
  const declaredLength = Number(request.headers.get('Content-Length'))
  if (declaredLength > maxBytes) throw new HttpError(413, 'Request is too large.')
  return readBoundedStream(request.body, maxBytes)
}

export async function readBoundedStream(
  stream: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<ArrayBuffer> {
  if (!stream) return new ArrayBuffer(0)

  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      length += chunk.value.byteLength
      if (length > maxBytes) {
        await reader.cancel()
        throw new HttpError(413, 'Request is too large.')
      }
      chunks.push(chunk.value)
    }
  } finally {
    reader.releaseLock()
  }

  const data = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    data.set(chunk, offset)
    offset += chunk.byteLength
  }
  return data.buffer
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export async function readJson(request: Request, maxBytes = 16_384): Promise<unknown> {
  if (request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    throw new HttpError(415, 'Expected application/json.')
  }
  const body = await readBody(request, maxBytes)
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body))
  } catch {
    throw new HttpError(400, 'Invalid JSON body.')
  }
}

export async function readJsonObject(request: Request, maxBytes?: number) {
  const body = await readJson(request, maxBytes)
  if (!isObject(body)) throw new HttpError(400, 'Expected a JSON object.')
  return body
}

export function requiredText(value: unknown, name: string, maxLength: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) {
    throw new HttpError(400, `Enter a valid ${name}.`)
  }
  return value.trim()
}

export function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

export async function digest(value: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return toHex(hash)
}

export function toHex(value: ArrayBuffer) {
  return Array.from(new Uint8Array(value), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function equalDigest(first: string, second: string) {
  let difference = first.length ^ second.length
  for (let index = 0; index < first.length; index++) {
    difference |= first.charCodeAt(index) ^ second.charCodeAt(index)
  }
  return difference === 0
}

export async function matchesSecret(attempt: string, secret?: string) {
  if (!secret || attempt.length > 256) return false
  const [a, b] = await Promise.all([digest(attempt), digest(secret)])
  return equalDigest(a, b)
}
