import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { randomBytes, createHash } from 'node:crypto'
import { openDatabase } from '../vm/storage.mjs'
import { Miniflare } from 'miniflare'
import runtime from './runtime'
const origin = 'https://crm.example.org'
const email = 'owner@example.org'
let env, dir
const passphrase = () => randomBytes(25).toString('hex')
const ownerGrant = (password, site = origin) =>
  'owner-v2.' +
  createHash('sha256')
    .update(JSON.stringify(['owner-v2', site, email, password]))
    .digest('hex')
const session = (response) => response.headers.get('set-cookie').split(';')[0]
const changePassword = (cookie, currentPassword, newPassword, config = env) =>
  runtime.fetch(
    new Request(origin + '/api/password', {
      method: 'POST',
      headers: { origin, cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ currentPassword, newPassword }),
    }),
    config,
    {},
  )
const workspace = (cookie) =>
  runtime.fetch(new Request(origin + '/api/workspace', { headers: { origin, cookie } }), env, {})
function grant(password, expires = Date.now() + 1799000, site = origin) {
  return (
    expires +
    '.' +
    createHash('sha256')
      .update(JSON.stringify([expires, site, email, password]))
      .digest('hex')
  )
}
const login = (body, config = env) =>
  runtime.fetch(
    new Request(origin + '/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify(body),
    }),
    config,
    {},
  )
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'crm-first-'))
  env = { DB: openDatabase(dir), ADMIN_TOKEN: crypto.randomUUID(), PUBLIC_URL: origin }
})
afterEach(() => {
  vi.useRealTimers()
  env.DB.close()
  rmSync(dir, { recursive: true, force: true })
})
it('accepts older login forms without trusting additional fields', async () => {
  expect((await login({ token: 'wrong', role: 'admin', memberId: 'administrator' })).status).toBe(401)
  const response = await login({ token: env.ADMIN_TOKEN, remember: true, memberId: 'someone-else' })
  expect(response.status).toBe(200)
  expect((await response.json()).memberId).toBe('administrator')
})
it('distinguishes a rejected write from an unavailable database without leaking SQL', async () => {
  const cookie = session(await login({ token: env.ADMIN_TOKEN }))
  const { workspace: document, revision } = await (await workspace(cookie)).json()
  const response = await runtime.fetch(
    new Request(origin + '/api/workspace', {
      method: 'PUT',
      headers: { origin, cookie, 'content-type': 'application/json' },
      body: JSON.stringify({
        revision,
        workspace: { ...document, members: [{ ...document.members[0], role: 'owner' }] },
      }),
    }),
    env,
    {},
  )
  expect(response.status).toBe(400)
  expect(await (await workspace(cookie)).json()).toMatchObject({ revision, workspace: document })

  // Simulate an incomplete migration in this test's disposable SQLite database.
  await env.DB.prepare('ALTER TABLE member_sessions RENAME TO unavailable_sessions').run()
  const unavailable = await workspace(cookie)
  expect(unavailable.status).toBe(503)
  expect(unavailable.headers.get('Retry-After')).toBe('1')
  expect(await unavailable.json()).toEqual({ error: 'Database temporarily unavailable.' })
})

