import { authenticateSession, checkAttempts } from './auth'
import { digest, HttpError, isObject, json, newToken, readBody, readJsonObject, requiredText } from './http'
import { readWorkspace, type AuthContext, type Env } from './platform'

// OAuth 2.1 for agents: authorization code with PKCE, public clients and rotating refresh tokens.
// The agent then acts as the person who approved it, with that person's current access.
const accessPrefix = 'exa_at_'
const refreshPrefix = 'exa_rt_'
const accessLife = 3600_000
const refreshLife = 30 * 86400_000
const codeLife = 5 * 60_000
const maxUnusedClients = 2000

export const isAgentToken = (token: string) =>
  token.startsWith(accessPrefix) || token.startsWith(refreshPrefix)
const loopback = (host: string) => ['localhost', '127.0.0.1', '[::1]'].includes(host)

class OAuthError extends HttpError {
  constructor(
    readonly code: string,
    message: string,
    status = 400,
  ) {
    super(status, message)
  }
}

export function challengeHeader(origin: string) {
  return `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`
}

// Desktop apps return through a loopback address or their own scheme. Never allow schemes that run in the page.
function redirectAddress(value: unknown) {
  const url = typeof value === 'string' && value.length <= 1000 ? URL.parse(value) : null
  if (
    !url ||
    url.hash ||
    url.username ||
    url.password ||
    /^(javascript|data|vbscript|file|blob|about|view-source|ws|wss|ftp):$/.test(url.protocol) ||
    (url.protocol === 'http:' && !loopback(url.hostname)) ||
    (!/^https?:$/.test(url.protocol) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(value as string))
  )
    throw new OAuthError('invalid_redirect_uri', 'Use an HTTPS, loopback or app-specific redirect address.')
  return value as string
}
function redirectMatches(saved: string, given: string) {
  if (saved === given) return true
  const [a, b] = [URL.parse(saved), URL.parse(given)]
  if (!a || !b || a.protocol !== 'http:' || !loopback(a.hostname)) return false
  // Desktop apps listen on any free loopback port (RFC 8252).
  a.port = b.port
  return a.href === b.href
}

