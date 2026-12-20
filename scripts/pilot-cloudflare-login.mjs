// The only simulated service is Access: it supplies a signed edge assertion and
// the public verification keys. Browser requests use the real Worker and SQLite.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempDisposableSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { openDatabase, localFiles } from '../vm/storage.mjs'
import { launchChromium } from './pilot-lib.mjs'

await mkdir('test-results', { recursive: true })
const scratch = mkdtempDisposableSync(resolve('test-results/cloudflare-login-'))
const origin = 'https://preview.example.org'
const issuer = 'https://example.cloudflareaccess.com'
const owner = 'admin@example.org'
const { privateKey, publicKey } = await generateKeyPair('RS256')
const header = { kid: 'ephemeral', alg: 'RS256' }
const assertion = await new SignJWT({ type: 'app', email: owner })
  .setProtectedHeader(header)
  .setSubject('test-owner')
  .setIssuer(issuer)
  .setAudience('preview')
  .setIssuedAt()
  .setExpirationTime('10m')
  .sign(privateKey)
const key = { ...(await exportJWK(publicKey)), ...header }
const browser = await launchChromium()
const env = {
  DB: openDatabase(scratch.path),
  FILES: localFiles(scratch.path),
  PUBLIC_URL: origin,
  ADMIN_EMAIL: owner,
  ADMIN_TOKEN: randomUUID(),
  BETTER_AUTH_SECRET: randomUUID(),
  ACCESS_TEAM_DOMAIN: 'example.cloudflareaccess.com',
  ACCESS_AUD: 'preview',
}
try {
  const outfile = join(scratch.path, 'runtime.mjs')
  await build({
    entryPoints: ['worker/runtime.ts'],
    outfile,
    platform: 'node',
    format: 'esm',
    bundle: true,
    packages: 'external',
  })
  globalThis.fetch = async (url) => {
    assert.equal(String(url), issuer + '/cdn-cgi/access/certs')
    return Response.json({ keys: [key] })
  }
  const { default: app } = await import(pathToFileURL(outfile).href)
  const provision = await app.fetch(
    new Request(origin + '/api/login', {
      method: 'POST',
      headers: { origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: env.ADMIN_TOKEN }),
    }),
    env,
    {},
  )
  assert.equal(provision.status, 200)
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) return route.abort()
    if (!url.pathname.startsWith('/api/')) {
      const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1)
      return route.fulfill({ path: join('dist', name) })
    }
    const headers = new Headers(await request.allHeaders())
    headers.set('cf-access-jwt-assertion', assertion)
    const response = await app.fetch(
      new Request(url, { method: request.method(), headers, body: request.postDataBuffer() }),
      env,
      {},
    )
    return route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    })
  })
  await page.goto(origin)
  const login = page.getByRole('button', { name: 'Continue with Cloudflare' })
  await login.waitFor()
  await page.screenshot({ path: 'test-results/cloudflare-login.png' })
  await login.click()
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.welcome').waitFor()
  await page.reload()
  await page.locator('.welcome').waitFor()
  await page.getByRole('button', { name: /Profile and appearance/ }).click()
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await login.waitFor()
  assert.deepEqual(errors, [])
  console.log('Cloudflare browser login, Better Auth session persistence and sign-out passed.')
} finally {
  await browser.close()
  env.DB.close()
  scratch.remove()
}
