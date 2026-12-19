import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { startPilot } from './pilot-lib.mjs'
import { saveFirstAccess } from './first-access.mjs'
const email = 'owner@example.org'
const password = randomBytes(24).toString('base64url')
let temporary
const { url, page, stop } = await startPilot(async ({ url, dataDir }) => {
  const { filename, verifier } = await saveFirstAccess(url, email, dataDir)
  const file = join(dataDir, filename)
  temporary = (await readFile(file, 'utf8')).match(/Temporary password\r?\n(\S+)/)[1]
  await unlink(file)
  return { FIRST_ADMIN_SETUP: verifier }
})
try {
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(url + '/#first')
  await page.reload()
  await page.getByRole('heading', { name: 'Set up your sign-in' }).waitFor()
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
  await page.getByLabel('Email address').fill(email)
  await page.getByLabel('Temporary password', { exact: true }).fill(temporary)
  await page.getByLabel('New password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Save password and sign in' }).click()
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.welcome').waitFor()
  assert.equal(
    (
      await page.request.post(url + '/api/login', {
        data: { email, setupPassword: temporary, passphrase: password },
      })
    ).status(),
    401,
  )
  await page.request.post(url + '/api/logout', { data: {} })
  await page.goto(url)
  await page.getByLabel('Email address').fill(email)
  await page.getByLabel('Passphrase').fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.locator('.welcome').waitFor()
  assert.deepEqual(errors, [])
  console.log('First sign-in, replay protection and ordinary owner sign-in passed on mobile.')
} finally {
  await stop()
}
