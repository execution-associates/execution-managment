import { it, expect } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase, localFiles } from '../vm/storage.mjs'
import app from './runtime'
import { exportSite, inspect } from '../scripts/site-bridge.mjs'
import { run } from '../scripts/site-release.mjs'
import { parseRedirects } from './site-releases'
import { verifyDomains } from '../scripts/verify-domains.mjs'

const crm = 'https://crm.example.org',
  site = 'https://example.org',
  preview = 'https://preview.example.org'
const token = 'publish-test-only-'.repeat(3)
it('publishes and rolls back a 99-page site through the VM handler and CLI', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bundle-'))
  const DB = openDatabase(root)
  try {
    const env = {
      PUBLIC_URL: crm,
      WEBSITE_ORIGIN: site,
      WEBSITE_PREVIEW_ORIGIN: preview,
      WEBSITE_BUNDLES: 'true',
      WEBSITE_PUBLISH_TOKEN: token,
      DB,
      FILES: localFiles(root),
    }
    const fetchLocal = async (url, init) => app.fetch(new Request(url, init), env, {})
    const cli = (...args) => run([crm, ...args], env, fetchLocal)
    const src = join(root, 'source'),
      out = join(root, 'export')
    mkdirSync(src)
    writeFileSync(join(src, 'index.html'), '<title>Original</title><form novalidate data-send></form>')
    for (let i = 1; i <= 98; i++) {
      const folder = join(src, 'page-' + i)
      mkdirSync(folder)
      writeFileSync(join(folder, 'index.html'), '<title>Page ' + i + '</title>')
    }
    writeFileSync(join(src, '_redirects'), '/old /page-1/ 301\n/legacy/* /:splat 302')
    writeFileSync(join(src, 'sitemap.xml'), '<urlset/>')
    writeFileSync(join(src, 'robots.txt'), 'User-agent: *')
    writeFileSync(join(src, 'sample.mp4'), Buffer.from([0, 1, 2, 3, 4, 5]))
    writeFileSync(join(src, 'theme.css'), 'body{}')
    writeFileSync(join(src, 'app.js'), 'console.log(1)')
    const scan = inspect(src)
    expect(scan.warnings.some((w) => w.code === 'scripted-form')).toBe(true)
    exportSite(src, { out })
    expect(await cli('check', out)).toMatchObject({ files: 104 })
    const first = await cli('stage', out)
    expect(first.sealed).toBe(true)
    expect((await fetchLocal(site + '/')).status).toBe(404)
    await cli('preview', first.id, 'none')
    const staged = await fetchLocal(preview + '/')
    expect(staged.headers.get('X-Robots-Tag')).toContain('noindex')
    expect((await fetchLocal(preview + '/site/token')).status).toBe(404)
    expect((await fetchLocal(preview + '/api/website/releases', { method: 'POST' })).status).toBe(404)
    await cli('activate', first.id, 'none')
    const video = await fetchLocal(site + '/sample.mp4', { headers: { Range: 'bytes=1-3' } })
    expect(video.status).toBe(206)
    expect([...new Uint8Array(await video.arrayBuffer())]).toEqual([1, 2, 3])
    for (let i = 1; i <= 98; i++)
      expect(await (await fetchLocal(site + '/page-' + i + '/')).text()).toBe('<title>Page ' + i + '</title>')
    expect(await (await fetchLocal(site + '/')).text()).toContain('Original')
    for (const [path, to] of [
      ['/page-2', '/page-2/'],
      ['/page-1/index.html', '/page-1/'],
      ['/old', '/page-1/'],
      ['/legacy/page-8/', '/page-8/'],
      ['/index.html', '/'],
    ]) {
      const r = await fetchLocal(site + path + '?ref=1')
      expect(r.headers.get('Location')).toBe(site + to + '?ref=1')
    }
    for (const [path, type] of [
      ['/robots.txt', 'text/plain'],
      ['/sitemap.xml', 'application/xml'],
      ['/theme.css', 'text/css'],
      ['/app.js', 'text/javascript'],
    ]) {
      const resp = await fetchLocal(site + path)
      expect(resp.headers.get('content-type')).toContain(type)
      expect(resp.headers.get('Content-Security-Policy')).toContain("script-src 'self'")
      await resp.body.cancel()
    }
    // An alias serves the same release and keeps its visitors on its own address.
    const alias = 'https://www.example.net'
    expect((await fetchLocal(alias + '/')).status).toBe(421)
    env.WEBSITE_ALIAS_ORIGINS = 'https://other.example.net, ' + alias + ', ' + crm + ', not a url'
    const home = await fetchLocal(alias + '/')
    expect(home.status).toBe(200)
    expect(await home.text()).toContain('Original')
    expect((await fetchLocal(alias + '/old?ref=1')).headers.get('Location')).toBe(alias + '/page-1/?ref=1')
    expect((await fetchLocal(alias + '/page-2')).headers.get('Location')).toBe(alias + '/page-2/')
    expect((await fetchLocal(alias + '/api/workspace')).status).toBe(404)
    expect((await fetchLocal(alias + '/api/website/releases')).status).toBe(404)
    expect((await fetchLocal('https://unknown.example.net/')).status).toBe(421)
    expect((await fetchLocal('http://www.example.net/')).status).toBe(421)
    expect(await (await fetchLocal(crm + '/')).text()).not.toContain('Original')
    writeFileSync(join(out, 'public/index.html'), '<title>Next</title>')
    const upstream = []
    env.WEBSITE_PAGE_ORIGINS = JSON.stringify({ '/events': 'https://directory.example.net' })
    env.readPublicPage = async (url, signal) => {
      upstream.push(url.href)
      expect(signal).toBeInstanceOf(AbortSignal)
      return new Response('<title>Events</title>', {
        headers: { 'Content-Type': 'text/html', 'Set-Cookie': 'tracking=1' },
      })
    }
    const page = await fetchLocal(site + '/events/summit?private=yes', {
      headers: { Cookie: 'local=value', Authorization: 'Bearer fake' },
    })
    expect(page.headers.get('set-cookie')).toBe(null)
    expect(await page.text()).toBe('<title>Events</title>')
    expect((await fetchLocal(preview + '/events/summit')).status).toBe(404)
    expect((await fetchLocal(site + '/events-other')).status).toBe(404)
    expect(upstream).toEqual(['https://directory.example.net/events/summit'])
    env.WEBSITE_PAGE_ORIGINS = JSON.stringify({ '/events': crm })
    expect((await fetchLocal(site + '/events/summit')).status).toBe(502)
    const second = await cli('stage', out)
    await expect(cli('activate', second.id, 'none')).rejects.toThrow(/409/)
    await cli('activate', second.id, first.id)
    expect(await (await fetchLocal(site + '/')).text()).toContain('Next')
    await cli('activate', first.id, second.id)
    expect(await (await fetchLocal(site + '/')).text()).toContain('Original')
    await cli('activate', 'none', first.id)
    expect((await cli('status')).active).toBe(null)
  } finally {
    DB.close()
    rmSync(root, { recursive: true, force: true })
  }
}, 30000)
it('rejects protocol-relative redirects and unsupported wildcard patterns', () => {
  for (const value of ['/old //external.test', '/old /\\bad', '/foo/*/x /new', '/mcp /some', '/new /a 200'])
    expect(() => parseRedirects(value)).toThrow()
})
it('can skip the externally routed MCP check without relaxing CRM asset isolation', async () => {
  const requested = []
  await verifyDomains(
    crm,
    site,
    async (url) => {
      requested.push(url)
      return new Response('<script src="/assets/app.js"></script>', {
        status: url.startsWith(crm) || url === site + '/' ? 200 : 404,
      })
    },
    { allowExternalMcp: true },
  )
  expect(requested).not.toContain(site + '/mcp')
  expect(requested).toContain(site + '/api/workspace')
})
