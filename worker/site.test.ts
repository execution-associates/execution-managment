import { readFile, readdir } from 'node:fs/promises'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Snapshot } from '../src/model'
import { defaultWebsite, type WebsiteSettings } from '../src/website-template'
import { handleWebsite } from './site'
import type { Env } from './platform'

const crmOrigin = 'https://crm.example.org'
const siteOrigin = 'https://example.org'
const aliasOrigin = 'https://alias.example.net'
const adminToken = 'website-tests-local-administrator-token'
let runtime: Miniflare

beforeAll(async () => {
  const bundled = await build({
    entryPoints: ['worker/cloudflare.ts'],
    external: ['cloudflare:sockets'],
    bundle: true,
    format: 'esm',
    write: false,
  })
  runtime = new Miniflare({
    enableDevRegistry: false,
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          name: 'website-test',
          compatibilityDate: '2026-12-01',
          manifest: {
            mainModule: 'worker.js',
            modules: { 'worker.js': { type: 'esm', contents: bundled.outputFiles[0].text } },
          },
          env: {
            DB: { type: 'd1', id: 'website-test' },
            FILES: { type: 'r2', name: 'website-test' },
            PUBLIC_URL: { type: 'text', value: crmOrigin },
            WEBSITE_ORIGIN: { type: 'text', value: siteOrigin },
            WEBSITE_ALIAS_ORIGINS: { type: 'text', value: aliasOrigin },
            ADMIN_TOKEN: { type: 'text', value: adminToken },
            WEBSITE_BUNDLES: { type: 'text', value: 'true' },
            WEBSITE_PUBLISH_TOKEN: { type: 'text', value: 'publish-test-only-'.repeat(3) },
            WEBSITE_PREVIEW_ORIGIN: { type: 'text', value: 'https://preview.example.org' },
          },
        },
      },
    ],
  })
  const database = await runtime.getD1Database('DB')
  const migration = await Promise.all(
    (await readdir('migrations'))
      .filter((name) => name.endsWith('.sql'))
      .sort()
      .map((name) => readFile('migrations/' + name, 'utf8')),
  )
  await database.batch(
    migration
      .join('\n')
      .split(';')
      .map((sql) => sql.trim())
      .filter(Boolean)
      .map((sql) => database.prepare(sql)),
  )
}, 20_000)

afterAll(async () => {
  await runtime?.dispose()
})

