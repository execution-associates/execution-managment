// The only simulated service is Access: it supplies a signed edge assertion and
// the public verification keys. Requests traverse a real local HTTPS proxy.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { startPilot } from './pilot-lib.mjs'

await mkdir('test-results', { recursive: true })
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
const { page, url, env, stop } = await startPilot(
  {
    ADMIN_EMAIL: owner,
    ACCESS_TEAM_DOMAIN: 'example.cloudflareaccess.com',
    ACCESS_AUD: 'preview',
  },
  {
    https: true,
    assertion,
    async fetch(target) {
      assert.equal(target, issuer + '/cdn-cgi/access/certs')
      return Response.json({ keys: [key] })
    },
  },
)
try {
  const provision = await page.request.post(url + '/api/login', { data: { token: env.ADMIN_TOKEN } })
  assert.equal(provision.status(), 200)
  assert.equal((await page.request.post(url + '/api/logout', { data: {} })).status(), 204)
  await page.setViewportSize({ width: 390, height: 844 })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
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
  await stop()
}
