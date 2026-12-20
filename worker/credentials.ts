import * as Contracts from '../src/contracts'
import { Effect, Result } from 'effect'
import * as Fx from './effects'
import { directAccount } from './direct-social'
import { isDirect } from '../src/providers'
import { providerFields, type Provider } from '../src/providers'
import { type AuthContext, type Env, loadWorkspace } from './platform'
import { HttpError, digest, json, reply, newToken, readJsonObject } from './http'
import { googleTokens, urlSafe } from './gmail'

type Secrets = Env & { CREDENTIALS_KEY?: string }
type Row = { name: string; iv: string; ciphertext: string }
const bytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
const encoded = (b: Uint8Array) => btoa(String.fromCharCode(...b))
const text = new TextEncoder()
const callback = '/api/providers/google/callback'
export const aiFields = {
  openrouter: ['OPENROUTER_API_KEY', 'OPENROUTER_MODEL'],
  cheaperinference: ['CHEAPERINFERENCE_API_KEY', 'CHEAPERINFERENCE_MODEL'],
} as const
const fields = new Set<string>([
  ...Object.values(providerFields).flat(),
  ...Object.values(aiFields).flat(),
  'GMAIL_REFRESH_TOKEN',
])
function key(env: Pick<Secrets, 'CREDENTIALS_KEY'>) {
  return Effect.gen(function* () {
    if (!env.CREDENTIALS_KEY || env.CREDENTIALS_KEY.length < 32)
      return yield* new HttpError(
        503,
        'Set CREDENTIALS_KEY to a random secret of at least 32 characters on your server.',
      )
    const secret = yield* Fx.wait(crypto.subtle.digest('SHA-256', text.encode(env.CREDENTIALS_KEY)))
    return yield* Fx.wait(crypto.subtle.importKey('raw', secret, 'AES-GCM', false, ['encrypt', 'decrypt']))
  })
}
export function seal(env: Secrets, name: string, value: string) {
  return Effect.gen(function* () {
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const data = yield* Fx.wait(
      crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: text.encode(name) },
        yield* key(env),
        text.encode(value),
      ),
    )
    return env.DB.prepare(
      'INSERT OR REPLACE INTO provider_credentials (name,iv,ciphertext) VALUES(?,?,?)',
    ).bind(name, encoded(iv), encoded(new Uint8Array(data)))
  })
}
function decrypt(aes: CryptoKey, row: Row) {
  return Effect.gen(function* () {
    const value = yield* Fx.wait(
      crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: bytes(row.iv), additionalData: text.encode(row.name) },
        aes,
        bytes(row.ciphertext),
      ),
    )
    return new TextDecoder().decode(value)
  })
}

/** Offline cutover preflight: authenticate every sealed row using the same
 * key derivation and associated data as the Worker. Never return plaintext. */
export const verifyCredentialKey = Effect.fn('Credentials.verify')(function* (
  secret: string | undefined,
  rows: Iterable<Row>,
) {
  const aes = yield* key({ CREDENTIALS_KEY: secret })
  for (const row of rows) yield* decrypt(aes, row)
})

export function readSecret(env: Secrets, name: string) {
  return Effect.gen(function* () {
    const row = yield* Fx.query(() =>
      env.DB.prepare('SELECT * FROM provider_credentials WHERE name=?').bind(name).first<Row>(),
    )
    return row ? yield* decrypt(yield* key(env), row) : null
  })
}

