import { directAccount } from './direct-social'
import { isDirect } from '../src/providers'
import { providerFields, type Provider } from '../src/providers'
import { type AuthContext, type Env, readWorkspace } from './platform'
import { HttpError, digest, json, newToken, readJsonObject } from './http'
import { googleTokens, urlSafe } from './gmail'

type Secrets = Env & { CREDENTIALS_KEY?: string }
type Row = { name: string; iv: string; ciphertext: string }
const bytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
const encoded = (b: Uint8Array) => btoa(String.fromCharCode(...b))
const text = new TextEncoder()
const callback = '/api/providers/google/callback'
const hostEnvironments = new WeakMap<Secrets, Secrets>()
export const aiFields = {
  refuseless: ['REFUSELESS_API_KEY', 'REFUSELESS_MODEL'],
  openrouter: ['OPENROUTER_API_KEY', 'OPENROUTER_MODEL'],
  cheaperinference: ['CHEAPERINFERENCE_API_KEY', 'CHEAPERINFERENCE_MODEL'],
} as const
const fields = new Set<string>([
  ...Object.values(providerFields).flat(),
  ...Object.values(aiFields).flat(),
  'GMAIL_REFRESH_TOKEN',
])
async function key(env: Secrets) {
  if (!env.CREDENTIALS_KEY || env.CREDENTIALS_KEY.length < 32)
    throw new HttpError(
      503,
      'Set CREDENTIALS_KEY to a random secret of at least 32 characters on your server.',
    )
  const secret = await crypto.subtle.digest('SHA-256', text.encode(env.CREDENTIALS_KEY))
  return crypto.subtle.importKey('raw', secret, 'AES-GCM', false, ['encrypt', 'decrypt'])
}
export async function encryptCredential(env: Secrets, name: string, value: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: text.encode(name) },
    await key(env),
    text.encode(value),
  )
  return { name, iv: encoded(iv), ciphertext: encoded(new Uint8Array(data)) }
}
export async function seal(
  env: Secrets,
  name: string,
  value: string,
  condition?: { sql: string; params: (string | number)[] },
) {
  const row = await encryptCredential(env, name, value)
  return env.DB.prepare(
    'INSERT OR REPLACE INTO provider_credentials (name,iv,ciphertext) SELECT ?,?,?' +
      (condition ? ' WHERE ' + condition.sql : ''),
  ).bind(name, row.iv, row.ciphertext, ...(condition?.params ?? []))
}
async function decrypt(aes: CryptoKey, row: Row) {
  const value = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bytes(row.iv), additionalData: text.encode(row.name) },
    aes,
    bytes(row.ciphertext),
  )
  return new TextDecoder().decode(value)
}

export async function decryptCredential(env: Secrets, row: Row) {
  return decrypt(await key(env), row)
}

export async function readSecret(env: Secrets, name: string) {
  const row = await env.DB.prepare('SELECT * FROM provider_credentials WHERE name=?').bind(name).first<Row>()
  return row ? decrypt(await key(env), row) : null
}

export async function withCredentials(env: Secrets): Promise<Secrets> {
  if (!env.CREDENTIALS_KEY) return env
  const records = await env.DB.prepare("SELECT * FROM provider_credentials WHERE name NOT GLOB 'cal-*'").all<Row>()
  if (!records.results.length) return env
  const aes = await key(env)
  const result = { ...env }
  for (const row of records.results) {
    if (!fields.has(row.name)) continue
    Object.assign(result, { [row.name]: await decrypt(aes, row) })
  }
  hostEnvironments.set(result, env)
  return result
}

