import * as Fx from './effects'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../vm/storage.mjs'
import worker from './runtime'
import { withCredentials } from './credentials'
import { createHash } from 'node:crypto'

let directory, env, session
const origin = 'https://office.example.org'
async function api(path, body, cookie = session) {
  return worker.fetch(
    new Request(origin + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Cookie: cookie || '' },
      body: body ? JSON.stringify(body) : undefined,
    }),
    env,
    {},
  )
}
beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'em-credentials-'))
  env = {
    DB: openDatabase(directory),
    ADMIN_TOKEN: crypto.randomUUID(),
    CREDENTIALS_KEY: crypto.randomUUID(),
  }
  session = (await api('login', { token: env.ADMIN_TOKEN }, '')).headers.get('Set-Cookie').split(';')[0]
  const result = await api('providers/configure', {
    provider: 'google',
    GOOGLE_CLIENT_ID: 'test',
    GOOGLE_CLIENT_SECRET: 'secret',
  })
  expect(result.status).toBe(200)
})
afterEach(() => {
  vi.unstubAllGlobals()
  env.DB.close()
  rmSync(directory, { recursive: true, force: true })
})
async function connect() {
  const response = await api('providers/google/connect', {})
  const oauth = new URL((await response.json()).url)
  const cookie = response.headers.get('Set-Cookie').split(';')[0]
  const callback = 'providers/google/callback?code=demo&state=' + oauth.searchParams.get('state')
  return { oauth, cookie, callback }
}
it('exchanges a one-use PKCE code, keeps the refresh token encrypted and permits removal', async () => {
  const { oauth, cookie, callback } = await connect()
  const refresh = crypto.randomUUID()
  const google = vi
    .fn()
    .mockResolvedValue(Response.json({ refresh_token: refresh, access_token: 'temporary' }))
  vi.stubGlobal('fetch', google)
  expect((await api(callback, undefined, '')).status).toBe(400)
  const result = await api(callback, undefined, cookie)
  expect(result.status).toBe(303)
  expect(result.headers.get('Location')).toBe(origin + '/?gmail=connected#Settings')
  expect((await api(callback, undefined, cookie)).status).toBe(403)
  expect(google).toHaveBeenCalledOnce()
  const params = google.mock.calls[0][1].body
  expect(params.get('client_secret')).toBe('secret')
  expect(createHash('sha256').update(params.get('code_verifier')).digest('base64url')).toBe(
    oauth.searchParams.get('code_challenge'),
  )
  const stored = await env.DB.prepare('SELECT * FROM provider_credentials').all()
  expect(JSON.stringify(stored)).not.toContain(refresh)
  expect((await Fx.run(withCredentials(env))).GMAIL_REFRESH_TOKEN).toBe(refresh)
  expect((await (await api('providers/status')).json()).oauth).toBe(true)
  expect((await (await api('integrations')).json()).configured.gmail).toBe(true)
  await api('providers/configure', { provider: 'google', remove: true })
  expect((await Fx.run(withCredentials(env))).GMAIL_REFRESH_TOKEN).toBeUndefined()
})
it('rejects a callback after the authorizing admin logs out', async () => {
  const { cookie, callback } = await connect()
  await api('logout', {})
  const google = vi.fn()
  vi.stubGlobal('fetch', google)
  expect((await api(callback, undefined, cookie)).status).toBe(403)
  expect(google).not.toHaveBeenCalled()
})
