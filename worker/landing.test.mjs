import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import runtime from './runtime'
import { openDatabase } from '../vm/storage.mjs'
import { publicAddress } from '../vm/public-page.mjs'
import { defaultWebsite } from '../src/website-template'
const crm = 'https://crm.example.org',
  site = 'https://example.org'
let env, dir, cookie
function send(path, body, host = crm, headers = {}) {
  return runtime.fetch(
    new Request(host + path, {
      method: body ? 'POST' : 'GET',
      headers: { Origin: host, 'Content-Type': 'application/json', cookie: cookie || '', ...headers },
      body: body ? JSON.stringify(body) : undefined,
    }),
    env,
    {},
  )
}
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'crm-pages-'))
  env = {
    DB: openDatabase(dir),
    ADMIN_TOKEN: crypto.randomUUID(),
    MCP_TOKEN: crypto.randomUUID(),
    PUBLIC_URL: crm,
    WEBSITE_ORIGIN: site,
  }
  cookie = (await send('/api/login', { token: env.ADMIN_TOKEN })).headers.get('set-cookie').split(';')[0]
})
afterEach(() => {
  env.DB.close()
  rmSync(dir, { recursive: true, force: true })
})
async function tool(name, args = {}) {
  const res = await send(
    '/mcp',
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    crm,
    { Authorization: 'Bearer ' + env.MCP_TOKEN },
  )
  const { result, error } = await res.json()
  return error || JSON.parse(result.content[0].text)
}
it('builds isolated campaign pages, routes the lead and prevents cross-page form replay', async () => {
  const snapshot = await (await send('/api/workspace')).json()
  const draft = {
    ...defaultWebsite('Acme', snapshot.memberId),
    headline: 'Book a tour',
    bookings: true,
    heroColor: '#00aaff',
    sections: [{ heading: 'Benefits', body: 'Safe <script>alert()</script>' }],
  }
  const admin = '/api/website?page='
  const publish = { action: 'publish', revision: 0, draft }
  expect((await send(admin + 'Bad!', publish)).status).toBe(400)
  expect(
    (await send(admin + 'offer', { ...publish, draft: { ...draft, heroColor: '</style>' } })).status,
  ).toBe(400)
  expect((await send(admin + 'offer', publish)).status).toBe(200)
  expect((await send(admin + 'offer', publish)).status).toBe(409)
  expect((await send(admin + 'other', publish)).status).toBe(200)
  expect((await send('/', null, site)).status).toBe(404)
  expect((await send('/landing/offer')).headers.get('Location')).toBe(site + '/landing/offer')
  const html = await (await send('/landing/offer', null, site)).text()
  expect(html).toContain('action="/landing/offer/submit"')
  expect(html).toContain('Safe &lt;script&gt;')
  const token = html.match(/name="token" value="([^"]+)"/)[1]
  const post = (key) =>
    runtime.fetch(
      new Request(site + '/landing/' + key + '/submit', {
        method: 'POST',
        headers: { Origin: site },
        body: new URLSearchParams({
          token,
          name: 'Visitor',
          email: 'visitor@example.org',
          message: 'New lead',
        }),
      }),
      env,
      {},
    )
  expect((await post('other')).status).toBe(400)
  expect((await post('offer')).status).toBe(303)
  expect((await post('offer')).status).toBe(303)
  expect((await (await send(admin + 'other')).json()).inquiries).toHaveLength(0)
  const list = await (await send('/api/website/pages')).json()
  expect(list.pages[0]).toMatchObject({ id: 'offer', leads: 1 })
  expect((await send(admin + 'offer', { action: 'unpublish', revision: 1 })).status).toBe(200)
  expect((await send('/landing/offer', null, site)).status).toBe(404)
  expect((await send('/landing/other', null, site)).status).toBe(200)
})
it('offers public static guide links and scoped MCP drafting with no overwrite or publish', async () => {
  const guide = await send('/agent/modules/migration', undefined, crm, { cookie: '' })
  expect(guide.status).toBe(200)
  expect(await guide.text()).toContain('site-bridge')
  expect((await send('/agent/modules/migration', null, site)).status).toBe(404)
  expect((await tool('module_catalog')).code).toBe(-32602)
  expect((await tool('draft_landing_page')).code).toBe(-32602)
  env.MCP_SCOPES = 'modules:read website:draft'
  expect((await tool('module_catalog')).length).toBeGreaterThan(6)
  expect((await tool('module_guide', { id: 'agency' })).url).toBe(crm + '/agent/modules/agency')
  const args = {
    slug: 'trial',
    copy: { headline: 'Join', introduction: 'Start now', action: 'Contact', published: true, bookings: true },
  }
  expect((await tool('draft_landing_page', args)).status).toBe('draft')
  expect((await tool('draft_landing_page', args)).error).toBeTruthy()
  const settings = await (await send('/api/website?page=trial')).json()
  expect(settings.draft.bookings).toBe(false)
  expect(settings.draft).not.toHaveProperty('published')
  expect((await send('/landing/trial', null, site)).status).toBe(404)
})
it('reads public HTML with bounded redirects, refusing credentials, private hosts, non-HTML and untrusted origins', async () => {
  const read = vi.fn()
  env.readPublicPage = read
  const endpoint = '/api/website/read',
    url = 'https://public.example.org/'
  for (const value of [
    crm,
    'https://localhost',
    'https://127.0.0.1',
    'https://[::1]',
    'http://public.example.org',
    'https://user@public.example.org',
    'https://public.example.org?token=value',
    'https://public.example.org:9090',
  ])
    expect((await send(endpoint, { url: value })).status).toBe(400)
  expect((await send(endpoint, { url }, crm, { cookie: '' })).status).toBe(401)
  expect((await send(endpoint, { url }, crm, { Origin: site })).status).toBe(403)
  expect(read).not.toHaveBeenCalled()
  read.mockResolvedValueOnce(Response.redirect('https://127.0.0.1/'))
  expect((await send(endpoint, { url })).status).toBe(422)
  expect(read).toHaveBeenCalledOnce()
  read.mockResolvedValueOnce(Response.json({ private: 'ignored' }))
  expect((await send(endpoint, { url })).status).toBe(422)
  read
    .mockResolvedValueOnce(Response.redirect(url + 'about'))
    .mockResolvedValueOnce(
      new Response('<h1>Public</h1>', { headers: { 'Content-Type': 'text/html; charset=UTF-8' } }),
    )
  const page = await send(endpoint, { url })
  expect(page.headers.get('content-type')).toContain('application/json')
  expect(await page.json()).toEqual({ source: url + 'about', html: '<h1>Public</h1>' })
  for (const ip of [
    '127.0.0.1',
    '10.1.2.3',
    '100.64.0.1',
    '169.254.169.254',
    '192.168.1.1',
    '172.31.0.20',
    '::1',
    '168.63.129.16',
    '224.0.0.1',
  ])
    expect(publicAddress(ip)).toBe(false)
  expect(publicAddress('1.1.1.1')).toBe(true)
})

it('requires a separate reports grant and refuses person-level breakdowns', async () => {
  const args = { source: 'contacts', group: 'total', formula: 'contacts' }
  expect((await tool('integration_setup', { provider: 'reports' })).instructions).toContain(
    'Excel & connections',
  )
  env.MCP_SCOPES = 'deals:read modules:read'
  expect((await tool('run_report', args)).code).toBe(-32602)
  env.MCP_SCOPES = 'reports:read'
  expect(await tool('run_report', args)).toMatchObject({ items: [{ label: 'Total', result: 0 }] })
  expect((await tool('run_report', { ...args, group: 'company' })).error).toBeTruthy()
  expect((await tool('run_report', { source: 'deals', group: 'owner', formula: 'value' })).error).toBeTruthy()
  expect((await tool('run_report', { ...args, formula: 'contactName' })).error).toBeTruthy()
  expect((await tool('list_contacts')).code).toBe(-32602)
})
