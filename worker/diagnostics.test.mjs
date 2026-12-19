import * as Fx from './effects'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../vm/storage.mjs'
import {
  coarseCount,
  collectorUrl,
  diagnosticDay,
  diagnosticsRoute,
  parseSharedReport,
  pruneDiagnostics,
} from './diagnostics'
import receiver from './diagnostics-receiver'

let directory, env
const origin = 'https://office.example.org'
const admin = { member: { role: 'admin' } }
const member = { member: { role: 'member' } }
const day = (offset) => diagnosticDay(Date.now() + offset * 86_400_000)

async function call(path, body, auth = admin, method = body ? 'POST' : 'GET') {
  const response = await Fx.run(diagnosticsRoute(
    new Request(origin + '/api/diagnostics' + path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    }),
    env,
    auth,
  ))
  return response.json()
}
const seed = (date, kind, section, count) =>
  env.DB.prepare('INSERT INTO diagnostics_counts VALUES (?,?,?,?)').bind(date, kind, section, count).run()

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'em-diagnostics-'))
  env = { DB: openDatabase(directory) }
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  env.DB.close()
  rmSync(directory, { recursive: true, force: true })
})

it('counts known modules locally and keeps the summary for administrators', async () => {
  expect(await call('/event', { kind: 'view', section: 'Inbox' }, member)).toEqual({ enabled: true })
  await call('/event', { kind: 'view', section: 'Inbox' }, member)
  await call('/event', { kind: 'error', section: 'Inbox' }, member)
  await expect(call('/event', { kind: 'view', section: 'https://example.org/a?b' }, member)).rejects.toThrow()
  await expect(call('/event', { kind: 'click', section: 'Inbox' }, member)).rejects.toThrow()
  await expect(call('', undefined, member)).rejects.toThrow('Administrator')

  const summary = await call('')
  expect(summary).toMatchObject({ enabled: true, share: false, collector: null, shared: null })
  expect(summary.modules.find((row) => row.section === 'Inbox')).toEqual({
    section: 'Inbox',
    views: 2,
    errors: 1,
    views7: 2,
    errors7: 1,
  })
  expect(summary.report.modules).toEqual({ Inbox: { views: 2, errors: 1, views7: 2, errors7: 1 } })
  const stored = await env.DB.prepare('SELECT * FROM diagnostics_counts').all()
  expect(stored.results.every((row) => Object.keys(row).join() === 'day,kind,section,count')).toBe(true)
})

it('stops counting when disabled and clears on request', async () => {
  await call('/event', { kind: 'view', section: 'Team' })
  expect((await call('/settings', { enabled: false })).enabled).toBe(false)
  expect(await call('/event', { kind: 'view', section: 'Team' }, member)).toEqual({ enabled: false })
  expect((await call('')).report.modules).toEqual({ Team: { views: 1, errors: 0, views7: 1, errors7: 0 } })
  expect((await call('', undefined, admin, 'DELETE')).report.modules).toEqual({})
})

it('accepts only a named HTTPS collector', () => {
  expect(collectorUrl('https://diagnostics.example.org/v1/report')?.host).toBe('diagnostics.example.org')
  for (const value of [
    undefined,
    'http://diagnostics.example.org/v1/report',
    'https://user:pass@diagnostics.example.org/',
    'https://diagnostics.example.org/?id=1',
    'https://localhost/v1/report',
    'https://10.0.0.5/v1/report',
    'https://[::1]/v1/report',
    'https://collector.internal/v1/report',
  ])
    expect(collectorUrl(value)).toBeNull()
  expect([0, 1, 4, 5, 37, 999, 1000, 5_000_000].map(coarseCount)).toEqual([0, 1, 1, 5, 25, 500, 1000, 10000])
})

