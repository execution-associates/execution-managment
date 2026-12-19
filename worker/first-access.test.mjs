import { afterEach, beforeEach, it, expect } from 'vitest'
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
  env.DB.close()
  rmSync(dir, { recursive: true, force: true })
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
  const password = file.match(/Temporary password\r?\n([A-Za-z0-9_-]{43})/)[1]
  expect(file.includes(env.ADMIN_TOKEN)).toBe(false)
  expect((result.stdout + result.stderr).includes(password)).toBe(false)
  env.FIRST_ADMIN_SETUP = result.stdout.trim()
  expect((await login({ email, setupPassword: password, passphrase: passphrase() })).status).toBe(200)
}, 15000)
it('binds the temporary password to email and site, rejects expiry and prevents password reuse', async () => {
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

it('redeems a first sign-in once on Cloudflare D1 and accepts the chosen password', async () => {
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
    const config = { ...env, DB, FIRST_ADMIN_SETUP: grant(setupPassword) }
    const body = { email, setupPassword, passphrase: passphrase() }
    expect((await login(body, config)).status).toBe(200)
    expect((await login(body, config)).status).toBe(401)
    expect((await login({ email, passphrase: body.passphrase }, config)).status).toBe(200)
  } finally {
    await mf.dispose()
  }
}, 20000)
