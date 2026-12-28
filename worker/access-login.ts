import { startSession } from './auth'
import { HttpError, isObject } from './http'
import { readWorkspace, type Env } from './platform'

// Sign-in through Cloudflare Access. Access guards /sso only, so the rest of the CRM, /mcp and the
// website stay reachable. The signed assertion is checked here too: a request that reaches the Worker
// by another route carries no valid one.
export const accessLoginPath = '/sso'

type AccessKey = JsonWebKey & { kid?: string }
const keyLife = 60 * 60_000
const keyRetry = 60_000
const clockSkew = 60
let cache: { url: string; keys: AccessKey[]; fetched: number } | undefined

function settings(env: Env) {
  const domain = env.ACCESS_TEAM_DOMAIN?.trim().toLowerCase() ?? ''
  const audience = env.ACCESS_AUD?.trim() ?? ''
  if (!/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(domain) || !/^[a-f0-9]{64}$/.test(audience)) return
  if (!env.PUBLIC_URL?.startsWith('https://')) return
  return { issuer: 'https://' + domain, audience, origin: new URL(env.PUBLIC_URL).origin }
}

export const accessLoginEnabled = (env: Env) => Boolean(settings(env))

async function signingKey(issuer: string, kid: string) {
  const url = issuer + '/cdn-cgi/access/certs'
  const find = () => (cache?.url === url ? cache.keys.find((key) => key.kid === kid) : undefined)
  const age = cache?.url === url ? Date.now() - cache.fetched : Infinity
  const known = find()
  if (known && age < keyLife) return known
  // Access rotates its keys. Look again for an unknown one, at most once a minute.
  if (age >= keyRetry) {
    const response = await fetch(url, { signal: AbortSignal.timeout(5000) })
    const body: unknown = response.ok ? await response.json() : undefined
    if (!isObject(body) || !Array.isArray(body.keys))
      throw new HttpError(503, 'Cloudflare sign-in is unavailable. Try again shortly.')
    cache = { url, keys: body.keys.filter(isObject) as AccessKey[], fetched: Date.now() }
  }
  return find()
}

const bytes = (part: string) =>
  Uint8Array.from(atob(part.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
function decode(part: string) {
  const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes(part)))
  return isObject(value) ? value : {}
}

async function verifiedEmail(token: string, issuer: string, audience: string) {
  const parts = token.split('.')
  if (token.length > 8192 || parts.length !== 3) return
  let header, claims, signature
  try {
    header = decode(parts[0])
    claims = decode(parts[1])
    signature = bytes(parts[2])
  } catch {
    return
  }
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') return
  const now = Date.now() / 1000
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
  if (claims.iss !== issuer || !audiences.includes(audience)) return
  if (typeof claims.exp !== 'number' || claims.exp <= now) return
  if (typeof claims.nbf === 'number' && claims.nbf > now + clockSkew) return
  const jwk = await signingKey(issuer, header.kid)
  if (!jwk) return
  const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }
  const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e }, algorithm, false, [
    'verify',
  ])
  const signed = new TextEncoder().encode(parts[0] + '.' + parts[1])
  if (!(await crypto.subtle.verify(algorithm, key, signature, signed))) return
  // Service tokens have no email, so they can never become a member.
  return typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : undefined
}

// ACCESS_MEMBERS links a Cloudflare login to a member with another work email:
// "login@example.com=member@example.org", separated by commas.
function workEmail(env: Env, email: string) {
  for (const pair of (env.ACCESS_MEMBERS ?? '').split(',')) {
    const [login, member, extra] = pair.split('=').map((part) => part.trim().toLowerCase())
    if (login === email && member && extra === undefined) return member
  }
  return email
}

const page = (message: string, status: number) =>
  new Response(message + '\n', {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })

export async function accessLogin(request: Request, env: Env) {
  const config = settings(env)
  const url = new URL(request.url)
  if (!config || url.origin !== config.origin) return page('Not found', 404)
  if (request.method !== 'GET') return page('Use GET.', 405)
  const token = request.headers.get('Cf-Access-Jwt-Assertion')
  const email = token ? await verifiedEmail(token, config.issuer, config.audience) : undefined
  if (!email) return page('Cloudflare did not confirm this sign-in. Close this page and try again.', 401)
  const state = await readWorkspace(env)
  const work = workEmail(env, email)
  const member = state?.workspace.members.find((row) => row.active && row.email.trim().toLowerCase() === work)
  if (!state || !member)
    return page('No active CRM member uses this Cloudflare login. Ask an administrator for access.', 403)
  // Only an app connection may be resumed, and only on this origin.
  const wanted = url.searchParams.get('return') ?? ''
  const hash = wanted.startsWith('#mcp-authorize?') && wanted.length <= 4000 ? wanted : ''
  return new Response(null, {
    status: 302,
    headers: {
      Location: new URL('/' + hash, config.origin).href,
      'Set-Cookie': await startSession(request, env, state, member),
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    },
  })
}