it('shares nothing until an administrator opts in, then one rounded completed day', async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', fetch)
  await expect(call('/settings', { share: true })).rejects.toThrow('DIAGNOSTICS_URL')
  env.DIAGNOSTICS_URL = 'https://diagnostics.example.org/v1/report'

  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-03-10T12:00:00Z') })
  await seed('2026-03-09', 'view', 'Inbox', 37)
  await Fx.run(pruneDiagnostics(env))
  expect(fetch).not.toHaveBeenCalled()

  expect((await call('/settings', { share: true })).share).toBe(true)
  await seed('2026-03-10', 'view', 'Inbox', 400)
  vi.setSystemTime(Date.parse('2026-03-11T00:05:00Z'))
  await Fx.run(pruneDiagnostics(env))
  expect(fetch).not.toHaveBeenCalled() // the opt-in day itself is never sent

  await seed('2026-03-11', 'view', 'Pipeline', 37)
  await seed('2026-03-11', 'error', 'Pipeline', 3)
  await seed('2026-01-01', 'view', 'Files', 9)
  vi.setSystemTime(Date.parse('2026-03-12T00:05:00Z'))
  await Fx.run(pruneDiagnostics(env))
  await Fx.run(pruneDiagnostics(env))
  expect(fetch).toHaveBeenCalledTimes(1)
  const [url, init] = fetch.mock.calls[0]
  expect(String(url)).toBe(env.DIAGNOSTICS_URL)
  expect(init.redirect).toBe('error')
  expect(init.headers).toEqual({ 'Content-Type': 'application/json' })
  const body = JSON.parse(init.body)
  expect(body).toEqual({
    v: 1,
    day: '2026-03-11',
    counts: { view: { Pipeline: 25 }, error: { Pipeline: 1 } },
  })
  expect(parseSharedReport(body)).toEqual({ day: body.day, counts: body.counts })
  expect(
    await env.DB.prepare("SELECT count(*) n FROM diagnostics_counts WHERE day='2026-01-01'").first('n'),
  ).toBe(0)
})

it('prunes each workspace when multiple databases use the same scheduler', async () => {
  const other = { DB: openDatabase(join(directory, 'other')) }
  try {
    await seed(day(-60), 'view', 'Inbox', 1)
    await Fx.run(pruneDiagnostics(other))
    await Fx.run(pruneDiagnostics(env))
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM diagnostics_counts').first()).n).toBe(0)
  } finally {
    other.DB.close()
  }
})

it('receiver stores only validated totals and requires a token to read them', async () => {
  const store = { DB: openDatabase(join(directory, 'receiver')), READ_TOKEN: 'r'.repeat(40) }
  try {
    for (const sql of readFileSync('diagnostics/migrations/0001_receiver.sql', 'utf8').split(';'))
      if (sql.trim()) await store.DB.prepare(sql).run()
    const send = (body) =>
      receiver.fetch(
        new Request('https://diagnostics.example.org/v1/report', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.9' },
          body: JSON.stringify(body),
        }),
        store,
      )
    const good = { v: 1, day: day(-1), counts: { view: { Inbox: 25, Unknown: 5 }, error: {} } }
    expect((await send(good)).status).toBe(204)
    expect((await send(good)).status).toBe(204)
    for (const bad of [
      { ...good, id: 'installation-7' },
      { ...good, day: day(-30) },
      { ...good, day: day(2) },
      { ...good, day: '2026-99-99' },
      { ...good, counts: { view: { Inbox: 26 }, error: {} } },
      { ...good, counts: { view: { Inbox: 'many' }, error: {} } },
      { ...good, counts: { view: {}, error: {}, note: {} } },
      { ...good, v: 2 },
      [],
    ])
      expect((await send(bad)).status).toBe(400)

    const read = (token) =>
      receiver.fetch(
        new Request('https://diagnostics.example.org/v1/aggregate?days=7', {
          headers: token ? { Authorization: 'Bearer ' + token } : {},
        }),
        store,
      )
    expect((await read()).status).toBe(401)
    expect((await read('wrong')).status).toBe(401)
    expect(await (await read(store.READ_TOKEN)).json()).toEqual({
      days: 7,
      rows: [{ day: good.day, kind: 'view', section: 'Inbox', total: 50, reports: 2 }],
    })
  } finally {
    store.DB.close()
  }
})
