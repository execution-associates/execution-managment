import * as Fx from './effects'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openDatabase } from '../vm/storage.mjs'
import runtime from './runtime'
import { manageFeeds } from './report-feeds'
import { presets } from '../src/reports/spec'
import { csv, dataTable } from '../src/reports/table'
import { editable, workbook } from '../src/reports/workbook'
import { officePart } from '../src/modules/office-format'
const origin = 'https://crm.example.org'
let env, dir, cookie
const call = (path, body, headers = {}) =>
  runtime.fetch(
    new Request(origin + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', cookie: cookie || '', ...headers },
      body: body ? JSON.stringify(body) : undefined,
    }),
    env,
    {},
  )
const create = async () =>
  await (await call('reports/feeds', { action: 'create', days: 7, card: presets[2] })).json()
describe('Report feed access', () => {
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'exa-feeds-'))
    env = {
      DB: openDatabase(dir),
      ADMIN_TOKEN: crypto.randomUUID(),
      PUBLIC_URL: origin,
      WEBSITE_ORIGIN: 'https://example.org',
    }
    cookie = (await call('login', { token: env.ADMIN_TOKEN })).headers.get('set-cookie').split(';')[0]
  })
  afterEach(() => {
    env.DB.close()
    rmSync(dir, { recursive: true, force: true })
  })
  it('separates a feed from session and adjacent credentials, refreshes from all rows, expires and revokes', async () => {
    const a = await create(),
      b = await create()
    const url = 'report-data/' + a.feed.id + '.json'
    const key = { Authorization: 'Bearer ' + a.token, cookie: '' }
    expect((await call(url)).status).toBe(401)
    expect((await call(url, null, { Authorization: 'Bearer ' + b.token })).status).toBe(401)
    expect((await call(url, { group: 'company' }, key)).status).toBe(405)
    expect((await call(url + '?source=payments', null, key)).status).toBe(400)
    expect((await call('reports/feeds', null, key)).status).toBe(401)
    expect(await (await call(url, null, key)).json()).toEqual([{ Group: 'Total', Result: 0 }])
    const text = await (await call('reports/feeds')).text()
    expect(text).not.toContain(a.token)
    expect(text).not.toContain('token_hash')
    await env.DB.prepare("INSERT INTO crm_contacts (id,data,updated) VALUES('new',?,?)")
      .bind(
        JSON.stringify({
          id: 'new',
          name: 'Private',
          email: 'private@example.org',
          company: '',
          phone: '',
          notes: '',
          emailConsent: false,
          smsConsent: false,
        }),
        new Date().toISOString(),
      )
      .run()
    const fresh = await call(url, null, key)
    expect(fresh.headers.get('cache-control')).toContain('no-store')
    expect(await fresh.json()).toEqual([{ Group: 'Total', Result: 1 }])
    await env.DB.prepare('UPDATE report_feeds SET expires_at=0 WHERE id=?').bind(a.feed.id).run()
    expect((await call(url, null, key)).status).toBe(401)
    await call('reports/feeds', { action: 'revoke', id: b.feed.id })
    expect(
      (await call('report-data/' + b.feed.id + '.csv', null, { Authorization: 'Bearer ' + b.token })).status,
    ).toBe(401)
  })
  it('requires current admin ownership and denies other roles and unsafe definitions', async () => {
    await expect(
      Fx.run(manageFeeds(new Request(origin), env, { member: { role: 'member' } })),
    ).rejects.toMatchObject({ status: 403 })
    const { feed, token } = await create()
    await env.DB.prepare("UPDATE report_feeds SET owner_id='former' WHERE id=?").bind(feed.id).run()
    expect(
      (await call('report-data/' + feed.id + '.csv', null, { Authorization: 'Bearer ' + token })).status,
    ).toBe(401)
    expect(
      (await call('reports/feeds', { action: 'create', days: 30, card: { ...presets[2], formula: 'notes' } }))
        .status,
    ).toBe(400)
    expect((await call('reports/feeds', { action: 'create', days: 365, card: presets[0] })).status).toBe(400)
  })
})
it('keeps spreadsheet labels literal, preserves zero, and exports no unrelated fields', async () => {
  const result = {
    card: presets[0],
    rows: [
      { label: '=5+5', values: { value: 0, irrelevant: 54321 } },
      { label: ' @Title,"quoted"', values: { value: -1 } },
    ],
  }
  expect(csv(dataTable(result.card, result.rows))).toBe(
    '"Group","Result"\r\n"\'=5+5",0\r\n"\' @Title,""quoted""",-1\r\n',
  )
  const content = officePart(await editable(result).arrayBuffer(), 'xl/worksheets/sheet1.xml')
  expect(content).not.toContain('<f>5+5')
  expect(content).toContain('<f>C2</f>')
  expect(content).not.toContain('54321')
  const binary = await workbook([result, result]).arrayBuffer()
  expect(officePart(binary, 'xl/worksheets/sheet2.xml')).not.toContain('<f>')
})
it('exports all five thousand chart groups and keeps editor pages distinct', async () => {
  const result = {
    card: presets[2],
    rows: Array.from({ length: 5000 }, (_, i) => ({ label: 'Region ' + i, values: { contacts: i } })),
  }
  const xml = officePart(await workbook([result]).arrayBuffer(), 'xl/worksheets/sheet1.xml')
  expect(xml).toContain('Region 4999')
  const sheet = officePart(await editable(result, 1).arrayBuffer(), 'xl/worksheets/sheet1.xml')
  expect(sheet).toContain('Region 199')
  expect(sheet).not.toContain('Region 198')
})

it('syncs CSV to a reporting host and keeps the previous copy after a failed refresh', async () => {
  const { syncReport } = await import('../scripts/report-sync.mjs')
  const { readFileSync } = await import('node:fs')
  const folder = mkdtempSync(join(tmpdir(), 'report-sync-'))
  try {
    const path = join(folder, 'sample.csv')
    const settings = {
      REPORT_FEED_URL: origin + '/api/report-data/' + crypto.randomUUID() + '.csv',
      REPORT_FEED_KEY: 'x'.repeat(43),
    }
    const value = '"Group","Result"\r\n"Total",5\r\n'
    const response = (data) => new Response(data, { headers: { 'content-type': 'text/csv' } })
    await syncReport(path, settings, async (url, init) => {
      expect(url).toBe(settings.REPORT_FEED_URL)
      expect(init.headers.Authorization).toBe('Bearer ' + settings.REPORT_FEED_KEY)
      expect(init.redirect).toBe('error')
      return response(value)
    })
    await expect(syncReport(path, settings, async () => response('Wrong columns'))).rejects.toThrow()
    await expect(syncReport(path, settings, async () => new Response('', { status: 401 }))).rejects.toThrow()
    expect(readFileSync(path, 'utf8')).toBe(value)
    await syncReport(path, settings, async () => response(value.replace('5', '10')))
    expect(readFileSync(path, 'utf8')).toContain('10')
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})
