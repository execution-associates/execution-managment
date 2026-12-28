import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openDatabase } from '../vm/storage.mjs'
import runtime from './runtime'

const origin = 'https://crm.example.org'
const issuer = 'https://team-name.cloudflareaccess.com'
const aud = 'a'.repeat(64)
const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }
let env, dir, pair, kid, certs
let hours = 0

const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
async function token(claims = {}, header = {}, key = pair.privateKey) {
  const now = Math.floor(Date.now() / 1000)
  const body =
    encode({ alg: 'RS256', kid, ...header }) +
    '.' +
    encode({ iss: issuer, aud: [aud], exp: now + 60, nbf: now, email: 'login@example.com', ...claims })
  const signature = await crypto.subtle.sign(algorithm, key, new TextEncoder().encode(body))
  return body + '.' + Buffer.from(signature).toString('base64url')
}
const get = (path, headers = {}, config = env, init = {}) =>
  runtime.fetch(new Request(origin + path, { headers, ...init }), config, {})
const sso = async (claims, path = '/sso', config = env) =>
  get(path, { 'Cf-Access-Jwt-Assertion': await token(claims) }, config)
const sessions = async () =>
  (await env.DB.prepare('SELECT member_id, member_email FROM member_sessions').all()).results
async function setMember(change) {
  const row = await env.DB.prepare('SELECT document FROM workspace_state WHERE id=1').first()
  const workspace = JSON.parse(row.document)
  Object.assign(
    workspace.members.find((m) => m.id === 'stephan'),
    change,
  )
  await env.DB.prepare('UPDATE workspace_state SET document=? WHERE id=1')
    .bind(JSON.stringify(workspace))
    .run()
}

beforeEach(async () => {
  pair = await crypto.subtle.generateKey(
    { ...algorithm, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    true,
    ['sign', 'verify'],
  )
  kid = crypto.randomUUID()
  certs = vi.fn(async () =>
    Response.json({ keys: [{ ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid }] }),
  )
  vi.stubGlobal('fetch', certs)
  // The key cache lives as long as the module. Start each test past its lifetime.
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + (hours += 2) * 3_600_000 })
  dir = mkdtempSync(join(tmpdir(), 'crm-access-'))
  env = {
    DB: openDatabase(dir),
    ADMIN_TOKEN: crypto.randomUUID(),
    PUBLIC_URL: origin,
    ACCESS_TEAM_DOMAIN: 'team-name.cloudflareaccess.com',
    ACCESS_AUD: aud,
    ACCESS_MEMBERS: 'other@example.com=nobody@example.org, Login@example.com=stephan@example.org',
  }
  const first = await get('/api/login', { origin, 'content-type': 'application/json' }, env, {
    method: 'POST',
    body: JSON.stringify({ token: env.ADMIN_TOKEN }),
  })
  expect(first.status).toBe(200)
  const row = await env.DB.prepare('SELECT document FROM workspace_state WHERE id=1').first()
  const workspace = JSON.parse(row.document)
  workspace.members.push({
    id: 'stephan',
    name: 'Stephan',
    email: 'stephan@example.org',
    role: 'admin',
    access: [],
    quotaGB: 1,
    active: true,
  })
  await env.DB.prepare('UPDATE workspace_state SET document=? WHERE id=1')
    .bind(JSON.stringify(workspace))
    .run()
  await env.DB.prepare('DELETE FROM member_sessions').run()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  env.DB.close()
  rmSync(dir, { recursive: true, force: true })
})

it('signs a linked Cloudflare login in as its member', async () => {
  const response = await sso()
  expect(response.status).toBe(302)
  expect(response.headers.get('location')).toBe(origin + '/')
  expect(response.headers.get('set-cookie')).toMatch(/HttpOnly; SameSite=Strict; .*Secure/)
  expect(await sessions()).toEqual([{ member_id: 'stephan', member_email: 'stephan@example.org' }])
  const cookie = response.headers.get('set-cookie').split(';')[0]
  const workspace = await get('/api/workspace', { origin, cookie })
  expect(workspace.status).toBe(200)
  expect((await workspace.json()).memberId).toBe('stephan')
})

it('matches a work email without a link', async () => {
  expect((await sso({ email: 'Stephan@example.org' })).status).toBe(302)
})

it('refuses unknown logins, dead links, removed members and service tokens', async () => {
  expect((await sso({ email: 'stranger@example.com' })).status).toBe(403)
  expect((await sso({ email: 'other@example.com' })).status).toBe(403)
  // The recovery administrator has no email and must never match.
  expect((await sso({ email: '' })).status).toBe(401)
  expect((await sso({ email: undefined, common_name: 'service' })).status).toBe(401)
  await setMember({ active: false })
  expect((await sso()).status).toBe(403)
  expect(await sessions()).toEqual([])
})

it('refuses assertions Access did not issue for this application', async () => {
  const other = await crypto.subtle.generateKey(
    { ...algorithm, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    true,
    ['sign', 'verify'],
  )
  const now = Math.floor(Date.now() / 1000)
  const good = await token()
  const [head, , signature] = good.split('.')
  const bad = [
    await token({}, {}, other.privateKey),
    await token({ aud: ['b'.repeat(64)] }),
    await token({ iss: 'https://evil.cloudflareaccess.com' }),
    await token({ exp: now - 1 }),
    await token({ exp: undefined }),
    await token({ nbf: now + 3600 }),
    await token({}, { alg: 'none' }),
    await token({}, { alg: 'HS256' }),
    await token({}, { kid: 'unknown' }),
    head +
      '.' +
      encode({ iss: issuer, aud: [aud], exp: now + 60, email: 'login@example.com' }) +
      '.' +
      signature,
    'a.b.c',
    'nonsense',
  ]
  for (const value of bad)
    expect((await get('/sso', { 'Cf-Access-Jwt-Assertion': value })).status, value.slice(0, 80)).toBe(401)
  expect((await get('/sso')).status).toBe(401)
  // A plain email header is not proof.
  expect((await get('/sso', { 'Cf-Access-Authenticated-User-Email': 'login@example.com' })).status).toBe(401)
  expect(await sessions()).toEqual([])
  expect(certs).toHaveBeenCalledTimes(1)
})

it('resumes an app connection and never leaves the CRM', async () => {
  const hash = '#mcp-authorize?client_id=1&state=a%20b'
  const resumed = await sso({}, '/sso?return=' + encodeURIComponent(hash))
  expect(resumed.headers.get('location')).toBe(origin + '/' + hash)
  for (const value of ['https://evil.example', '//evil.example', '/\\evil.example', '#invite=x'])
    expect((await sso({}, '/sso?return=' + encodeURIComponent(value))).headers.get('location')).toBe(
      origin + '/',
    )
})

it('is off until fully configured', async () => {
  const options = async (config) => (await get('/api/login-options', { origin }, config)).json()
  expect(await options(env)).toEqual({ cloudflare: true })
  for (const change of [
    { ACCESS_AUD: undefined },
    { ACCESS_AUD: 'short' },
    { ACCESS_TEAM_DOMAIN: undefined },
    { ACCESS_TEAM_DOMAIN: 'evil.example' },
  ]) {
    const config = { ...env, ...change }
    expect(await options(config)).toEqual({ cloudflare: false })
    expect((await sso({}, '/sso', config)).status).toBe(404)
  }
  expect(certs).not.toHaveBeenCalled()
})