export function hostAiKey(env: Secrets, field: (typeof aiFields)[keyof typeof aiFields][0]) {
  return (hostEnvironments.get(env) ?? env)[field]
}
export async function credentialsRoute(request: Request, env: Secrets, auth: AuthContext) {
  if (auth.member.role !== 'admin') throw new HttpError(403, 'Administrator access required.')
  const url = new URL(request.url)
  if (request.method === 'GET' && url.pathname === '/api/providers/status') {
    const records = await env.DB.prepare("SELECT name FROM provider_credentials WHERE name NOT GLOB 'cal-*'").all<{ name: string }>()
    return json({
      editable: (env.CREDENTIALS_KEY?.length ?? 0) >= 32,
      stored: records.results.map((r) => r.name),
      binding: Boolean(env.EMAIL),
      oauth: Boolean(env.GMAIL_REFRESH_TOKEN),
      client: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
    })
  }
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST.')
  const input = await readJsonObject(request)
  if (url.pathname === '/api/providers/google/connect') {
    await key(env)
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET)
      throw new HttpError(400, 'Add your Google OAuth client first.')
    const state = newToken(),
      verifier = newToken()
    const challenge = urlSafe(
      encoded(new Uint8Array(await crypto.subtle.digest('SHA-256', text.encode(verifier)))),
    )
    await env.DB.prepare('DELETE FROM oauth_requests WHERE expires_at <= ? OR session_hash=?')
      .bind(Date.now(), auth.sessionHash)
      .run()
    await env.DB.prepare('INSERT INTO oauth_requests VALUES (?,?,?,?)')
      .bind(await digest(state), auth.sessionHash, Date.now() + 600000, verifier)
      .run()
    const params = new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      redirect_uri: url.origin + callback,
      scope: 'https://www.googleapis.com/auth/gmail.send',
      response_type: 'code',
      access_type: 'offline',
      prompt: 'consent',
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    })
    const secure = url.protocol === 'https:' ? '; Secure' : ''
    return json({ url: 'https://accounts.google.com/o/oauth2/v2/auth?' + params }, 200, {
      'Set-Cookie': 'em_oauth=' + state + '; HttpOnly; SameSite=Lax; Max-Age=600; Path=' + callback + secure,
    })
  }
  if (
    url.pathname !== '/api/providers/configure' ||
    typeof input.provider !== 'string' ||
    !Object.hasOwn(providerFields, input.provider)
  )
    throw new HttpError(400, 'Unknown provider.')
  const provider = input.provider as Provider
  if (isDirect(provider) && input.remove !== true) {
    const token = input[providerFields[provider][0]]
    if (typeof token !== 'string' || !token.trim() || token.length > 2048 || /[\r\n]/.test(token))
      throw new HttpError(400, 'Enter the access token.')
    try {
      await directAccount(provider, token.trim())
    } catch {
      throw new HttpError(
        400,
        'Could not verify this profile. Check the account type, permissions and token expiry. Nothing was saved.',
      )
    }
  }
  const actions: D1PreparedStatement[] = []
  for (const name of providerFields[provider]) {
    if (input.remove === true || (provider === 'cloudflare' && env.EMAIL && name !== 'EMAIL_FROM'))
      actions.push(env.DB.prepare('DELETE FROM provider_credentials WHERE name=?').bind(name))
    else {
      const value = input[name]
      if (typeof value !== 'string' || !value.trim() || value.length > 2048 || /[\r\n]/.test(value))
        throw new HttpError(400, 'Check ' + name + '.')
      actions.push(await seal(env, name, value.trim()))
    }
  }
  if (provider === 'google')
    actions.push(
      env.DB.prepare("DELETE FROM provider_credentials WHERE name='GMAIL_REFRESH_TOKEN'"),
      env.DB.prepare('DELETE FROM oauth_requests'),
    )
  await env.DB.batch(actions)
  return json({ ok: true })
}
export async function oauthCallback(request: Request, env: Secrets) {
  const url = new URL(request.url)
  const state = url.searchParams.get('state')
  const code = url.searchParams.get('code')
  const cookie = request.headers
    .get('cookie')
    ?.split(';')
    .map((x) => x.trim())
    .find((x) => x.startsWith('em_oauth='))
  if (!state || cookie !== 'em_oauth=' + state || !code || !env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET)
    return json({ error: 'Google sign-in was canceled or expired.' }, 400)
  const row = await env.DB.prepare(
    'DELETE FROM oauth_requests WHERE state_hash=? AND expires_at>? RETURNING verifier,session_hash',
  )
    .bind(await digest(state), Date.now())
    .first<{ verifier: string; session_hash: string }>()
  if (!row) return json({ error: 'Sign-in expired.' }, 403)
  const session = await env.DB.prepare(
    'SELECT member_id FROM member_sessions WHERE token_hash=? AND revoked_at IS NULL AND expires_at>?',
  )
    .bind(row.session_hash, new Date().toISOString())
    .first<{ member_id: string }>()
  const member = (await readWorkspace(env))?.workspace.members.find((m) => m.id === session?.member_id)
  if (!member?.active || member.role !== 'admin')
    return json({ error: 'Administrator sign-in expired.' }, 403)
  const token = await googleTokens({
    code,
    grant_type: 'authorization_code',
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
    redirect_uri: url.origin + callback,
    code_verifier: row.verifier,
  }).catch(() => null)
  if (!token?.refresh_token) return Response.redirect(url.origin + '/?gmail=failed#Settings', 303)
  await (await seal(env, 'GMAIL_REFRESH_TOKEN', token.refresh_token)).run()
  return Response.redirect(url.origin + '/?gmail=connected#Settings', 303)
}
