import * as Fx from './effects'
import { it, expect } from 'vitest'
import { aggregate } from '../src/reports/aggregate'
import { calculation, describe, presets, validateCard } from '../src/reports/spec'
import { importReport } from '../src/reports/import'
import { emptyWorkspace } from '../src/model'
import { reportsRoute } from './reports'
import { assistantRoute } from './assistant'
import type { AuthContext, Env } from './platform'
import { vi } from 'vitest'

const w = emptyWorkspace()
const auth = {
  member: { role: 'admin', active: true },
  state: { workspace: w, embedded: true },
} as AuthContext
const post = (data: unknown, path = 'reports') =>
  new Request('https://crm.example.org/api/' + path, {
    method: 'POST',
    body: JSON.stringify(data),
    headers: { 'content-type': 'application/json' },
  })
it('uses safe aggregate math, including empty denominators', () => {
  const run = calculation('100*won/(won+lost)', ['won', 'lost'])
  expect(run({ won: 4, lost: 1 })).toBe(80)
  expect(run({})).toBe(null)
  expect(calculation('-10 + 12 / 3 * 2', [])({})).toBe(-2)
  for (const expression of ['x.constructor', 'Math.pow(5)', '1;1', 'x+', '(2+3', '__proto__', '1+2)', 'x=1'])
    expect(() => calculation(expression, ['x'])).toThrow()
})
it('suggests editable charts from simple requests', () => {
  expect(describe('Show win rate by owner as a bar chart')).toMatchObject({
    formula: presets[1].formula,
    group: 'owner',
    kind: 'bars',
  })
  expect(describe('Average deal value by stage')).toMatchObject({ formula: 'value / deals', group: 'stage' })
  expect(describe('Contacts by company')).toMatchObject({ formula: 'contacts', group: 'company' })
  expect(describe('Paid by month')).toMatchObject({ formula: 'paid', group: 'month' })
  expect(() => describe('Sales by region')).toThrow()
  expect(describe('Average paid invoice by month').formula).toBe('paid / paidCount')
  expect(describe('Sales last year')).toMatchObject({ group: 'total', period: 'lastYear' })
  expect(describe('Average deal value by owner this month')).toMatchObject({
    group: 'owner',
    period: 'thisMonth',
  })
  expect(() => describe('Contacts this month')).toThrow()
  expect(() => describe('Sales last week')).toThrow()
})
it('rebuilds recognized Power BI visuals without running their queries', () => {
  const visual = {
    visualType: 'clusteredBarChart',
    query: {
      queryState: {
        Category: { projections: [{ queryRef: 'Deals.Stage' }] },
        Y: { projections: [{ queryRef: 'Sum(Deals.Value)' }] },
      },
    },
  }
  const [draft] = importReport(JSON.stringify({ visual, filters: ['hidden'], query: 'irrelevant' }))
  expect(draft.card).toMatchObject({ source: 'deals', formula: 'value', group: 'stage' })
  expect(JSON.stringify(draft)).not.toMatch(/irrelevant|hidden/)
  const legacy = {
    sections: [
      {
        visualContainers: [
          {
            config: JSON.stringify({
              singleVisual: { visualType: 'tableEx', projections: { Y: [{ queryRef: 'Contacts.Count' }] } },
            }),
          },
        ],
      },
    ],
  }
  expect(importReport(JSON.stringify(legacy))[0].card).toMatchObject({ source: 'contacts', kind: 'table' })
})
it('converts Looker queries into editable definitions and rejects executable fields', () => {
  const [draft] = importReport(
    JSON.stringify({
      dashboard_elements: [
        {
          title: 'Deal value',
          query: { fields: ['deals.stage', 'deals.value'], sql: 'private' },
          vis_config: { type: 'looker_line' },
        },
      ],
    }),
  )
  expect(draft.card).toMatchObject({ formula: 'value', group: 'stage', kind: 'line' })
  expect(JSON.stringify(draft)).not.toContain('private')
  expect(importReport(JSON.stringify({ version: 1, cards: presets })).map((d) => d.card)).toEqual(presets)
  expect(() => validateCard({ ...draft.card, formula: 'fetch()' })).toThrow()
  expect(() => importReport('<!DOCTYPE html>')).toThrow()
  expect(() => importReport('{"visual":{"visualType":"slicer"}}')).toThrow()
})
it('sums amounts by payment status and keeps pending separate', () => {
  const payments = ['paid', 'pending', 'failed'].map((status, i) => ({
    status,
    amount: i + 1,
    createdAt: '2026-03-01',
  })) as typeof w.payments
  expect(aggregate({ ...w, payments }, 'payments', 'month')).toEqual([
    {
      label: '2026-03',
      values: {
        payments: 3,
        paid: 1,
        pending: 2,
        failed: 3,
        paidCount: 1,
        pendingCount: 1,
        failedCount: 1,
        amount: 6,
      },
    },
  ])
})
it('blocks non-admin, invalid groups and unrecognized sources before DB access', async () => {
  const env = {} as Env
  await expect(
    Fx.run(reportsRoute(post({}), env, { ...auth, member: { ...auth.member, role: 'manager' } })),
  ).rejects.toMatchObject({ status: 403 })
  for (const source of ['contacts', '__proto__', 'other'])
    await expect(Fx.run(reportsRoute(post({ source, group: 'status' }), env, auth))).rejects.toMatchObject({
      status: 400,
    })
  expect(await (await Fx.run(reportsRoute(post({ source: 'contacts', group: 'total' }), env, auth))).json()).toEqual([
    { label: 'Total', values: {} },
  ])
})
it('sends the schema and request to the AI, and validates the result', async () => {
  const env = { OPENROUTER_API_KEY: 'local', OPENROUTER_MODEL: 'test' } as unknown as Env
  const provider = vi.fn(async () =>
    Response.json({ choices: [{ message: { content: JSON.stringify(presets[0]) } }] }),
  )
  vi.stubGlobal('fetch', provider)
  try {
    const result = await Fx.run(assistantRoute(
      post({ provider: 'openrouter', report: true, message: 'Sales by stage' }, 'assistant'),
      env,
      { ...auth, state: { ...auth.state, workspace: { ...w, company: 'Personal private business' } } },
    ))
    expect(await result.json()).toEqual({ report: presets[0] })
    expect(JSON.stringify(provider.mock.calls)).not.toContain('Personal private business')
  } finally {
    vi.unstubAllGlobals()
  }
})
