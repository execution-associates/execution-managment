import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { startPilot } from './pilot-lib.mjs'
import { saveFirstAccess } from './first-access.mjs'
const email = 'owner@example.org'
const replacement = randomBytes(24).toString('base64url')
let password
const { url, page, stop } = await startPilot(async ({ url, dataDir }) => {
  const { filename, verifier } = await saveFirstAccess(url, email, dataDir)
  const file = join(dataDir, filename)
  password = (await readFile(file, 'utf8')).match(/Password\r?\n(\S+)/)[1]
  await unlink(file)
  return { FIRST_ADMIN_SETUP: verifier }
})
try {
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(url + '/#first')
  await page.reload()
  await page.getByRole('heading', { name: 'Sign in to your workspace' }).waitFor()
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
  const signIn = async (value) => {
    await page.getByLabel('Email address').fill(email)
    assert.equal(await page.locator('input[type=password]').count(), 1)
    await page.getByLabel('Password', { exact: true }).fill(value)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  }
  const signOut = async () => {
    await page.request.post(url + '/api/logout', { data: {} })
    await page.goto(url)
    await page.getByText('Welcome back').waitFor()
  }
  await signIn(password)
  const source = page.locator('.source-guide')
  await source.getByText(/Keep your CRM code on GitHub/).click()
  await source.getByText('Read the prompt').click()
  assert.match(await source.innerText(), /installed official revision/)
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
  await source.getByText(/Keep your CRM code on GitHub/).click()
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.welcome').waitFor()
  await signOut()
  await signIn(password)
  await page.locator('.welcome').waitFor()
  await page.getByRole('button', { name: /Profile and appearance/ }).click()
  await page.getByRole('button', { name: 'Change password' }).click()
  await page.getByLabel('Current password').fill(password)
  await page.getByLabel('New password').fill(replacement)
  await page.getByLabel('Confirm password').fill(replacement)
  await page.getByRole('button', { name: 'Save password' }).click()
  await page.getByText(/Password updated/).waitFor()
  await signOut()
  await signIn(password)
  await page.getByText('Check your email and password.').waitFor()
  await signIn(replacement)
  await page.locator('.welcome').waitFor()
  assert.deepEqual(errors, [])
  console.log('Reusable owner password and voluntary profile change passed on mobile.')
} finally {
  await stop()
}
