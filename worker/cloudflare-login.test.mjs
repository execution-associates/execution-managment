import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { openDatabase } from '../vm/storage.mjs'
import runtime from './runtime'

const origin = 'https://crm.example.org'
const issuer = 'https://example.cloudflareaccess.com'
const owner = 'owner@example.org'
const teammate = 'teammate@example.org'
const keyHeader = { alg: 'RS256', kid: 'test-access-key' }
let privateKey, jwks, dir, env, admin, snapshot

beforeAll(async () => {
  const keys = await generateKeyPair('RS256')
  privateKey = keys.privateKey
  jwks = { keys: [{ ...(await exportJWK(keys.publicKey)), ...keyHeader, use: 'sig' }] }
})

function assertion(claims = {}) {
  const now = Math.floor(Date.now() / 1000)
  return new SignJWT({
    type: 'app',
    email: owner,
    iss: issuer,
    sub: 'owner-subject',
    aud: ['test-audience'],
    iat: now - 600,
    exp: now + 600,
    ...claims,
  })
    .setProtectedHeader(keyHeader)
    .sign(privateKey)
}

function call(path, { method = 'GET', site = origin, headers, body } = {}) {
  return runtime.fetch(
    new Request(site + path, {
      method,
      headers: { origin: site, 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    }),
    env,
    {},
  )
}

function access(jwt, headers, site) {
  return call('/api/auth/cloudflare', {
    method: 'POST',
    site,
    headers: { ...(jwt && { 'Cf-Access-Jwt-Assertion': jwt }), ...headers },
    body: {},
  })
}

function session(response) {
  expect(response.status).toBe(200)
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith('execution_session='))
  expect(cookie).toMatch(/^execution_session=[^;]+;/)
  return cookie.split(';')[0]
}

const workspace = (cookie) => call('/api/workspace', { headers: { cookie } })
const identity = (cookie) => call('/api/auth/get-session', { headers: { cookie } })

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'crm-access-'))
  env = {
    DB: openDatabase(dir),
    ADMIN_TOKEN: crypto.randomUUID(),
    ADMIN_EMAIL: owner,
    BETTER_AUTH_SECRET: crypto.randomUUID(),
    PUBLIC_URL: origin,
    ACCESS_TEAM_DOMAIN: 'example.cloudflareaccess.com',
    ACCESS_AUD: 'test-audience',
  }
  vi.stubGlobal('fetch', async (input) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url !== issuer + '/cdn-cgi/access/certs') throw new Error(`Unexpected fetch: ${url}`)
    return Response.json(jwks)
  })
  const login = await call('/api/login', { method: 'POST', body: { token: env.ADMIN_TOKEN } })
  admin = session(login)
  snapshot = await login.json()
})

afterEach(() => {
  vi.unstubAllGlobals()
  env.DB.close()
  rmSync(dir, { recursive: true, force: true })
})

async function addTeammate(active) {
  const { workspace, revision } = snapshot
  workspace.members.push({
    id: 'teammate',
    name: 'Teammate',
    email: teammate,
    active,
    role: 'member',
    access: ['Projects'],
    quotaGB: 1,
  })
  const saved = await call('/api/workspace', {
    method: 'PUT',
    headers: { cookie: admin },
    body: { workspace, revision },
  })
  expect(saved.status).toBe(200)
}

it('advertises Access publicly only when configured', async () => {
  const providers = async () => (await call('/api/auth/providers')).json()
  expect(await providers()).toEqual({ cloudflare: true })
  delete env.ACCESS_TEAM_DOMAIN
  delete env.ACCESS_AUD
  expect(await providers()).toEqual({ cloudflare: false })
})

