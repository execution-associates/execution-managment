import {
  consentTools,
  oauthScopes,
  scopeTools,
  type OAuthConnection,
  type OAuthReview,
  type OAuthScope,
} from '../src/mcp-oauth'
import type { PersonalTool } from '../src/mcp-policy'
import { checkAttempts, requireAdmin } from './auth'
import { digest, HttpError, isObject, json, newToken, readBody, readJsonObject } from './http'
import { accessPrefix } from './mcp-oauth-token'
import { currentSession, memberGrants } from './member-mcp'
import { requireWorkspace, type AuthContext, type Env } from './platform'

// OAuth 2.1 for personal MCP: public clients, authorization code with S256 PKCE, rotating refresh tokens.
// A connection holds a subset of the member's personal tools. It is never a browser session.
const refreshPrefix = 'exa_mcp_rt_'
const minute = 60_000
const day = 24 * 60 * minute
const codeLife = 2 * minute
const accessLife = 30 * minute
const refreshLife = 30 * day
const connectionLife = 90 * day
const retryWindow = 30_000
const maxIdleClients = 1000
const at = (time: number) => new Date(time).toISOString()

type OAuthEnv = Env & { MCP_OAUTH_REDIRECTS?: string }

class OAuthError extends HttpError {
  constructor(
    readonly code: string,
    message: string,
    status = 400,
  ) {
    super(status, message)
  }
}
const badGrant = () => new OAuthError('invalid_grant', 'This connection has ended. Connect the app again.')
const badRequest = (message: string) => new OAuthError('invalid_request', message)

// Registration is open to any caller, so only return addresses on this list can ever receive a code.
const trustedRedirects = [
  'https://claude.ai/api/mcp/auth_callback',
  'https://chatgpt.com/connector_platform_oauth_redirect',
  'https://vscode.dev/redirect',
]
const chatgptRedirect = /^https:\/\/chatgpt\.com\/connector\/oauth\/[\w-]{1,128}$/
const isLoopback = (url: URL) =>
  url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)

function trustedRedirect(value: unknown, env: OAuthEnv): value is string {
  if (typeof value !== 'string' || value.length > 1000) return false
  const url = URL.parse(value)
  // Reject anything the URL parser had to rewrite, such as tabs, backslashes or dot segments.
  if (!url || (url.href !== value && url.href !== value + '/')) return false
  if (url.hash || value.includes('#') || url.username || url.password) return false
  if (isLoopback(url)) return true
  if (url.protocol !== 'https:') return false
  const added = env.MCP_OAUTH_REDIRECTS?.split(/[\s,]+/) ?? []
  return trustedRedirects.includes(value) || chatgptRedirect.test(value) || added.includes(value)
}

// Exact, apart from the port of a loopback address, which desktop apps pick at run time (RFC 8252, 7.3).
function sameRedirect(registered: string, given: string) {
  if (registered === given) return true
  const [a, b] = [new URL(registered), new URL(given)]
  if (!isLoopback(a) || !isLoopback(b)) return false
  a.port = b.port
  return a.href === b.href
}

interface Client {
  id: string
  name: string
  redirects: string
}

async function register(request: Request, env: OAuthEnv) {
  await checkAttempts(env, request, 'mcp-oauth-register')
  const input = await readJsonObject(request)
  const wanted = input.redirect_uris
  if (!Array.isArray(wanted) || !wanted.length || wanted.length > 10)
    throw new OAuthError('invalid_redirect_uri', 'Register 1 to 10 return addresses.')
  const redirects = [...new Set(wanted.filter((uri) => trustedRedirect(uri, env)))]
  if (!redirects.length)
    throw new OAuthError(
      'invalid_redirect_uri',
      'This app’s return address is not trusted here. Ask the workspace operator to add it.',
    )
  const name =
    (typeof input.client_name === 'string' ? input.client_name : '')
      .replace(/[\p{C}\p{Z}]+/gu, ' ')
      .trim()
      .slice(0, 80) || 'Unnamed app'
  const id = crypto.randomUUID()
  const now = Date.now()
  const idle = 'id NOT IN (SELECT client_id FROM mcp_oauth_grants)'
  await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO mcp_oauth_clients(id,name,redirects,created_at,last_used) VALUES(?,?,?,?,?)',
    ).bind(id, name, JSON.stringify(redirects), at(now), at(now)),
    env.DB.prepare(
      `DELETE FROM mcp_oauth_clients WHERE ${idle} AND id NOT IN
       (SELECT id FROM mcp_oauth_clients WHERE ${idle} ORDER BY last_used DESC,rowid DESC LIMIT ?)`,
    ).bind(maxIdleClients),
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
      scope: oauthScopes.join(' '),
    },
    201,
  )
}