async function adminRequest(path: string, method = 'GET', body?: unknown, cookie?: string) {
  return runtime.dispatchFetch(crmOrigin + path, {
    method,
    headers: {
      Origin: crmOrigin,
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

async function getForm() {
  const response = await runtime.dispatchFetch(siteOrigin + '/')
  expect(response.status).toBe(200)
  expect(response.headers.get('Content-Security-Policy')).toContain("default-src 'none'")
  expect(response.headers.get('Cache-Control')).toBe('no-store')
  expect(response.headers.get('Referrer-Policy')).toBe('same-origin')
  const html = await response.text()
  const token = html.match(/name="token" value="([^"]+)"/)?.[1]
  expect(token).toBeTruthy()
  return { html, token: token! }
}

function submitForm(token: string, fields: Record<string, string> = {}, origin = siteOrigin) {
  return runtime.dispatchFetch(siteOrigin + '/site/submit', {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: origin },
    body: new URLSearchParams({
      token,
      name: 'Test Visitor',
      email: 'visitor@example.net',
      message: 'Website submission',
      ...fields,
    }).toString(),
  })
}

describe('CRM website', () => {
  it('isolates both hosts and publishes, captures, confirms, and unpublishes a site', async () => {
    expect((await runtime.dispatchFetch(siteOrigin + '/')).status).toBe(404)
    expect((await adminRequest('/api/website')).status).toBe(401)
    const login = await adminRequest('/api/login', 'POST', { token: adminToken })
    expect(login.status).toBe(200)
    const cookie = login.headers.get('Set-Cookie')!.split(';')[0]
    expect(login.headers.get('Set-Cookie')).not.toContain('Domain=')
    for (const path of [
      '/api/workspace',
      '/api/providers/google/callback',
      '/api/website',
      '/mcp',
      '/assets/app.js',
    ]) {
      expect((await runtime.dispatchFetch(siteOrigin + path, { headers: { Cookie: cookie } })).status).toBe(
        404,
      )
    }
    expect((await runtime.dispatchFetch('https://unexpected.example.org/api/health')).status).toBe(421)

    const response = await adminRequest('/api/workspace', 'GET', undefined, cookie)
    const snapshot = (await response.json()) as Snapshot
    const workspace = snapshot.workspace
    workspace.company = 'Website Company'
    workspace.rules = [
      {
        id: 'external',
        enabled: true,
        name: 'Email',
        trigger: 'deal.created',
        channel: 'email',
        provider: 'cloudflare',
        subject: 'Deal',
        stageId: '',
        body: 'New',
        delayMinutes: 0,
      },
      {
        id: 'internal',
        enabled: true,
        name: 'Chat',
        trigger: 'deal.created',
        channel: 'chat',
        provider: 'slack',
        subject: '',
        stageId: '',
        body: 'New',
        delayMinutes: 0,
      },
    ]
    workspace.pipelines = [{ id: 'sales', name: 'Sales' }]
    workspace.stages = [{ id: 'new', name: 'New', pipelineId: 'sales', outcome: 'open', color: 'blue' }]
    workspace.contacts = [
      {
        id: 'original-contact',
        name: 'Existing Name',
        company: 'Existing Company',
        email: 'EXISTING@example.net',
        phone: 'original',
        notes: 'Original note',
        emailConsent: true,
        smsConsent: false,
      },
    ]
    expect((await adminRequest('/api/workspace', 'PUT', snapshot, cookie)).status).toBe(200)
    const draft = {
      ...defaultWebsite(workspace.company, snapshot.memberId),
      headline: 'Independent studio <script>never()</script>',
      services: Array.from({ length: 7 }, (_, i) => ({ name: 'Design ' + i, description: 'Work with us' })),
      dealStageId: 'new',
      bookings: true,
      timeZone: 'UTC',
    }
    expect(
      (await adminRequest('/api/website', 'POST', { action: 'save', revision: 0, draft }, cookie)).status,
    ).toBe(200)
    expect((await runtime.dispatchFetch(siteOrigin + '/')).status).toBe(404)
    expect(
      (await adminRequest('/api/website', 'POST', { action: 'publish', revision: 0, draft }, cookie)).status,
    ).toBe(409)
    const published = await adminRequest(
      '/api/website',
      'POST',
      { action: 'publish', revision: 1, draft },
      cookie,
    )
    expect(published.status).toBe(200)
    const settings = (await published.json()) as WebsiteSettings
    expect(settings.publicUrl).toBe(siteOrigin + '/')
    expect(settings).not.toHaveProperty('form_key')
    const fallback = await runtime.dispatchFetch(crmOrigin + '/site', { redirect: 'manual' })
    expect(fallback.status).toBe(308)
    expect(fallback.headers.get('Location')).toBe(siteOrigin + '/')
    const db = (await runtime.getD1Database('DB')) as unknown as Env['DB']
    const local = await handleWebsite(
      new Request(crmOrigin + '/site'),
      { DB: db, PUBLIC_URL: crmOrigin } as Env,
      null,
    )
    expect(local?.status).toBe(200)

    const { html, token } = await getForm()
    expect(html).toContain('&lt;script&gt;never()&lt;/script&gt;')
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('administrator')
    expect((await submitForm(token.slice(0, -1))).status).toBe(400)
    expect((await submitForm(token, { email: 'malformed' })).status).toBe(400)
    expect((await submitForm(token, {}, 'https://untrusted.example.net')).status).toBe(403)
    expect((await submitForm(token, { companyWebsite: 'spam' })).status).toBe(303)
    const when = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString()
    const date = when.slice(0, 10)
    const time = when.slice(11, 16)
    const fresh = await runtime.dispatchFetch(siteOrigin + '/site/token')
    expect(fresh.status).toBe(200)
    const fromSite = ((await fresh.json()) as { token: string }).token
    const post = (suffix: string) =>
      runtime.dispatchFetch(siteOrigin + '/site/submit' + suffix, {
        method: 'POST',
        redirect: 'manual',
        headers: { Origin: siteOrigin, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: fromSite, name: 'Form', email: 'bad' }).toString(),
      })
    expect((await post('?success=//evil.test/')).status).toBe(400)
    expect((await post('?error=/contact/?failed=1')).headers.get('Location')).toBe(
      siteOrigin + '/contact/?failed=1',
    )
    const aliasHome = await (await runtime.dispatchFetch(aliasOrigin + '/')).text()
    expect(aliasHome).toContain('href="' + siteOrigin + '/"')
    const aliasToken = await runtime.dispatchFetch(aliasOrigin + '/site/token')
    const aliasSubmit = (origin: string) =>
      aliasToken
        .clone()
        .json()
        .then((body) =>
          runtime.dispatchFetch(aliasOrigin + '/site/submit?success=/thank-you/', {
            method: 'POST',
            redirect: 'manual',
            headers: { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
              token: (body as { token: string }).token,
              name: 'Alias Visitor',
              companyWebsite: 'spam',
            }).toString(),
          }),
        )
    expect((await aliasSubmit(aliasOrigin)).headers.get('Location')).toBe(aliasOrigin + '/thank-you/')
    expect((await aliasSubmit(siteOrigin)).status).toBe(403)
    const bookingFields = { date, time, company: 'Example Fixtures' }
    const first = await submitForm(token, bookingFields)
    expect(first.status).toBe(303)
    expect(first.headers.get('Location')).toBe('/?submitted=1#contact')
    expect((await submitForm(token, bookingFields)).status).toBe(303)
    const returned = await runtime.dispatchFetch(siteOrigin + '/site/submit?success=/thank-you/', {
      method: 'POST',
      redirect: 'manual',
      headers: { Origin: siteOrigin, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        token,
        name: 'Test Visitor',
        email: 'visitor@example.net',
        ...bookingFields,
      }).toString(),
    })
    expect(returned.headers.get('Location')).toBe(siteOrigin + '/thank-you/')
    const second = await getForm()
    expect(
      (
        await submitForm(second.token, {
          ...bookingFields,
          name: 'Do not overwrite',
          email: 'existing@example.net',
          phone: 'new phone',
        })
      ).status,
    ).toBe(303)
    const current = (await (
      await adminRequest('/api/workspace', 'GET', undefined, cookie)
    ).json()) as Snapshot
    expect(current.workspace.contacts).toHaveLength(2)
    expect(current.workspace.contacts[0]).toMatchObject({
      name: 'Existing Name',
      emailConsent: true,
      phone: 'original',
    })
    expect(current.workspace.contacts[0].notes).toContain('Original note')
    expect(current.workspace.contacts[1]).toMatchObject({
      name: 'Test Visitor',
      company: 'Example Fixtures',
      emailConsent: false,
      smsConsent: false,
    })
    expect(current.workspace.deals).toHaveLength(2)
    expect(JSON.stringify(current.workspace)).not.toContain('Website submission')
    expect(current.workspace.deals[0].title).toBe('Website inquiry')
    const database = await runtime.getD1Database('DB')
    const alerts = await database.prepare('SELECT channel FROM automation_outbox').all()
    expect(alerts.results.map((row) => row.channel)).toEqual(['chat', 'chat'])
    expect(current.workspace.events).toHaveLength(0)

    const review = (await (
      await adminRequest('/api/website', 'GET', undefined, cookie)
    ).json()) as WebsiteSettings
    expect(review.inquiries).toHaveLength(2)
    expect(review.inquiries[0].notes).toContain('Website submission')
    const older = await adminRequest(
      '/api/website?before=' + review.inquiries[0].id,
      'GET',
      undefined,
      cookie,
    )
    expect(((await older.json()) as WebsiteSettings).inquiries).toEqual(review.inquiries.slice(1))
    expect(review.bookings).toHaveLength(2)
    expect(review.bookings.every((item) => item.status === 'pending')).toBe(true)
    const [a, b] = review.bookings
    const bookingPath = (id: string) => '/api/website/bookings/' + id
    expect((await adminRequest(bookingPath(a.id), 'POST', { action: 'confirm' }, cookie)).status).toBe(200)
    expect((await adminRequest(bookingPath(b.id), 'POST', { action: 'confirm' }, cookie)).status).toBe(409)
    expect((await adminRequest(bookingPath(b.id), 'POST', { action: 'decline' }, cookie)).status).toBe(200)
    const updated = (await (
      await adminRequest('/api/workspace', 'GET', undefined, cookie)
    ).json()) as Snapshot
    expect(updated.workspace.events).toHaveLength(1)
    expect(updated.workspace.events[0]).toMatchObject({
      memberId: snapshot.memberId,
      shared: false,
      start: a.start,
      end: a.end,
    })

    const pending = { ...draft, headline: 'Edited draft' }
    expect(
      (await adminRequest('/api/website', 'POST', { action: 'save', revision: 2, draft: pending }, cookie))
        .status,
    ).toBe(200)
    const saved = await getForm()
    expect(saved.html).not.toContain('Edited draft')
    let throttled = false
    for (let attempt = 0; attempt < 25 && !throttled; attempt++) {
      const result = await submitForm(saved.token, { email: 'malformed' })
      if (result.status === 429) {
        expect(result.headers.get('Retry-After')).toBe('900')
        throttled = true
      } else {
        expect(result.status).toBe(400)
      }
    }
    expect(throttled).toBe(true)
    expect((await submitForm(saved.token)).status).toBe(429)
    const budget = await database.prepare("SELECT attempts FROM website_attempts WHERE key='all'").first()
    expect(budget?.attempts).toBe(2)
    await database.prepare("DELETE FROM website_attempts WHERE key!='all'").run()
    const state = await database
      .prepare('SELECT document FROM workspace_state WHERE id=1')
      .first<{ document: string }>()
    const full = JSON.parse(state!.document)
    for (let i = 0; i < 25; i++)
      full.events.push({
        title: 'Existing event',
        start: '',
        end: '',
        memberId: 'administrator',
        shared: false,
        id: 'large-' + i,
        notes: 'a'.repeat(48500),
      })
    await database
      .prepare('UPDATE workspace_state SET document=? WHERE id=1')
      .bind(JSON.stringify(full))
      .run()
    expect((await submitForm(saved.token)).status).toBe(503)
    await database.prepare('UPDATE workspace_state SET document=? WHERE id=1').bind(state!.document).run()
    expect(
      (await adminRequest('/api/website', 'POST', { action: 'unpublish', revision: 3 }, cookie)).status,
    ).toBe(200)
    expect((await runtime.dispatchFetch(siteOrigin + '/')).status).toBe(404)
    expect((await submitForm(token)).status).toBe(404)
  }, 15_000)
  it('publishes immutable D1/R2 releases behind the site hostname and streams large video', async () => {
    const api = crmOrigin + '/api/website/releases'
    const auth = { Authorization: 'Bearer ' + 'publish-test-only-'.repeat(3) }
    const action = (body: object) =>
      runtime.dispatchFetch(api, {
        method: 'POST',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    const site = (path: string, headers: Record<string, string> = {}, method = 'GET') =>
      runtime.dispatchFetch(siteOrigin + path, { headers, method, redirect: 'manual' })
    expect((await runtime.dispatchFetch(api)).status).toBe(403)
    expect(
      (await runtime.dispatchFetch(api, { headers: { Authorization: 'Bearer ' + adminToken } })).status,
    ).toBe(403)
    expect((await runtime.dispatchFetch(crmOrigin + '/api/workspace', { headers: auth })).status).toBe(401)
    expect((await site('/api/website/releases', auth)).status).toBe(404)
    const { id } = (await (await action({ action: 'begin', count: 2 })).json()) as { id: string }
    const upload = (path: string, body: string | Uint8Array<ArrayBuffer>) =>
      runtime.dispatchFetch(api + '/' + id + '?' + new URLSearchParams({ path }), {
        method: 'PUT',
        headers: auth,
        body,
      })
    for (const path of ['/api/workspace', '/../other', '/.env', '/mcp', '//x', '/site/submit'])
      expect((await upload(path, 'oops')).status).toBe(400)
    expect((await upload('/index.html', '<h1>Fixture</h1>')).status).toBe(201)
    expect((await upload('/index.html', 'different')).status).toBe(409)
    expect((await action({ action: 'seal', id })).status).toBe(409)
    expect((await action({ action: 'activate', id, expected: null })).status).toBe(409)
    const bytes = new Uint8Array(61 * 1024 ** 2)
    bytes.set([8, 9, 10], bytes.length - 3)
    expect((await upload('/films/clip.mp4', bytes)).status).toBe(201)
    expect((await action({ action: 'seal', id })).status).toBe(200)
    expect((await upload('/index.html', 'changed')).status).toBe(409)
    expect((await action({ action: 'activate', id, expected: null })).status).toBe(200)
    const root = await site('/')
    expect(await root.text()).toBe('<h1>Fixture</h1>')
    expect(root.headers.get('Cache-Control')).toContain('must-revalidate')
    const etag = root.headers.get('etag')!
    expect((await site('/', { 'If-None-Match': 'W/' + etag })).status).toBe(304)
    const head = await site('/films/clip.mp4', {}, 'HEAD')
    expect(head.headers.get('Content-Length')).toBe(String(bytes.length))
    expect(head.headers.get('Content-Type')).toBe('video/mp4')
    const tail = await site('/films/clip.mp4', { Range: 'bytes=-3' })
    expect(tail.status).toBe(206)
    expect(tail.headers.get('Content-Range')).toBe(
      'bytes ' + (bytes.length - 3) + '-' + (bytes.length - 1) + '/' + bytes.length,
    )
    expect([...new Uint8Array(await tail.arrayBuffer())]).toEqual([8, 9, 10])
    expect((await site('/films/clip.mp4', { Range: 'bytes=' + bytes.length + '-' })).status).toBe(416)
    expect((await action({ action: 'activate', id: null, expected: id })).status).toBe(200)
  }, 30000)
})
