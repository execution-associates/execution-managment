import { existsSync } from 'node:fs'
import { startHost } from '../e2e/host.mjs'
import { chromium } from 'playwright-core'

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

function launchChromium() {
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
  const tls = origin.startsWith('https:') ? { ignoreHTTPSErrors: true } : {}
  return new Proxy(raw, {
    get(target, property) {
      if (property === 'newPage')
        return async (...args) => {
          const page = await target.newPage({ ...tls, ...args[0] })
          await guardExternalRequests(page, origin)
          return page
        }
      if (property === 'newContext')
        return async (...args) => {
          const context = await target.newContext({ ...tls, ...args[0] })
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

export async function startPilot(extraEnv = {}, options = {}) {
  const host = await startHost(extraEnv, options)
  const { url, env } = host
  let browser
  async function stop() {
    await browser?.close().catch(() => undefined)
    await host.stop()
  }
  try {
    browser = guardedBrowser(await launchChromium(), url)
    const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
    page.setDefaultTimeout(12000)
    await page.goto(url)
    await page.getByText('Welcome back').waitFor()
    async function admin() {
      await page.getByRole('button', { name: 'Admin sign in' }).click()
      await page.getByLabel('Admin token').fill(env.ADMIN_TOKEN)
      await page.getByRole('button', { name: 'Sign in', exact: true }).click()
      await page.getByText('Use my AI agent').waitFor()
    }
    return { ...host, browser, page, admin, stop }
  } catch (e) {
    await stop()
    throw e
  }
}