function checkResource(value: unknown, origin: string) {
  // The bare origin is how some clients name this server.
  if (
    value !== undefined &&
    value !== null &&
    ![origin + '/mcp', origin, origin + '/'].includes(value as string)
  )
    throw new OAuthError('invalid_target', 'This app asked for a different server.')
}

function parseScopes(value: unknown): OAuthScope[] {
  if (value === undefined || value === null || value === '') return [...oauthScopes]
  if (typeof value !== 'string' || value.length > 1000)
    throw new OAuthError('invalid_scope', 'This app asked for unknown access.')
  const names = value.split(' ')
  const scopes = oauthScopes.filter((scope) => names.includes(scope))
  if (!scopes.length) throw new OAuthError('invalid_scope', 'This app asked for unknown access.')
  return scopes
}

// Step one: is this a known app with a trusted return address? If not, never send the browser anywhere.
async function returnAddress(env: OAuthEnv, input: Record<string, unknown>) {
  const client =
    typeof input.client_id === 'string' && input.client_id.length <= 100
      ? await env.DB.prepare('SELECT id,name,redirects FROM mcp_oauth_clients WHERE id=?')
          .bind(input.client_id)
          .first<Client>()
      : null
  if (!client)
    throw new HttpError(
      400,
      'This app is not registered here. Remove the connection in the app and add it again.',
    )
  const redirect = input.redirect_uri
  // Checked again here so removing an operator address takes effect for apps already registered.
  if (
    !trustedRedirect(redirect, env) ||
    !(JSON.parse(client.redirects) as string[]).some((saved) => sameRedirect(saved, redirect))
  )
    throw new HttpError(400, 'This return address does not belong to the app. Start again from the app.')
  return { client, redirect }
}

// Step two: problems found here can be reported back to the app.
function checkRequest(input: Record<string, unknown>, origin: string) {
  if (input.response_type !== 'code')
    throw new OAuthError('unsupported_response_type', 'This app uses an unsupported sign-in method.')
  if (
    input.code_challenge_method !== 'S256' ||
    typeof input.code_challenge !== 'string' ||
    !/^[\w-]{43}$/.test(input.code_challenge)
  )
    throw badRequest('This app must use PKCE with S256.')
  if (input.state !== undefined && (typeof input.state !== 'string' || input.state.length > 2000))
    throw badRequest('This app sent an invalid sign-in request.')
  checkResource(input.resource, origin)
  return {
    challenge: input.code_challenge,
    scopes: parseScopes(input.scope),
  }
}

function returnTo(redirect: string, origin: string, state: unknown, result: Record<string, string>) {
  const url = new URL(redirect)
  for (const [key, value] of Object.entries(result)) url.searchParams.set(key, value)
  if (typeof state === 'string' && state.length <= 2000) url.searchParams.set('state', state)
  url.searchParams.set('iss', origin)
  return url.href
}

function singleValues(params: URLSearchParams) {
  const values: Record<string, string> = Object.create(null)
  for (const [key, value] of params) {
    if (key in values) throw badRequest('Send each parameter once.')
    values[key] = value
  }
  return values
}

