import * as Fx from './effects'
import { describe as suggest, agingCard } from '../src/reports/spec'
import { it, expect, afterEach, beforeEach, describe } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../vm/storage.mjs'
import runtime from './runtime'
import { readWorkspace, writeWorkspace } from './platform'
import { operationsRoute } from './operations'
import { parseDraft } from './structured'
import {
  comparePayments,
  day,
  defaults,
  localQuestion,
  reminder,
  reminderText,
} from '../src/reports/operations'
it('reconciles the total change using two adjacent windows without double counting', () => {
  const now = Date.now()
  const payments = [
    [0, 25],
    [29, 45],
    [30, 100],
    [59, 40],
    [45, 10],
    [60, 10000],
    [15, 200, 'pending'],
    [30, 90, 'failed'],
    [-1, 10000],
  ].map(([age, amount, status]) => ({
    createdAt: new Date(now - age * day).toISOString(),
    amount,
    status: status || 'paid',
  }))
  const result = comparePayments({ payments }, 30, now)
  expect(result.current).toEqual({ paid: 70, count: 2, pending: 1, failed: 0 })
  expect(result.previous).toEqual({ paid: 150, count: 3, pending: 0, failed: 1 })
  expect(result.difference).toBe(-80)
  expect(result.volume).toBe(-50)
  expect(result.size).toBe(-30)
})
it('only accepts safe operations queries and drafts paused team reminders', () => {
  expect(localQuestion('Compare paid checkouts over 30 days')).toMatchObject({ topic: 'payments', days: 30 })
  expect(localQuestion('Most deals stuck for 7 days')).toMatchObject({
    topic: 'pipeline',
    rank: 'count',
    quiet: 7,
  })
  expect(() => localQuestion('How are sales this year?')).toThrow()
  expect(() => parseDraft('operations', '{"topic":"send"}')).toThrow()
  expect(parseDraft('operations', JSON.stringify({ ...defaults, action: 'erase' }))).toEqual({
    query: defaults,
  })
  expect(reminder('s', 'Sales', 7, 'slack', reminderText)).toMatchObject({
    enabled: false,
    channel: 'chat',
    trigger: 'deal.stage_changed',
    stageId: 's',
    delayMinutes: 10080,
  })
  expect(() => reminder('s', 'Sales', 7, 'slack', 'Hello {{contact.email}}')).toThrow()
})
it('drafts stage aging charts using only rolling thresholds and compatible formulas', () => {
  expect(suggest('Flagged value by stage for 7 days')).toMatchObject({
    ...agingCard(7, false),
    title: 'Flagged value by stage for 7 days',
  })
  expect(suggest('Average time in stage by pipeline last 60 days')).toMatchObject({
    period: 'last60',
    formula: 'elapsedDays / exits',
    group: 'pipeline',
  })
  expect(suggest('Show quiet deals by stage')).toMatchObject({ formula: 'quiet', period: 'last14' })
  expect(suggest('What percentage of deals are stuck for two weeks by stage?')).toMatchObject({
    formula: '100 * (aged + quiet) / open',
    period: 'last14',
    format: 'percent',
  })
  expect(localQuestion('Which sales pipeline has the most stuck deals for one week?')).toMatchObject({
    topic: 'pipeline',
    rank: 'count',
    quiet: 7,
  })
  expect(() => suggest('Stuck deals by stage for 28 days')).toThrow()
  expect(() => suggest('Stuck deals by stage this year')).toThrow()
  expect(() => agingCard(14.1, false)).toThrow()
})
describe('Opt-in stage timing', () => {
  const origin = 'https://crm.example.org'
  let env, cookie, dir
  const call = (url, body, method = body ? 'POST' : 'GET', headers = {}) =>
    runtime.fetch(
      new Request(origin + url, {
        method,
        headers: { 'content-type': 'application/json', cookie: cookie || '', ...headers },
        body: body ? JSON.stringify(body) : undefined,
      }),
      env,
      {},
    )
  const action = async (action, extra = {}) => {
    const r = await call('/api/reports/operations', { action, query: defaults, ...extra })
    expect(r.status).toBe(200)
    return r.json()
  }
  const snapshot = async () => await (await call('/api/workspace')).json()
  const count = async () =>
    Number((await env.DB.prepare('SELECT count(*) AS n FROM crm_stage_visits').first()).n)
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'ops-'))
    env = {
      DB: openDatabase(dir),
      ADMIN_TOKEN: crypto.randomUUID(),
      MCP_TOKEN: crypto.randomUUID(),
      PUBLIC_URL: origin,
    }
    cookie = (await call('/api/login', { token: env.ADMIN_TOKEN })).headers.get('set-cookie').split(';')[0]
    const { workspace, revision, memberId } = await snapshot()
    workspace.pipelines = [{ id: 'sales', name: 'Sales' }]
    workspace.stages = ['new', 'review', 'won'].map((id) => ({
      id,
      name: id,
      color: '#dddddd',
      pipelineId: 'sales',
      outcome: id === 'won' ? 'won' : 'open',
    }))
    workspace.deals = [
      {
        id: 'deal1',
        stageId: 'new',
        title: 'Example',
        notes: 'Hidden note',
        ownerId: memberId,
        value: 250,
        updatedAt: '2020-01-01',
        contactId: '',
      },
    ]
    expect((await call('/api/workspace', { workspace, revision }, 'PUT')).status).toBe(200)
  })
  afterEach(() => {
    env.DB.close()
    rmSync(dir, { recursive: true, force: true })
  })
  it('captures real moves only, preserves entry through edits and rolls back on revision mismatch', async () => {
    expect(await count()).toBe(0)
    await action('start')
    const before = await action('analyze')
    expect(before.stages[0]).toMatchObject({ stageId: 'new', total: 1, quiet: 1, tracked: 0 })
    const stale = await readWorkspace(env)
    const move = async (stageId, title = 'Renamed') => {
      const { workspace, revision } = await snapshot()
      workspace.deals[0] = { ...workspace.deals[0], stageId, title, updatedAt: new Date().toISOString() }
      expect((await call('/api/workspace', { workspace, revision }, 'PUT')).status).toBe(200)
    }
    await move('review')
    const start = Date.now() - 20 * day
    await env.DB.prepare('UPDATE crm_stage_visits SET entered_at=?').bind(start).run()
    await move('review', 'Edited again')
    expect(await count()).toBe(1)
    const result = await action('analyze')
    expect(result.stages[0]).toMatchObject({ tracked: 1, aged: 1, quiet: 0, agedValue: 250 })
    const sample = await action('sample', { stageId: 'review' })
    expect(sample[0]).toMatchObject({ measured: 1, since: start, title: 'Edited again' })
    expect(JSON.stringify(sample)).not.toContain('Hidden note')
    expect(
      await writeWorkspace(env, stale, {
        ...stale.workspace,
        deals: stale.workspace.deals.map((d) => ({ ...d, stageId: 'won' })),
      }),
    ).toBe(null)
    expect(await count()).toBe(1)
    await move('new')
    await move('review')
    const current = await action('analyze')
    expect(current.stages[0]).toMatchObject({ exits: 1, aged: 0, tracked: 1 })
    expect(current.stages.find((s) => s.stageId === 'new')).toMatchObject({ exits: 1, total: 0, tracked: 0 })
    expect(current.stages[0].meanDays).toBeCloseTo(20, 2)
    const report = await (
      await call('/api/reports', { source: 'aging', period: 'last14', group: 'pipeline' })
    ).json()
    expect(report[0].values).toMatchObject({ tracked: 1, open: 1, exits: 2, aged: 0, quiet: 0 })
    expect(report[0].values.elapsedDays).toBeCloseTo(20, 2)
    expect((await call('/api/reports', { source: 'aging', group: 'total', period: 'all' })).status).toBe(400)
    expect(await count()).toBe(3)
    const history = await action('history', { dealId: 'deal1' })
    expect(history.map((v) => v.stageId)).toEqual(['review', 'new', 'review'])
    expect(history[0].exited).toBeNull()
    expect(history[2].entered).toBe(start)
    await action('erase', { confirm: true })
    expect(await action('history', { dealId: 'deal1' })).toEqual([])
    expect(await count()).toBe(0)
    await move('new')
    expect(await count()).toBe(0)
  })
  it('deletes visits with a deal, blocks non-admin access and requires confirmation to erase', async () => {
    await expect(
      Fx.run(operationsRoute(new Request(origin), env, { member: { role: 'manager' } })),
    ).rejects.toMatchObject({ status: 403 })
    await action('start')
    expect((await call('/api/reports/operations', { action: 'erase' })).status).toBe(400)
    const { workspace, revision } = await snapshot()
    workspace.deals[0].stageId = 'review'
    expect((await call('/api/workspace', { workspace, revision }, 'PUT')).status).toBe(200)
    expect(await count()).toBe(1)
    const next = await snapshot()
    next.workspace.deals = []
    expect((await call('/api/workspace', next, 'PUT')).status).toBe(200)
    expect(await count()).toBe(0)
  })
  it('rechecks each deal before adding review tasks, avoids duplicates and bypasses project workflows', async () => {
    const { workspace, revision, memberId } = await snapshot()
    workspace.rules = [
      {
        id: 'alert',
        name: 'Project notice',
        trigger: 'project.created',
        body: 'Please review {{project.id}}.',
        subject: '',
        enabled: true,
        channel: 'chat',
        provider: 'slack',
        delayMinutes: 10,
        stageId: '',
      },
    ]
    expect((await call('/api/workspace', { workspace, revision }, 'PUT')).status).toBe(200)
    const selected = await action('sample', { stageId: 'new' })
    const plan = { stageId: 'new', due: '2030-01-02', selected, confirm: true }
    const attempt = (o) =>
      call('/api/reports/operations', { action: 'review', query: defaults, ...plan, ...o })
    expect((await attempt({ confirm: false })).status).toBe(400)
    expect((await attempt({ due: '2030-02-31' })).status).toBe(400)
    expect((await attempt({ selected: [...selected, ...selected] })).status).toBe(409)
    expect((await attempt({ selected: [{ ...selected[0], value: 500 }] })).status).toBe(409)
    expect((await snapshot()).workspace.tasks).toHaveLength(0)
    expect(await action('review', plan)).toMatchObject({ created: 1, existing: 0 })
    expect(await action('review', plan)).toMatchObject({ created: 0, existing: 1 })
    const current = await snapshot()
    expect(current.workspace.tasks[0]).toMatchObject({
      assigneeId: memberId,
      due: plan.due,
      done: false,
      projectId: current.workspace.projects[0].id,
    })
    expect(current.workspace.projects[0].dealId).toBe('deal1')
    const outbox = async () =>
      Number((await env.DB.prepare('SELECT count(*) AS n FROM automation_outbox').first()).n)
    expect(await outbox()).toBe(0)
    current.workspace.projects.push({ ...current.workspace.projects[0], id: 'normal' })
    current.workspace.deals[0].stageId = 'review'
    expect((await call('/api/workspace', current, 'PUT')).status).toBe(200)
    expect(await outbox()).toBe(1)
    expect((await attempt({})).status).toBe(409)
  })
  it('keeps record details out of the scoped MCP summary', async () => {
    const read = async () =>
      await (
        await call(
          '/mcp',
          {
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name: 'operations_summary', arguments: {} },
          },
          'POST',
          { authorization: 'Bearer ' + env.MCP_TOKEN },
        )
      ).json()
    expect((await read()).error.code).toBe(-32602)
    env.MCP_SCOPES = 'reports:read'
    expect((await read()).error.code).toBe(-32602)
    env.MCP_SCOPES = 'operations:read'
    const response = JSON.parse((await read()).result.content[0].text)
    expect(response.stages[0].quietValue).toBe(250)
    expect(JSON.stringify(response)).not.toMatch(/Hidden note|Example|deal1/)
  })
})