async function register(request: Request, env: Env) {
  await checkAttempts(env, request, 'oauth-register')
  const input = await readJsonObject(request, 16_384)
  const redirects = input.redirect_uris
  if (!Array.isArray(redirects) || !redirects.length || redirects.length > 10)
    throw new OAuthError('invalid_redirect_uri', 'Register 1 to 10 redirect addresses.')
  redirects.forEach(redirectAddress)
  if (input.token_endpoint_auth_method !== undefined && input.token_endpoint_auth_method !== 'none')
    throw new OAuthError('invalid_client_metadata', 'Use a public client with PKCE.')
  const name =
    (typeof input.client_name === 'string' ? input.client_name : '')
      .replace(/[\p{C}\p{Z}]+/gu, ' ')
      .trim()
      .slice(0, 80) || 'Unnamed app'
  const id = crypto.randomUUID()
  const now = Date.now()
  // Registration is open, so keep the newest unused apps only. Connected apps always stay.
  const unused = 'id NOT IN (SELECT client_id FROM agent_grants)'
  await env.DB.batch([
    env.DB.prepare('INSERT INTO agent_clients(id,name,redirects,created_at) VALUES(?,?,?,?)').bind(
      id,
      name,
      JSON.stringify(redirects),
      now,
    ),
    env.DB.prepare(
      `DELETE FROM agent_clients WHERE ${unused} AND id NOT IN (
        SELECT id FROM agent_clients WHERE ${unused} ORDER BY created_at DESC,id LIMIT ?)`,
    ).bind(maxUnusedClients),
  ])
  return json(
    {
      client_id: id,
      client_id_issued_at: Math.floor(now / 1000),
      client_name: name,
      redirect_uris: redirects,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
    201,
  )
}

async function authorization(env: Env, origin: string, input: Record<string, unknown>) {
  const client = await env.DB.prepare('SELECT * FROM agent_clients WHERE id=?')
    .bind(requiredText(input.client_id, 'app', 100))
    .first<{ id: string; name: string; redirects: string }>()
  if (!client) throw new HttpError(404, 'This app is not registered here. Start again from the app.')
  const redirect = redirectAddress(input.redirect_uri)
  if (!(JSON.parse(client.redirects) as string[]).some((r) => redirectMatches(r, redirect)))
    throw new HttpError(400, 'This return address does not belong to the app. Start again from the app.')
  if (input.response_type !== 'code' || input.code_challenge_method !== 'S256')
    throw new HttpError(400, 'This app uses an unsupported sign-in method.')
  const challenge = input.code_challenge
  if (typeof challenge !== 'string' || !/^[\w-]{43}$/.test(challenge))
    throw new HttpError(400, 'This app sent an incomplete sign-in request.')
  if (!resourceOk(input.resource, origin)) throw new HttpError(400, 'This app asked for a different server.')
  const state = input.state
  if (state !== undefined && (typeof state !== 'string' || state.length > 2000))
    throw new HttpError(400, 'This app sent an incomplete sign-in request.')
  return { client, redirect, challenge, state }
}
const resourceOk = (value: unknown, origin: string) =>
  value === undefined || value === null || [origin + '/mcp', origin, origin + '/'].includes(String(value))

export async function oauthRoute(request: Request, env: Env, auth: AuthContext) {
  const url = new URL(request.url)
  const { member } = auth
  if (url.pathname === '/api/oauth/request') {
    if (request.method !== 'GET') throw new HttpError(405, 'Use GET.')
    const { client, redirect } = await authorization(env, url.origin, Object.fromEntries(url.searchParams))
    const target = new URL(redirect)
    return json({
      app: client.name,
      returnsTo: /^https?:$/.test(target.protocol)
        ? loopback(target.hostname)
          ? 'an app on this computer'
          : target.host
        : target.protocol + '//',
      member: { name: member.name, email: member.email, role: member.role },
      company: auth.state.workspace.company,
    })
  }
  if (url.pathname === '/api/oauth/approve') {
    if (request.method !== 'POST') throw new HttpError(405, 'Use POST.')
    const input = await readJsonObject(request, 16_384)
    if (!isObject(input.request) || typeof input.allow !== 'boolean')
      throw new HttpError(400, 'Choose whether to allow this app.')
    const { client, redirect, challenge, state } = await authorization(env, url.origin, input.request)
    const back = new URL(redirect)
    if (input.allow) {
      const code = newToken()
      await env.DB.batch([
        env.DB.prepare('DELETE FROM agent_codes WHERE expires_at<=?').bind(Date.now()),
        env.DB.prepare('INSERT INTO agent_codes VALUES(?,?,?,?,?,?,?)').bind(
          await digest(code),
          client.id,
          member.id,
          auth.sessionHash,
          redirect,
          challenge,
          Date.now() + codeLife,
        ),
      ])
      back.searchParams.set('code', code)
    } else back.searchParams.set('error', 'access_denied')
    if (state !== undefined) back.searchParams.set('state', state)
    back.searchParams.set('iss', url.origin)
    return json({ redirect: back.href })
  }
  if (url.pathname !== '/api/oauth/connections') throw new HttpError(404, 'Endpoint not found.')
  if (request.method === 'GET') {
    const { results } = await env.DB.prepare(
      `SELECT g.id,c.name,g.created_at AS createdAt,g.last_used AS lastUsed FROM agent_grants g
       JOIN agent_clients c ON c.id=g.client_id
       JOIN member_sessions s ON s.token_hash=g.refresh_hash AND s.revoked_at IS NULL AND s.expires_at>?
       WHERE g.member_id=? ORDER BY g.created_at DESC`,
    )
      .bind(new Date().toISOString(), member.id)
      .all()
    return json({ connections: results })
  }
  if (request.method !== 'POST') throw new HttpError(405, 'Use GET or POST.')
  const input = await readJsonObject(request, 1024)
  if (input.action !== 'disconnect') throw new HttpError(400, 'Choose a connection to disconnect.')
  const id = requiredText(input.id, 'connection', 100)
  if (!(await disconnect(env, 'id=? AND member_id=?', [id, member.id])))
    throw new HttpError(404, 'Connection not found.')
  return json({ ok: true })
}

async function disconnect(env: Env, where: string, params: string[]) {
  const [, removed] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE member_sessions SET revoked_at=? WHERE revoked_at IS NULL AND token_hash IN (
        SELECT access_hash FROM agent_grants WHERE ${where} UNION ALL SELECT refresh_hash FROM agent_grants WHERE ${where})`,
    ).bind(new Date().toISOString(), ...params, ...params),
    env.DB.prepare('DELETE FROM agent_grants WHERE ' + where).bind(...params),
  ])
  return removed.meta.changes > 0
}

async function pkce(verifier: string) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
  return btoa(String.fromCharCode(...hash))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}
const badGrant = () => new OAuthError('invalid_grant', 'This sign-in expired. Connect the app again.')

async function issue(env: Env, memberId: string, live: { sql: string; params: string[] }) {
  const state = await readWorkspace(env)
  const member = state?.workspace.members.find((m) => m.id === memberId && m.active)
  if (!member) throw badGrant()
  const [access, refresh] = [accessPrefix + newToken(), refreshPrefix + newToken()]
  const [accessHash, refreshHash] = [await digest(access), await digest(refresh)]
  const now = Date.now()
  // The sign-in being exchanged must still be live when its successor is written.
  const session = (hash: string, life: number) =>
    env.DB.prepare(
      `INSERT INTO member_sessions(token_hash,member_id,member_email,created_at,expires_at) SELECT ?,?,?,?,? WHERE ${live.sql}`,
    ).bind(
      hash,
      member.id,
      member.email.trim().toLowerCase(),
      new Date(now).toISOString(),
      new Date(now + life).toISOString(),
      ...live.params,
    )
  return {
    accessHash,
    refreshHash,
    writes: [session(accessHash, accessLife), session(refreshHash, refreshLife)],
    body: {
      access_token: access,
      token_type: 'Bearer',
      expires_in: accessLife / 1000,
      refresh_token: refresh,
      scope: 'crm',
    },
  }
}
const liveSession = (hash: string) => ({
  sql: 'EXISTS(SELECT 1 FROM member_sessions WHERE token_hash=? AND revoked_at IS NULL AND expires_at>?)',
  params: [hash, new Date().toISOString()],
})

async function form(request: Request) {
  if (
    request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase() !==
    'application/x-www-form-urlencoded'
  )
    throw new OAuthError('invalid_request', 'Send a form-encoded request.')
  return new URLSearchParams(new TextDecoder().decode(await readBody(request, 16_384)))
}

async function token(request: Request, env: Env, origin: string) {
  const input = await form(request)
  const clientId = input.get('client_id') ?? ''
  if (!resourceOk(input.get('resource'), origin))
    throw new OAuthError('invalid_target', 'This server only issues tokens for its own MCP endpoint.')
  const now = Date.now()
  if (input.get('grant_type') === 'authorization_code') {
    // Deleting first makes every code single use, even when two requests race.
    const row = await env.DB.prepare('DELETE FROM agent_codes WHERE code_hash=? RETURNING *')
      .bind(await digest(input.get('code') ?? ''))
      .first<{
        client_id: string
        member_id: string
        session_hash: string
        redirect: string
        challenge: string
        expires_at: number
      }>()
    const verifier = input.get('code_verifier') ?? ''
    if (
      !row ||
      row.expires_at <= now ||
      row.client_id !== clientId ||
      row.redirect !== input.get('redirect_uri') ||
      !/^[\w.~-]{43,128}$/.test(verifier) ||
      (await pkce(verifier)) !== row.challenge
    )
      throw badGrant()
    const live = liveSession(row.session_hash)
    const next = await issue(env, row.member_id, live)
    const [saved] = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO agent_grants(id,client_id,member_id,access_hash,refresh_hash,rotated_at,created_at) SELECT ?,?,?,?,?,?,? WHERE ${live.sql}`,
      ).bind(
        crypto.randomUUID(),
        clientId,
        row.member_id,
        next.accessHash,
        next.refreshHash,
        now,
        now,
        ...live.params,
      ),
      ...next.writes,
    ])
    if (!saved.meta.changes) throw badGrant()
    return json(next.body)
  }
  if (input.get('grant_type') !== 'refresh_token')
    throw new OAuthError('unsupported_grant_type', 'Use an authorization code or refresh token.')
  const old = await digest(input.get('refresh_token') ?? '')
  const row = await env.DB.prepare('SELECT * FROM agent_grants WHERE refresh_hash=? AND client_id=?')
    .bind(old, clientId)
    .first<{ id: string; member_id: string; access_hash: string }>()
  if (!row) {
    // A refresh token used again long after rotation was probably copied. Close the whole connection.
    await disconnect(env, 'previous_hash=? AND rotated_at<' + (now - 60_000), [old])
    throw badGrant()
  }
  const live = liveSession(old)
  const next = await issue(env, row.member_id, live)
  const swapped = { sql: 'EXISTS(SELECT 1 FROM agent_grants WHERE id=? AND refresh_hash=?)' }
  const [saved] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE agent_grants SET access_hash=?,refresh_hash=?,previous_hash=?,rotated_at=? WHERE id=? AND refresh_hash=? AND ${live.sql}`,
    ).bind(next.accessHash, next.refreshHash, old, now, row.id, old, ...live.params),
    ...next.writes,
    env.DB.prepare(
      `UPDATE member_sessions SET revoked_at=? WHERE token_hash IN (?,?) AND revoked_at IS NULL AND ${swapped.sql}`,
    ).bind(new Date(now).toISOString(), old, row.access_hash, row.id, next.refreshHash),
    // The loser of a race wrote sessions for a grant it did not win. Nobody receives those tokens.
    env.DB.prepare(`DELETE FROM member_sessions WHERE token_hash IN (?,?) AND NOT ${swapped.sql}`).bind(
      next.accessHash,
      next.refreshHash,
      row.id,
      next.refreshHash,
    ),
  ])
  if (!saved.meta.changes) throw badGrant()
  return json(next.body)
}

export async function publicOAuth(request: Request, env: Env): Promise<Response | null> {
  const { pathname, origin } = new URL(request.url)
  if (request.method === 'GET') {
    if (/^\/\.well-known\/oauth-protected-resource(\/mcp)?$/.test(pathname))
      return json({
        resource: origin + '/mcp',
        authorization_servers: [origin],
        scopes_supported: ['crm'],
        bearer_methods_supported: ['header'],
      })
    if (pathname === '/.well-known/oauth-authorization-server')
      return json({
        issuer: origin,
        authorization_endpoint: origin + '/connect.html',
        token_endpoint: origin + '/oauth/token',
        registration_endpoint: origin + '/oauth/register',
        revocation_endpoint: origin + '/oauth/revoke',
        scopes_supported: ['crm'],
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        token_endpoint_auth_methods_supported: ['none'],
        revocation_endpoint_auth_methods_supported: ['none'],
        code_challenge_methods_supported: ['S256'],
        authorization_response_iss_parameter_supported: true,
      })
  }
  if (!pathname.startsWith('/oauth/')) return null
  if (request.method !== 'POST') return json({ error: 'invalid_request' }, 405, { Allow: 'POST' })
  try {
    if (pathname === '/oauth/register') return await register(request, env)
    if (pathname === '/oauth/token') return await token(request, env, origin)
    if (pathname === '/oauth/revoke') {
      const hash = await digest((await form(request)).get('token') ?? '')
      await disconnect(env, '(access_hash=? OR refresh_hash=?)', [hash, hash])
      return json({})
    }
  } catch (error) {
    if (!(error instanceof HttpError)) throw error
    return json(
      {
        error: error instanceof OAuthError ? error.code : 'invalid_request',
        error_description: error.message,
      },
      error.status,
    )
  }
  return json({ error: 'invalid_request' }, 404)
}

export async function identifyAgent(env: Env, token: string): Promise<AuthContext | null> {
  const hash = await digest(token)
  const now = Date.now()
  // Only a connection's access token works here, never its refresh token or a browser session.
  const row = await env.DB.prepare('SELECT id,last_used FROM agent_grants WHERE access_hash=?')
    .bind(hash)
    .first<{ id: string; last_used: number | null }>()
  if (!row) return null
  const auth = await authenticateSession(env, hash).catch((error) => {
    if (error instanceof HttpError && error.status === 401) return null
    throw error
  })
  if (!auth) return null
  if ((row.last_used ?? 0) < now - 60_000)
    await env.DB.prepare('UPDATE agent_grants SET last_used=? WHERE id=?').bind(now, row.id).run()
  return { ...auth, agent: true }
}

export async function pruneAgents(env: Env) {
  const now = new Date().toISOString()
  await env.DB.batch([
    env.DB.prepare('DELETE FROM agent_codes WHERE expires_at<=?').bind(Date.now()),
    env.DB.prepare(
      'DELETE FROM agent_grants WHERE NOT EXISTS(SELECT 1 FROM member_sessions WHERE token_hash=agent_grants.refresh_hash AND revoked_at IS NULL AND expires_at>?)',
    ).bind(now),
  ])
}