// The session cookie is SameSite=Strict, so it is absent when another site opens this address.
// Hand over to the CRM page, whose own requests carry the session.
async function authorizePage(request: Request, env: OAuthEnv) {
  const url = new URL(request.url)
  const go = (location: string) =>
    new Response(null, {
      status: 302,
      headers: { Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
    })
  const page = go(url.origin + '/#mcp-authorize?' + url.searchParams)
  let input: Record<string, string>
  let redirect: string
  try {
    input = singleValues(url.searchParams)
    redirect = (await returnAddress(env, input)).redirect
  } catch (error) {
    // The page repeats this check and explains the problem.
    if (error instanceof HttpError) return page
    throw error
  }
  try {
    checkRequest(input, url.origin)
  } catch (error) {
    if (!(error instanceof OAuthError)) throw error
    return go(
      returnTo(redirect, url.origin, input.state, { error: error.code, error_description: error.message }),
    )
  }
  return page
}

const revokeGrants = (env: Env, where: string, params: string[]) => [
  env.DB.prepare(
    `DELETE FROM mcp_oauth_spent WHERE grant_id IN (SELECT id FROM mcp_oauth_grants WHERE ${where})`,
  ).bind(...params),
  env.DB.prepare('DELETE FROM mcp_oauth_grants WHERE ' + where).bind(...params),
]

export async function pruneMcpOAuth(env: Env) {
  const now = Date.now()
  const ended = `refresh_expires<=? OR ends_at<=? OR NOT EXISTS(SELECT 1 FROM member_mcp
    WHERE member_mcp.member_id=mcp_oauth_grants.member_id AND member_mcp.version=mcp_oauth_grants.member_version)`
  await env.DB.batch([
    // Used codes stay for a day so a replay can still close its connection.
    env.DB.prepare('DELETE FROM mcp_oauth_codes WHERE expires_at<=?').bind(at(now - day)),
    ...revokeGrants(env, ended, [at(now), at(now)]),
    env.DB.prepare(
      'DELETE FROM mcp_oauth_clients WHERE last_used<=? AND id NOT IN (SELECT client_id FROM mcp_oauth_grants)',
    ).bind(at(now - 90 * day)),
  ])
}

async function listConnections(env: Env, memberId: string) {
  const now = at(Date.now())
  const { results } = await env.DB.prepare(
    `SELECT g.id,c.name,g.tools,g.created_at,g.last_used,g.last_tool FROM mcp_oauth_grants g
     JOIN mcp_oauth_clients c ON c.id=g.client_id
     JOIN member_mcp m ON m.member_id=g.member_id AND m.version=g.member_version
     WHERE g.member_id=? AND g.refresh_expires>? AND g.ends_at>? ORDER BY g.created_at DESC`,
  )
    .bind(memberId, now, now)
    .all<{
      id: string
      name: string
      tools: string
      created_at: string
      last_used: string | null
      last_tool: PersonalTool | null
    }>()
  return results.map((row): OAuthConnection => ({
    id: row.id,
    name: row.name,
    tools: JSON.parse(row.tools),
    createdAt: row.created_at,
    lastUsed: row.last_used ?? undefined,
    lastTool: row.last_tool ?? undefined,
  }))
}

// Signed-in browser requests only. The caller has already checked the session and origin.
export async function mcpOAuthRoute(request: Request, env: Env, auth: AuthContext) {
  const url = new URL(request.url)
  const memberId = url.searchParams.get('member') ?? auth.member.id
  if (memberId !== auth.member.id) requireAdmin(auth)
  if (request.method === 'GET') return json({ connections: await listConnections(env, memberId) })
  if (request.method !== 'POST') throw new HttpError(405, 'Use GET or POST.')
  const input = await readJsonObject(request)
  if (input.action === 'disconnect') {
    if (typeof input.id !== 'string') throw new HttpError(400, 'Choose a connection.')
    const result = await env.DB.batch(revokeGrants(env, 'id=? AND member_id=?', [input.id, memberId]))
    if (result[1].meta.changes !== 1) throw new HttpError(404, 'Connection not found.')
    return json({ ok: true })
  }
  // Nobody, including an administrator, can approve an app for someone else.
  if (memberId !== auth.member.id) throw new HttpError(403, 'Only the member can connect an app.')
  if (!isObject(input.request)) throw new HttpError(400, 'Start again from the app.')
  const { client, redirect } = await returnAddress(env, input.request)
  const { challenge, scopes } = checkRequest(input.request, url.origin)
  const { version, grants } = await memberGrants(env, auth.member, auth.state)
  const offered = scopeTools(consentTools(grants), scopes)
  const target = new URL(redirect)
  if (input.action === 'review')
    return json({
      app: client.name,
      local: isLoopback(target),
      returnsTo: target.host,
      member: { name: auth.member.name, email: auth.member.email },
      company: auth.state.workspace.company,
      tools: offered,
      version,
    } satisfies OAuthReview)
  if (input.action === 'deny')
    return json({
      redirect: returnTo(redirect, url.origin, input.request.state, { error: 'access_denied' }),
    })
  if (input.action !== 'approve') throw new HttpError(400, 'Choose whether to connect this app.')
  if (input.version !== version)
    throw new HttpError(409, 'Your access changed. Review the permissions again.')
  const chosen = input.tools
  if (
    !Array.isArray(chosen) ||
    !chosen.length ||
    chosen.some((tool) => !(offered as unknown[]).includes(tool))
  )
    throw new HttpError(403, 'Choose at least one permission available to you.')
  const code = newToken()
  const now = Date.now()
  const session = [auth.sessionHash, at(now), auth.state.revision]
  // A member who never had a key gets a row that follows their role, so later role changes apply here too.
  const pinned = version || crypto.randomUUID()
  const result = await env.DB.batch([
    env.DB.prepare(
      `INSERT OR IGNORE INTO member_mcp(member_id,version,grants) SELECT ?,?,'null' WHERE ?='' AND ${currentSession}`,
    ).bind(memberId, pinned, version, ...session),
    env.DB.prepare(
      `INSERT INTO mcp_oauth_codes(code_hash,client_id,member_id,member_version,tools,redirect_uri,challenge,expires_at)
       SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM member_mcp WHERE member_id=? AND version=?) AND ${currentSession}`,
    ).bind(
      await digest(code),
      client.id,
      memberId,
      pinned,
      JSON.stringify(offered.filter((tool) => chosen.includes(tool))),
      redirect,
      challenge,
      at(now + codeLife),
      memberId,
      pinned,
      ...session,
    ),
    env.DB.prepare('UPDATE mcp_oauth_clients SET last_used=? WHERE id=?').bind(at(now), client.id),
  ])
  if (result[1].meta.changes !== 1)
    throw new HttpError(409, 'Your access changed. Review the permissions again.')
  return json({ redirect: returnTo(redirect, url.origin, input.request.state, { code }) })
}

async function formValues(request: Request) {
  const type = request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase()
  if (type !== 'application/x-www-form-urlencoded') throw badRequest('Send a form-encoded request.')
  return singleValues(new URLSearchParams(new TextDecoder().decode(await readBody(request, 16_384))))
}

async function challengeFor(verifier: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return btoa(String.fromCharCode(...new Uint8Array(hash)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

// Tools the member still has. Nothing is ever added to what they approved.
async function remainingTools(env: Env, memberId: string, memberVersion: string, saved: string) {
  const state = await requireWorkspace(env)
  const member = state.workspace.members.find((row) => row.id === memberId && row.active)
  if (!member) throw badGrant()
  const { version, grants } = await memberGrants(env, member, state)
  const approved: PersonalTool[] = JSON.parse(saved)
  const tools = approved.filter((tool) => grants.includes(tool))
  if (version !== memberVersion || !tools.length) throw badGrant()
  return tools
}

async function newTokens(now: number, endsAt: string) {
  const access = accessPrefix + newToken()
  const refresh = refreshPrefix + newToken()
  const end = Date.parse(endsAt)
  const accessEnds = Math.min(now + accessLife, end)
  return {
    access,
    refresh,
    accessHash: await digest(access),
    refreshHash: await digest(refresh),
    accessExpires: at(accessEnds),
    refreshExpires: at(Math.min(now + refreshLife, end)),
    seconds: Math.floor((accessEnds - now) / 1000),
  }
}
function tokenResponse(tokens: Awaited<ReturnType<typeof newTokens>>, tools: PersonalTool[]) {
  const scopes = oauthScopes.filter((scope) => scopeTools(tools, [scope]).length)
  return json(
    {
      access_token: tokens.access,
      token_type: 'Bearer',
      expires_in: tokens.seconds,
      refresh_token: tokens.refresh,
      scope: scopes.join(' '),
    },
    200,
    { Pragma: 'no-cache' },
  )
}
const liveMember = 'EXISTS(SELECT 1 FROM member_mcp WHERE member_id=? AND version=?)'

async function exchangeCode(env: Env, input: Record<string, string>) {
  const now = Date.now()
  const hash = await digest(input.code ?? '')
  const row = await env.DB.prepare('SELECT * FROM mcp_oauth_codes WHERE code_hash=?').bind(hash).first<{
    client_id: string
    member_id: string
    member_version: string
    tools: string
    redirect_uri: string
    challenge: string
    expires_at: string
    grant_id: string | null
  }>()
  const verifier = input.code_verifier ?? ''
  if (
    !row ||
    row.client_id !== input.client_id ||
    row.redirect_uri !== input.redirect_uri ||
    !/^[\w.~-]{43,128}$/.test(verifier) ||
    (await challengeFor(verifier)) !== row.challenge
  )
    throw badGrant()
  if (row.grant_id) {
    // Someone holds a used code and its verifier. Close the connection it created.
    await env.DB.batch(revokeGrants(env, 'id=?', [row.grant_id]))
    throw badGrant()
  }
  if (row.expires_at <= at(now)) throw badGrant()
  const tools = await remainingTools(env, row.member_id, row.member_version, row.tools)
  const id = crypto.randomUUID()
  const endsAt = at(now + connectionLife)
  const tokens = await newTokens(now, endsAt)
  const [, saved] = await env.DB.batch([
    env.DB.prepare('UPDATE mcp_oauth_codes SET grant_id=? WHERE code_hash=? AND grant_id IS NULL').bind(
      id,
      hash,
    ),
    // Only the request that claimed the code can create the connection.
    env.DB.prepare(
      `INSERT INTO mcp_oauth_grants(id,client_id,member_id,member_version,tools,access_hash,access_expires,
       refresh_hash,refresh_expires,ends_at,created_at)
       SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM mcp_oauth_codes WHERE code_hash=? AND grant_id=?)
       AND ${liveMember}`,
    ).bind(
      id,
      row.client_id,
      row.member_id,
      row.member_version,
      row.tools,
      tokens.accessHash,
      tokens.accessExpires,
      tokens.refreshHash,
      tokens.refreshExpires,
      endsAt,
      at(now),
      hash,
      id,
      row.member_id,
      row.member_version,
    ),
  ])
  if (saved.meta.changes !== 1) throw badGrant()
  return tokenResponse(tokens, tools)
}

async function refreshAccess(env: Env, input: Record<string, string>) {
  const now = Date.now()
  const hash = await digest(input.refresh_token ?? '')
  const row = await env.DB.prepare('SELECT * FROM mcp_oauth_grants WHERE refresh_hash=?').bind(hash).first<{
    id: string
    client_id: string
    member_id: string
    member_version: string
    tools: string
    refresh_expires: string
    ends_at: string
  }>()
  if (!row) {
    // A replaced token that comes back later was probably copied, so end the connection for everyone.
    // Two windows of one app refreshing together, or one retry, should not sign the member out.
    const spent = await env.DB.prepare('SELECT grant_id,spent_at FROM mcp_oauth_spent WHERE refresh_hash=?')
      .bind(hash)
      .first<{ grant_id: string; spent_at: string }>()
    if (spent && spent.spent_at <= at(now - retryWindow))
      await env.DB.batch(revokeGrants(env, 'id=?', [spent.grant_id]))
    throw badGrant()
  }
  if (row.client_id !== input.client_id || row.refresh_expires <= at(now)) throw badGrant()
  const tools = await remainingTools(env, row.member_id, row.member_version, row.tools)
  const approved: PersonalTool[] = JSON.parse(row.tools)
  if (input.scope?.split(' ').some((s) => s && !scopeTools(approved, [s as OAuthScope]).length))
    throw new OAuthError('invalid_scope', 'Connect the app again to change its access.')
  const tokens = await newTokens(now, row.ends_at)
  const [saved] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE mcp_oauth_grants SET access_hash=?,access_expires=?,refresh_hash=?,refresh_expires=?
       WHERE id=? AND refresh_hash=? AND member_version=? AND ${liveMember}`,
    ).bind(
      tokens.accessHash,
      tokens.accessExpires,
      tokens.refreshHash,
      tokens.refreshExpires,
      row.id,
      hash,
      row.member_version,
      row.member_id,
      row.member_version,
    ),
    env.DB.prepare(
      `INSERT INTO mcp_oauth_spent(refresh_hash,grant_id,spent_at) SELECT ?,?,?
       WHERE EXISTS(SELECT 1 FROM mcp_oauth_grants WHERE id=? AND refresh_hash=?)`,
    ).bind(hash, row.id, at(now), row.id, tokens.refreshHash),
    env.DB.prepare('UPDATE mcp_oauth_clients SET last_used=? WHERE id=?').bind(at(now), row.client_id),
  ])
  if (saved.meta.changes !== 1) throw badGrant()
  return tokenResponse(tokens, tools)
}

async function token(request: Request, env: Env) {
  const input = await formValues(request)
  checkResource(input.resource, new URL(request.url).origin)
  if (input.grant_type === 'authorization_code') return exchangeCode(env, input)
  if (input.grant_type === 'refresh_token') return refreshAccess(env, input)
  throw new OAuthError('unsupported_grant_type', 'Use an authorization code or refresh token.')
}

async function revoke(request: Request, env: Env) {
  const input = await formValues(request)
  const hash = await digest(input.token ?? '')
  const where = '(access_hash=? OR refresh_hash=?)'
  await env.DB.batch(revokeGrants(env, where, [hash, hash]))
  // Unknown tokens also succeed (RFC 7009).
  return json({})
}

const metadataUrl = (origin: string) => origin + '/.well-known/oauth-protected-resource/mcp'

export async function mcpOAuthPublic(request: Request, env: Env): Promise<Response | null> {
  const { pathname, origin } = new URL(request.url)
  const resource = /^\/\.well-known\/oauth-protected-resource(\/mcp)?$/.test(pathname)
  const metadata = resource || pathname === '/.well-known/oauth-authorization-server'
  if (
    !metadata &&
    !['authorize', 'register', 'token', 'revoke'].some((name) => pathname === '/oauth/' + name)
  )
    return null
  const method = metadata || pathname === '/oauth/authorize' ? 'GET' : 'POST'
  if (request.method !== method)
    return json({ error: 'invalid_request', error_description: `Use ${method}.` }, 405, { Allow: method })
  if (resource)
    return json({
      resource: origin + '/mcp',
      authorization_servers: [origin],
      scopes_supported: oauthScopes,
      bearer_methods_supported: ['header'],
    })
  if (metadata)
    return json({
      issuer: origin,
      authorization_endpoint: origin + '/oauth/authorize',
      token_endpoint: origin + '/oauth/token',
      registration_endpoint: origin + '/oauth/register',
      revocation_endpoint: origin + '/oauth/revoke',
      scopes_supported: oauthScopes,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
      code_challenge_methods_supported: ['S256'],
      authorization_response_iss_parameter_supported: true,
    })
  try {
    if (pathname === '/oauth/authorize') return await authorizePage(request, env)
    if (pathname === '/oauth/register') return await register(request, env)
    if (pathname === '/oauth/token') return await token(request, env)
    return await revoke(request, env)
  } catch (error) {
    if (!(error instanceof HttpError)) throw error
    const code =
      error instanceof OAuthError
        ? error.code
        : error.status === 429
          ? 'temporarily_unavailable'
          : 'invalid_request'
    return json({ error: code, error_description: error.message }, error.status)
  }
}

// Apps discover browser sign-in from a 401. Without a shared token /mcp answers 404, which hides it.
export function withMcpChallenge(request: Request, response: Response) {
  if (response.status !== 401 && response.status !== 404) return response
  const attempted = request.headers.has('Authorization')
  const challenge =
    `Bearer realm="execution-mcp", resource_metadata="${metadataUrl(new URL(request.url).origin)}"` +
    `, scope="${oauthScopes.join(' ')}"` +
    (attempted ? ', error="invalid_token"' : '')
  return json({ error: 'MCP authentication is required.' }, 401, { 'WWW-Authenticate': challenge })
}
