import * as Fx from './effects'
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
const adminToken = 'website-tests-local-administrator-token'
let runtime: Miniflare

beforeAll(async () => {
  const bundled = await build({
    entryPoints: ['worker/cloudflare.ts'],
    external: ['cloudflare:sockets', 'node:*'],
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
          compatibilityFlags: ['nodejs_compat', 'fetch_redirect_error'],
          manifest: {
            mainModule: 'worker.js',
            modules: { 'worker.js': { type: 'esm', contents: bundled.outputFiles[0].text } },
          },
          env: {
            DB: { type: 'd1', id: 'website-test' },
            FILES: { type: 'r2', name: 'website-test' },
            PUBLIC_URL: { type: 'text', value: crmOrigin },
            WEBSITE_ORIGIN: { type: 'text', value: siteOrigin },
            ADMIN_TOKEN: { type: 'text', value: adminToken },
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
      services: [{ name: 'Design', description: 'Work with us' }],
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
    const local = await Fx.run(handleWebsite(
      new Request(crmOrigin + '/site'),
      { DB: db, PUBLIC_URL: crmOrigin } as Env,
      null,
    ))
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
    const bookingFields = { date, time }
    const first = await submitForm(token, bookingFields)
    expect(first.status).toBe(303)
    expect(first.headers.get('Location')).toBe('/?submitted=1#contact')
    expect((await submitForm(token, bookingFields)).status).toBe(303)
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
})