export function withCredentials(env: Secrets): Effect.Effect<Secrets, Fx.RequestError> {
  return Effect.gen(function* () {
    if (!env.CREDENTIALS_KEY) return env
    const records = yield* Fx.query(() => env.DB.prepare('SELECT * FROM provider_credentials').all<Row>())
    if (!records.results.length) return env
    const aes = yield* key(env)
    const result = { ...env }
    for (const row of records.results) {
      if (!fields.has(row.name)) continue
      Object.assign(result, { [row.name]: yield* decrypt(aes, row) })
    }
    return result
  })
}
export function credentialsRoute(request: Request, env: Secrets, auth: AuthContext) {
  return Effect.gen(function* () {
    if (auth.member.role !== 'admin') return yield* new HttpError(403, 'Administrator access required.')
    const url = new URL(request.url)
    if (request.method === 'GET' && url.pathname === '/api/providers/status') {
      const records = yield* Fx.query(() =>
        env.DB.prepare('SELECT name FROM provider_credentials').all<{ name: string }>(),
      )
      return yield* reply(Contracts.StorageStatus, {
        editable: (env.CREDENTIALS_KEY?.length ?? 0) >= 32,
        stored: records.results.map((r) => r.name),
        binding: Boolean(env.EMAIL),
        oauth: Boolean(env.GMAIL_REFRESH_TOKEN),
        client: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
      })
    }
    if (request.method !== 'POST') return yield* new HttpError(405, 'Use POST.')
    const input = yield* Fx.wait(readJsonObject(request))
    if (url.pathname === '/api/providers/google/connect') {
      yield* key(env)
      if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET)
        return yield* new HttpError(400, 'Add your Google OAuth client first.')
      const state = newToken(),
        verifier = newToken()
      const challenge = urlSafe(
        encoded(new Uint8Array(yield* Fx.wait(crypto.subtle.digest('SHA-256', text.encode(verifier))))),
      )
      yield* Fx.query(() =>
        env.DB.prepare('DELETE FROM oauth_requests WHERE expires_at <= ? OR session_hash=?')
          .bind(Date.now(), auth.sessionHash)
          .run(),
      )
      const stateHash = yield* Fx.wait(digest(state))
      yield* Fx.query(() =>
        env.DB.prepare('INSERT INTO oauth_requests VALUES (?,?,?,?)')
          .bind(stateHash, auth.sessionHash, Date.now() + 600000, verifier)
          .run(),
      )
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
      return yield* reply(
        Contracts.UrlResult,
        { url: 'https://accounts.google.com/o/oauth2/v2/auth?' + params },
        200,
        {
          'Set-Cookie':
            'em_oauth=' + state + '; HttpOnly; SameSite=Lax; Max-Age=600; Path=' + callback + secure,
        },
      )
    }
    if (
      url.pathname !== '/api/providers/configure' ||
      typeof input.provider !== 'string' ||
      !Object.hasOwn(providerFields, input.provider)
    )
      return yield* new HttpError(400, 'Unknown provider.')
    const provider = input.provider as Provider
    if (isDirect(provider) && input.remove !== true) {
      const token = input[providerFields[provider][0]]
      if (typeof token !== 'string' || !token.trim() || token.length > 2048 || /[\r\n]/.test(token))
        return yield* new HttpError(400, 'Enter the access token.')
      const verificationResult = yield* Effect.result(Fx.wait(directAccount(provider, token.trim())))
      if (Result.isFailure(verificationResult)) {
        return yield* new HttpError(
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
          return yield* new HttpError(400, 'Check ' + name + '.')
        actions.push(yield* seal(env, name, value.trim()))
      }
    }
    if (provider === 'google')
      actions.push(
        env.DB.prepare("DELETE FROM provider_credentials WHERE name='GMAIL_REFRESH_TOKEN'"),
        env.DB.prepare('DELETE FROM oauth_requests'),
      )
    yield* Fx.query(() => env.DB.batch(actions))
    return yield* reply(Contracts.Ok, { ok: true })
  })
}
export function oauthCallback(request: Request, env: Secrets) {
  return Effect.gen(function* () {
    const url = new URL(request.url)
    const state = url.searchParams.get('state')
    const code = url.searchParams.get('code')
    const cookie = request.headers
      .get('cookie')
      ?.split(';')
      .map((x) => x.trim())
      .find((x) => x.startsWith('em_oauth='))
    if (
      !state ||
      cookie !== 'em_oauth=' + state ||
      !code ||
      !env.GOOGLE_CLIENT_ID ||
      !env.GOOGLE_CLIENT_SECRET
    )
      return json({ error: 'Google sign-in was canceled or expired.' }, 400)
    const stateHash = yield* Fx.wait(digest(state))
    const row = yield* Fx.query(() =>
      env.DB.prepare(
        'DELETE FROM oauth_requests WHERE state_hash=? AND expires_at>? RETURNING verifier,session_hash',
      )
        .bind(stateHash, Date.now())
        .first<{ verifier: string; session_hash: string }>(),
    )
    if (!row) return json({ error: 'Sign-in expired.' }, 403)
    const session = yield* Fx.query(() =>
      env.DB.prepare(
        'SELECT member_id FROM member_sessions WHERE token_hash=? AND revoked_at IS NULL AND expires_at>?',
      )
        .bind(row.session_hash, new Date().toISOString())
        .first<{ member_id: string }>(),
    )
    const member = (yield* loadWorkspace().pipe(
      Effect.provideService(Fx.Bindings, env),
    ))?.workspace.members.find((m) => m.id === session?.member_id)
    if (!member?.active || member.role !== 'admin')
      return json({ error: 'Administrator sign-in expired.' }, 403)
    const token = yield* Fx.wait(
      googleTokens({
        code,
        grant_type: 'authorization_code',
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: url.origin + callback,
        code_verifier: row.verifier,
      }).catch(() => null),
    )
    if (!token?.refresh_token) return Response.redirect(url.origin + '/?gmail=failed#Settings', 303)
    yield* Fx.wait((yield* seal(env, 'GMAIL_REFRESH_TOKEN', token.refresh_token)).run())
    return Response.redirect(url.origin + '/?gmail=connected#Settings', 303)
  })
}
