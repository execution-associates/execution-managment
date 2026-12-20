import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'

const localProtocols = new Set(['about:', 'data:', 'blob:', 'file:'])

/** The Chrome binary to drive. Uses CHROME_PATH, then the installed system Google Chrome. */
export function chromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    chromium.executablePath(),
  ].filter(Boolean)
  const found = candidates.find((candidate) => existsSync(candidate))
  if (!found) throw new Error('No Chrome executable found. Install Google Chrome or set CHROME_PATH.')
  return found
}

export const chromeArgs = [
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-client-side-phishing-detection',
  '--disable-domain-reliability',
  '--no-default-browser-check',
  '--no-first-run',
  '--no-pings',
]

// Complete provider status for the intercepted component pilots. The live journeys
// exercise the real status endpoint and never import this as a network substitute.
export function integrationStatus(configured = {}, flags = {}) {
  return {
    configured: {
      cloudflare: false,
      resend: false,
      gmail: false,
      twilio: false,
      textlink: false,
      facebook: false,
      instagram: false,
      linkedin: false,
      x: false,
      stripe: false,
      composio: false,
      zernio: false,
      adaptlypost: false,
      robinreach: false,
      ...configured,
    },
    socialEnabled: false,
    automationEnabled: false,
    unsubscribeEnabled: false,
    ...flags,
  }
}

export function launchChromium() {
  return chromium.launch({ executablePath: chromeExecutable(), headless: true, args: chromeArgs })
}

// Ordinary pilots run against one local server. Any other browser request is a
// mistake or an attempted outbound action; abort it instead of reaching the network.
// Pilot-specific page.route handlers registered later still take precedence (Playwright
// runs the most recently added matching handler first).
function guardExternalRequests(page, origin) {
  return page.route(
    (url) => !localProtocols.has(url.protocol) && url.origin !== origin,
    (route) => route.abort('blockedbyclient'),
  )
}

function guardedBrowser(raw, origin) {
  return new Proxy(raw, {
    get(target, property) {
      if (property === 'newPage')
        return async (...args) => {
          const page = await target.newPage(...args)
          await guardExternalRequests(page, origin)
          return page
        }
      if (property === 'newContext')
        return async (...args) => {
          const context = await target.newContext(...args)
          await context.route(
            (url) => !localProtocols.has(url.protocol) && url.origin !== origin,
            (route) => route.abort('blockedbyclient'),
          )
          return context
        }
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

export async function navigateTo(page, name) {
  const button = (label) => page.getByRole('button', { name: label, exact: true })
  await page.locator('.topbar').waitFor()
  if (await button('Open navigation').isVisible()) await button('Open navigation').click()
  const target = page.locator('nav').getByRole('button', { name: new RegExp('^' + name + '(?: \\d+\\+?)?$') })
  if (!(await target.isVisible()) && (await button('More pages').isVisible()))
    await button('More pages').click()
  await target.click()
}

export async function startPilot(extraEnv = {}) {
  if (!existsSync('build/server.mjs')) throw new Error('Run npm run build before running pilots.')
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
    BETTER_AUTH_SECRET: secret(),
    MCP_TOKEN: secret(),
    ...(typeof extraEnv === 'function' ? await extraEnv({ url, dataDir }) : extraEnv),
    HOST: '127.0.0.1',
    PORT: port,
    PUBLIC_URL: url,
    ENVIRONMENT: 'development',
    DATA_DIR: dataDir,
  }
  const child = spawn(process.execPath, ['build/server.mjs'], {
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  let browser
  async function stop() {
    await browser?.close().catch(() => undefined)
    if (child.exitCode === null && child.signalCode === null) {
      child.kill()
      await once(child, 'exit')
    }
    await rm(dataDir, { recursive: true, force: true, maxRetries: 3 })
  }
  try {
    await Promise.race([
      once(child.stdout, 'data'),
      once(child, 'exit').then(() => {
        throw Error('VM exited')
      }),
    ])
    assert.equal((await fetch(url + '/api/health')).status, 200)
    browser = guardedBrowser(await launchChromium(), url)
    const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
    page.setDefaultTimeout(6000)
    await page.goto(url)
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