it('signs the same active administrator in repeatedly and invalidates the session on logout', async () => {
  const jwt = await assertion()
  const first = await access(jwt)
  const cookie = session(first)
  expect(first.headers.get('set-cookie')).toMatch(/; Secure/i)
  expect(first.headers.get('set-cookie')).toMatch(/; HttpOnly/i)
  expect(first.headers.get('set-cookie')).toMatch(/; SameSite=Strict/i)
  const linked = await env.DB.prepare('SELECT userId, accountId FROM auth_account').first()
  expect(linked).toEqual({ userId: snapshot.memberId, accountId: 'owner-subject' })
  expect((await access(await assertion({ sub: 'replacement-subject' }))).status).toBe(403)
  const member = snapshot.workspace.members.find((row) => row.id === snapshot.memberId)
  const user = { id: member.id, email: owner, role: 'admin', name: member.name }
  expect(await first.json()).toMatchObject({
    memberId: member.id,
    workspace: { members: expect.arrayContaining([expect.objectContaining(user)]) },
  })
  expect(await (await identity(cookie)).json()).toMatchObject({ user })
  expect((await workspace(cookie)).status).toBe(200)

  const tampered = cookie + 'x'
  expect((await identity(tampered)).status).toBe(401)
  expect((await workspace(tampered)).status).toBe(401)
  const logout = await call('/api/logout', { method: 'POST', headers: { cookie } })
  expect(logout.status).toBe(204)
  expect((await identity(cookie)).status).toBe(401)
  expect((await workspace(cookie)).status).toBe(401)
  const next = session(await access(jwt))
  expect(await (await identity(next)).json()).toMatchObject({ user })
  expect((await workspace(cookie)).status).toBe(401)
})

it('uses Better Auth for existing login forms without exposing sign-up or the internal session issuer', async () => {
  const row = await env.DB.prepare('SELECT id FROM auth_session WHERE userId=?')
    .bind(snapshot.memberId)
    .first()
  expect(row.id).toBeTruthy()
  await env.DB.prepare('DELETE FROM auth_session WHERE id=?').bind(row.id).run()
  expect((await workspace(admin)).status).toBe(401)
  for (const path of ['/api/auth/sign-up/email', '/api/auth/member-session']) {
    expect((await call(path, { method: 'POST', body: { email: owner } })).status).toBe(404)
  }
})

it('rejects unsigned email headers and never lets them override the signed identity', async () => {
  const headers = { 'Cf-Access-Authenticated-User-Email': owner }
  expect((await access(undefined, headers)).status).toBe(401)
  const unknown = await assertion({ email: 'other@example.org', sub: 'other-subject' })
  expect((await access(unknown, headers)).status).toBe(403)
})

it('denies a disabled member with a valid assertion', async () => {
  await addTeammate(false)
  expect((await access(await assertion({ email: teammate, sub: 'team-subject' }))).status).toBe(403)
})

it.each([
  ['wrong audience', { aud: ['another-application'] }],
  ['wrong issuer', { iss: 'https://other.cloudflareaccess.com' }],
  ['expired assertion', { exp: Math.floor(Date.now() / 1000) - 300 }],
])('rejects a correctly signed but invalid assertion: %s', async (_, claims) => {
  expect((await access(await assertion(claims))).status).toBe(401)
})

it('checks the signature even when every claim is valid', async () => {
  const [header, payload, signature] = (await assertion()).split('.')
  const changed = (signature[0] === 'a' ? 'b' : 'a') + signature.slice(1)
  expect((await access(`${header}.${payload}.${changed}`)).status).toBe(401)
})

it('requires both the configured host and a matching Origin', async () => {
  const jwt = await assertion()
  const other = 'https://other.example.org'
  expect((await access(jwt, { origin: other })).status).toBe(403)
  const unknownHost = await access(jwt, {}, other)
  expect(unknownHost.status).toBeGreaterThanOrEqual(400)
  expect(unknownHost.status).toBeLessThan(500)
})

it('keeps local invitation and password login working and lets an admin revoke both login methods', async () => {
  await addTeammate(true)
  const invite = await call('/api/invites', {
    method: 'POST',
    headers: { cookie: admin },
    body: { memberId: 'teammate' },
  })
  expect(invite.status).toBe(201)
  const { token } = await invite.json()
  const passphrase = crypto.randomUUID()
  const login = (body) => call('/api/login', { method: 'POST', body })
  session(await login({ token, passphrase }))
  const local = session(await login({ email: teammate, passphrase }))
  const federated = session(await access(await assertion({ email: teammate, sub: 'team-subject' })))
  for (const cookie of [local, federated]) {
    expect(await (await identity(cookie)).json()).toMatchObject({
      user: { id: 'teammate', email: teammate, role: 'member' },
    })
    expect((await workspace(cookie)).status).toBe(200)
  }
  const revoked = await call('/api/members/teammate/sessions', {
    method: 'DELETE',
    headers: { cookie: admin },
  })
  expect(revoked.status).toBe(204)
  for (const cookie of [local, federated]) {
    expect((await workspace(cookie)).status).toBe(401)
    expect((await identity(cookie)).status).toBe(401)
  }
  expect((await workspace(admin)).status).toBe(200)
})
