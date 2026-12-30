import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'

export async function navigateTo(page, name) {
  const button = (label) => page.getByRole('button', { name: label, exact: true })
  await page.locator('.topbar').waitFor()
  // The topbar persists across resizes. Wait for Navigation's media query
  // subscription to replace its children before choosing a menu.
  if (await page.evaluate(() => matchMedia('(max-width: 1000px)').matches)) {
    await button('Open navigation').click()
  } else {
    await page.locator('nav.horizon, .rail nav').waitFor()
  }
  const target = page.locator('nav').getByRole('button', { name: new RegExp('^' + name + '(?: \\d+\\+?)?$') })
  if (!(await target.isVisible()) && (await button('More pages').isVisible()))
    await button('More pages').click()
  await target.click()
}

export async function startPilot(extraEnv = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'execution-pilot-'))
  const reservation = createServer().listen(0, '127.0.0.1')
  await once(reservation, 'listening')
  const port = String(reservation.address().port)
  await new Promise((resolve) => reservation.close(resolve))
  const url = 'http://127.0.0.1:' + port
  const secret = () => randomBytes(32).toString('hex')
  const env = {
    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
    INBOUND_EMAIL_SECRET: secret(),
    ADMIN_TOKEN: secret(),
    CREDENTIALS_KEY: secret(),
    MCP_TOKEN: secret(),
    ...(typeof extraEnv === 'function' ? await extraEnv({ url, dataDir }) : extraEnv),
    HOST: '127.0.0.1',
    PORT: port,
    PUBLIC_URL: url,
    ENVIRONMENT: 'development',
    DATA_DIR: dataDir,
  }
  // Bundle installations require two HTTPS origins. Emulate TLS termination
  // on the loopback-only server, preserving the production origin checks.
  if (env.WEBSITE_ORIGIN) env.PUBLIC_URL = url.replace(/^http:/, 'https:')
  const stopWorker =
    process.env.CRM_E2E_TARGET === 'cloudflare'
      ? await (await import('./pilot-cloudflare.mjs')).cloudPilot(env)
      : undefined
  const child = stopWorker
    ? undefined
    : spawn(process.execPath, ['build/server.mjs'], {
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'inherit'],
      })
  let browser
  async function stop() {
    await browser?.close()
    if (stopWorker) await stopWorker()
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill()
      await once(child, 'exit')
    }
    await rm(dataDir, { recursive: true, force: true, maxRetries: 3 })
  }
  try {
    if (child)
      await Promise.race([
        once(child.stdout, 'data'),
        once(child, 'exit').then(() => {
          throw Error('VM exited')
        }),
      ])
    assert.equal((await fetch(url + '/api/health')).status, 200)
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true })
    const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
    page.setDefaultTimeout(6000)
    if (env.WEBSITE_ORIGIN) {
      await page.route(env.PUBLIC_URL + '/**', async (route) => {
        const response = await route.fetch({
          url: route
            .request()
            .url()
            .replace(/^https:/, 'http:'),
        })
        await route.fulfill({ response })
      })
    }
    await page.goto(env.PUBLIC_URL)
    await page.getByText('Welcome back').waitFor()
    async function admin() {
      await page.getByRole('button', { name: 'Admin sign in' }).click()
      await page.getByLabel('Admin token').fill(env.ADMIN_TOKEN)
      await page.getByRole('button', { name: 'Sign in', exact: true }).click()
      await page.getByText('Use my AI agent').waitFor()
    }
    return { url, env, browser, page, admin, stop, dataDir }
  } catch (e) {
    await stop()
    throw e
  }
}
