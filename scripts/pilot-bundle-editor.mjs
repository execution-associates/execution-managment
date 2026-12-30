// Drives the hosted page editor in a real browser against the Worker code. Every request is answered in
// this process with synthetic pages, so no server, network or account is used.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build as bundle } from 'esbuild'
import { build as buildWeb } from 'vite'
import { chromium } from 'playwright-core'

const crm = 'https://crm.example.org'
const site = 'https://example.org'
const root = mkdtempSync(join(tmpdir(), 'bundle-pilot-'))
const web = join(root, 'dist')
const html = `<!doctype html><html><head><title>Synthetic studio</title><link rel="stylesheet" href="/css/site.css">
<script src="/app.js"></script></head><body onload="document.title='Ran'">
<header><nav><a class="link" href="/about/">About</a></nav></header><main>
<section id="hero"><h1>Synthetic studio</h1><p class="lead">Clay for <em>every</em> table</p><a class="cta" href="/about/" onclick="document.title='Ran'">Plan a visit</a></section>
<section id="story"><h2>Our story</h2><p>Started small.</p><img src="/img/dot.svg" alt="Dot"></section>
<section id="contact"><h2>Contact</h2><form action="/site/submit" method="post"><input name="email"><button>Send note</button></form></section>
</main><script>document.title='Ran'</script></body></html>`
const files = {
  '/index.html': html,
  '/about/index.html': '<!doctype html><title>About</title><main><h1>About us</h1></main>',
  '/css/site.css':
    'body{margin:0;font:18px/1.5 sans-serif}section{padding:60px;min-height:260px}h1{text-transform:uppercase}.cta{background:linear-gradient(#111,#444);color:#fff;padding:10px}.lead{opacity:0}#story{background:url(../img/dot.svg)}',
  '/img/dot.svg':
    '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="80"><rect width="200" height="80" fill="teal"/></svg>',
  '/app.js': "document.title='Ran'",
}
let browser, DB
try {
  await Promise.all([
    buildWeb({ logLevel: 'error', build: { outDir: web, emptyOutDir: true } }),
    bundle({
      stdin: {
        contents: `export { default as app } from './worker/runtime'; export { openDatabase, localFiles } from './vm/storage.mjs'; export { initializeWorkspace } from './worker/platform'`,
        resolveDir: process.cwd(),
      },
      outfile: join(root, 'app.mjs'),
      platform: 'node',
      bundle: true,
      format: 'esm',
      logLevel: 'error',
    }),
  ])
  const { app, openDatabase, localFiles, initializeWorkspace } = await import(
    pathToFileURL(join(root, 'app.mjs'))
  )
  DB = openDatabase(join(root, 'data'))
  const FILES = localFiles(join(root, 'data'))
  const headers = Object.fromEntries(
    readFileSync('public/_headers', 'utf8')
      .split(/\r?\n/)
      .slice(1)
      .filter((line) => line.includes(':'))
      .map((line) => [line.slice(0, line.indexOf(':')).trim(), line.slice(line.indexOf(':') + 1).trim()]),
  )
  const types = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2',
  }
  const env = {
    PUBLIC_URL: crm,
    WEBSITE_ORIGIN: site,
    WEBSITE_BUNDLES: 'true',
    ADMIN_EMAIL: 'admin@example.org',
    DB,
    FILES,
    ASSETS: {
      async fetch(request) {
        const { pathname } = new URL(request.url)
        const file = pathname === '/' ? '/index.html' : pathname
        try {
          return new Response(readFileSync(join(web, file)), {
            headers: { ...headers, 'Content-Type': types[extname(file)] ?? 'application/octet-stream' },
          })
        } catch {
          return new Response(null, { status: 404 })
        }
      },
    },
  }
  const { workspace } = await initializeWorkspace(env)
  const session = 's'.repeat(43)
  await DB.prepare(
    'INSERT INTO member_sessions(token_hash,member_id,member_email,created_at,expires_at) VALUES(?,?,?,?,?)',
  )
    .bind(
      createHash('sha256').update(session).digest('hex'),
      workspace.members[0].id,
      'admin@example.org',
      'now',
      '2999-01-01',
    )
    .run()
  const release = randomUUID()
  await DB.prepare('INSERT INTO site_releases VALUES(?,?,?,?,1)').bind(release, 'now', 5, '[]').run()
  for (const [path, content] of Object.entries(files)) {
    const object = randomUUID()
    await FILES.put(`website/releases/${release}/${object}`, Buffer.from(content))
    await DB.prepare('INSERT INTO site_assets VALUES(?,?,?,?)')
      .bind(release, path, object, Buffer.byteLength(content))
      .run()
  }
  await DB.prepare('UPDATE site_channels SET active=? WHERE id=1').bind(release).run()

  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true })
  const context = await browser.newContext({ viewport: { width: 1440, height: 920 }, baseURL: crm })
  await context.addCookies([
    {
      name: 'execution_session',
      value: session,
      domain: 'crm.example.org',
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'Strict',
    },
  ])
  const outside = []
  await context.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (![crm, site].includes(url.origin)) {
      outside.push(url.href)
      return route.abort()
    }
    const response = await app.fetch(
      new Request(url, {
        method: request.method(),
        headers: await request
          .allHeaders()
          .then((all) => Object.fromEntries(Object.entries(all).filter(([name]) => !name.startsWith(':')))),
        body: request.postDataBuffer() ?? undefined,
      }),
      env,
      { waitUntil() {} },
    )
    await route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    })
  })
  const page = await context.newPage()
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  const publicPage = async () => (await app.fetch(new Request(site + '/'), env, {})).text()
  const frame = page.frameLocator('iframe[title="Website page preview"]')

  await page.goto(crm)
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.welcome').waitFor()
  await click('Website builder')
  await page.locator('.website-library-pages li', { hasText: '/about/' }).waitFor()
  await page
    .locator('.website-library-pages li', { hasText: 'Homepage' })
    .getByRole('button', { name: 'Edit visually' })
    .click()

  const heading = frame.locator('h1')
  await heading.click()
  await page.keyboard.press('Control+a')
  await page.keyboard.type('Clay <b>club</b>')
  assert.equal(await page.getByLabel('Selected text').inputValue(), 'Clay <b>club</b>', 'keeps typed case')
  assert.equal(
    await heading.evaluate((node) => getComputedStyle(node).textTransform),
    'uppercase',
    'page CSS loads',
  )
  assert.match(
    await frame.locator('#story').evaluate((node) => getComputedStyle(node).backgroundImage),
    /bundle-editor\?release=/,
  )
  assert.ok(await frame.locator('#story img').evaluate((node) => node.naturalWidth > 0), 'page images load')
  assert.equal(
    await frame.locator('html').evaluate((node) => node.ownerDocument.title),
    'Synthetic studio',
    'no page script ran',
  )

  const size = page.getByLabel('Font size in pixels')
  await size.fill('52')
  await size.press('Enter')
  await page.getByLabel('Element text color').fill('#2255ff')
  assert.deepEqual(
    await heading.evaluate((node) => [getComputedStyle(node).fontSize, getComputedStyle(node).color]),
    ['52px', 'rgb(34, 85, 255)'],
  )
  const drag = async (name, x, y) => {
    const box = await frame.getByRole('button', { name }).boundingBox()
    await page.mouse.move(box.x + 14, box.y + 14)
    await page.mouse.down()
    await page.mouse.move(box.x + 14 + x, box.y + 14 + y, { steps: 8 })
    await page.mouse.up()
  }
  await drag('Drag to resize', -200, 0)
  const width = Number(await page.getByLabel('Element width').inputValue())
  assert.ok(width >= 20 && width < 90, 'resized to ' + width)
  await click('Undo page change')
  assert.ok(Number(await page.getByLabel('Element width').inputValue()) > width)
  await click('Redo page change')
  assert.equal(Number(await page.getByLabel('Element width').inputValue()), width)

  // Links select instead of navigating, and a gradient gives way to the chosen fill.
  await frame.locator('.cta').click()
  await page.getByLabel('Element background').fill('#aa3300')
  assert.deepEqual(
    await frame
      .locator('.cta')
      .evaluate((node) => [getComputedStyle(node).backgroundImage, getComputedStyle(node).backgroundColor]),
    ['none', 'rgb(170, 51, 0)'],
  )
  await frame.getByRole('button', { name: 'Send note' }).click()
  await page.keyboard.press('End')
  await page.keyboard.type(' now')
  assert.equal(await page.getByLabel('Selected text').inputValue(), 'Send note now')
  assert.equal(await frame.locator('.lead').evaluate((node) => getComputedStyle(node).opacity), '0')
  await click('Show content hidden by animations')
  assert.equal(await frame.locator('.lead').evaluate((node) => getComputedStyle(node).opacity), '1')

  const order = () => frame.locator('main > section').evaluateAll((list) => list.map((node) => node.id))
  await click('Move Contact up')
  assert.deepEqual(await order(), ['hero', 'contact', 'story'])
  await frame.locator('#hero').click({ position: { x: 300, y: 8 } })
  const grip = await frame.getByRole('button', { name: 'Drag to move section' }).boundingBox()
  const next = await frame.locator('#contact').boundingBox()
  await drag('Drag to move section', 0, next.y + next.height / 2 + 30 - grip.y - 14)
  assert.deepEqual(await order(), ['contact', 'hero', 'story'])
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT })

  assert.equal(await publicPage(), html, 'nothing is public before publishing')
  await click('Save draft')
  await page.getByText('Draft saved.').waitFor()
  assert.equal(await publicPage(), html, 'a draft stays private')
  await click('Publish changes')
  await page.getByText('Published.').waitFor()
  const live = await publicPage()
  assert.match(
    live,
    /<h1 style="font-size:52px!important;width:\d+%!important[^"]*">Clay &lt;b&gt;club&lt;\/b&gt;<\/h1>/,
  )
  assert.match(
    live,
    /<a style="background-color:#aa3300!important;background-image:none!important" class="cta" href="\/about\/" onclick="document.title='Ran'">/,
  )
  assert.match(
    live,
    /<form action="\/site\/submit" method="post"><input name="email"><button>Send note now<\/button>/,
  )
  assert.ok(
    live.indexOf('id="contact"') < live.indexOf('id="hero"') &&
      live.indexOf('id="hero"') < live.indexOf('id="story"'),
  )
  assert.doesNotMatch(live, /data-cf|cf-text|cf-handle|contenteditable/)

  // Another administrator's save produces a conflict that keeps local work.
  await DB.prepare('UPDATE bundle_edits SET revision=revision+1').run()
  await frame.locator('#story h2').click()
  await page.keyboard.press('Control+a')
  await page.keyboard.type('Our past')
  await click('Save draft')
  await page.getByText('Someone else changed this page').waitFor()
  await click('Check again, keep my changes')
  assert.equal(await frame.locator('#story h2').textContent(), 'Our past')
  await click('Save draft')
  await page.getByText('Draft saved.').waitFor()

  await page.setViewportSize({ width: 375, height: 812 })
  assert.ok(
    await page.locator('.website-builder-left').evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
  )
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT.replace('.png', '-phone.png') })
  await click('Restore original page')
  await click('Restore the live page')
  await page.getByText('The original page is live again.').waitFor()
  assert.equal(await publicPage(), html)
  await click('Undo page change')
  assert.equal(await frame.locator('#story h2').textContent(), 'Our past')
  page.once('dialog', (dialog) => dialog.accept())
  await click('All pages')
  await page.locator('.website-library-pages').waitFor()
  assert.deepEqual(errors, [])
  assert.deepEqual(outside, [])
  console.log(
    'Passed hosted page text, resize, color, order, undo, draft isolation, publish, conflict and restore.',
  )
} finally {
  await browser?.close()
  DB?.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 3 })
}