it('creates one private file only with an explicit destination and prints no password', async () => {
  const run = (...args) =>
    spawnSync(process.execPath, ['scripts/first-access.mjs', origin, email, ...args], {
      encoding: 'utf8',
      windowsHide: true,
    })
  const files = () => readdirSync(dir).filter((f) => f.endsWith('.txt'))
  expect(run().status).not.toBe(0)
  expect(files()).toEqual([])
  const result = run('--save-to-folder', dir)
  expect(result.status).toBe(0)
  expect(files()).toHaveLength(1)
  const file = readFileSync(join(dir, files()[0]), 'utf8')
  const password = file.match(/Password\r?\n([A-Za-z0-9_-]{43})/)[1]
  expect(file.includes(env.ADMIN_TOKEN)).toBe(false)
  expect((result.stdout + result.stderr).includes(password)).toBe(false)
  env.FIRST_ADMIN_SETUP = result.stdout.trim()
  expect(env.FIRST_ADMIN_SETUP === ownerGrant(password)).toBe(true)
  expect(file).not.toMatch(/temporary|use once|expires|30 minutes/i)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.now() + 90 * 86400000)
  expect((await login({ email, passphrase: password })).status).toBe(200)
  delete env.FIRST_ADMIN_SETUP
  vi.setSystemTime(Date.now() + 365 * 86400000)
  expect((await login({ email, passphrase: password })).status).toBe(200)
}, 15000)
it('binds new files to one site and email and never overrides a password after an owner change', async () => {
  const password = randomBytes(32).toString('base64url')
  const body = { email, passphrase: password }
  env.FIRST_ADMIN_SETUP = ownerGrant(password, 'https://other.example.org')
  expect((await login(body)).status).toBe(401)
  env.FIRST_ADMIN_SETUP = ownerGrant(password)
  expect((await login({ ...body, email: 'other@example.org' })).status).toBe(401)
  expect((await login({ ...body, setupPassword: password, passphrase: passphrase() })).status).toBe(401)
  const current = session(await login(body))
  const other = session(await login(body))
  const chosen = passphrase()
  expect((await changePassword('', password, chosen)).status).toBe(401)
  expect((await changePassword(current, 'wrong', chosen)).status).toBe(403)
  expect((await workspace(other)).status).toBe(200)
  expect((await changePassword(current, password, chosen)).status).toBe(200)
  expect((await workspace(current)).status).toBe(200)
  expect((await workspace(other)).status).toBe(401)
  expect((await login(body)).status).toBe(401)
  const replacement = randomBytes(32).toString('base64url')
  env.FIRST_ADMIN_SETUP = ownerGrant(replacement)
  expect((await login({ email, passphrase: replacement })).status).toBe(401)
  expect((await login({ email, passphrase: chosen })).status).toBe(200)
})
it('binds the legacy temporary password to email and site, rejects expiry and prevents password reuse', async () => {
  const setupPassword = randomBytes(32).toString('base64url')
  const body = { email, setupPassword, passphrase: passphrase() }
  expect((await login(body)).status).toBe(401)
  env.FIRST_ADMIN_SETUP = grant(setupPassword, Date.now() - 5000)
  expect((await login(body)).status).toBe(401)
  env.FIRST_ADMIN_SETUP = grant(setupPassword, Date.now() + 300_000, 'https://elsewhere.example.org')
  expect((await login(body)).status).toBe(401)
  env.FIRST_ADMIN_SETUP = grant(setupPassword)
  expect((await login({ ...body, email: 'different@example.org' })).status).toBe(401)
  expect((await login({ ...body, passphrase: setupPassword })).status).toBe(400)
  expect((await login({ ...body, passphrase: 'short' })).status).toBe(400)
  expect(await env.DB.prepare('SELECT id FROM workspace_state').first()).toBeNull()
})
it('accepts one redemption under concurrency and cannot reset the admin with a new file', async () => {
  const setupPassword = randomBytes(32).toString('base64url')
  const bodies = [1, 2].map(() => ({ email, setupPassword, passphrase: passphrase() }))
  env.FIRST_ADMIN_SETUP = grant(setupPassword)
  const results = await Promise.all(bodies.map((body) => login(body)))
  expect(results.map((r) => r.status).sort()).toEqual([200, 401])
  const correct = bodies[results.findIndex((r) => r.status === 200)].passphrase
  const replacement = randomBytes(32).toString('base64url')
  env.FIRST_ADMIN_SETUP = grant(replacement)
  expect((await login({ email, setupPassword: replacement, passphrase: passphrase() })).status).toBe(401)
  expect((await login({ email, passphrase: correct })).status).toBe(200)
  expect((await login({ email, passphrase: setupPassword })).status).toBe(401)
})
it('preserves a configured owner and rejects a completed workspace', async () => {
  const setupPassword = randomBytes(32).toString('base64url')
  env.FIRST_ADMIN_SETUP = grant(setupPassword)
  env.ADMIN_EMAIL = 'other@example.org'
  const body = { email, setupPassword, passphrase: passphrase() }
  expect((await login(body)).status).toBe(401)
  env.ADMIN_EMAIL = email
  expect((await login({ token: env.ADMIN_TOKEN })).status).toBe(200)
  await env.DB.prepare('UPDATE workspace_state SET revision=1 WHERE id=1').run()
  expect((await login(body)).status).toBe(401)
})

it('keeps the generated password on Cloudflare D1 until the owner changes it', async () => {
  const mf = new Miniflare({
    enableDevRegistry: false,
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          name: 'first',
          compatibilityDate: '2026-12-01',
          manifest: {
            mainModule: 'worker.js',
            modules: {
              'worker.js': { type: 'esm', contents: 'export default {fetch(){return new Response()}}' },
            },
          },
          env: { DB: { type: 'd1', id: 'first' } },
        },
      },
    ],
  })
  try {
    const DB = await mf.getD1Database('DB')
    for (const name of readdirSync('migrations')
      .filter((name) => name.endsWith('.sql'))
      .sort()) {
      const statements = readFileSync(join('migrations', name), 'utf8')
        .split(';')
        .filter((s) => s.trim())
      await DB.batch(statements.map((s) => DB.prepare(s)))
    }
    const setupPassword = randomBytes(32).toString('base64url')
    const config = { ...env, DB, FIRST_ADMIN_SETUP: ownerGrant(setupPassword) }
    const body = { email, passphrase: setupPassword }
    const current = session(await login(body, config))
    expect((await login(body, config)).status).toBe(200)
    const chosen = passphrase()
    expect((await changePassword(current, setupPassword, chosen, config)).status).toBe(200)
    expect((await login(body, config)).status).toBe(401)
    expect((await login({ email, passphrase: chosen }, config)).status).toBe(200)
  } finally {
    await mf.dispose()
  }
}, 20000)
