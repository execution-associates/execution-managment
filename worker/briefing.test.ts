import * as Fx from './effects'
import { it, expect, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { testDatabase } from './mail-fixture'
import { emptyWorkspace, type Member, type CalendarEvent } from '../src/model'
import { alreadyPlanned, calendarPlan, parsePolicy, suggestStart, standard, type Item } from '../src/briefing'
import { briefingRoute } from './briefing'
import { assistantRoute } from './assistant'
import type { Env, AuthContext } from './platform'
const member: Member = {
  id: 'self',
  name: 'Private name',
  active: true,
  quotaGB: 1,
  role: 'member',
  access: ['Pipeline', 'Calendar'],
  email: 'private@example.com',
}
const workspace = emptyWorkspace()
workspace.stages = [{ id: 'open', outcome: 'open', pipelineId: 'p', name: 'Open', color: '#ddd' }]
const auth: AuthContext = { member, state: { workspace, revision: 1 }, sessionHash: '' }
const now = new Date('2030-01-02T08:00').getTime()
const item: Item = {
  id: 'task:abc',
  title: 'Task',
  kind: 'overdue',
  section: 'Projects',
  detail: 'not exported',
}
const event: CalendarEvent = {
  memberId: 'self',
  start: '2030-01-02T09:15',
  end: '2030-01-02T10:00',
  shared: false,
  title: 'Meeting',
  id: 'm',
  notes: '',
}
it('uses only personal and shared busy time and avoids duplicates', () => {
  const events = [
    event,
    {
      ...event,
      id: 'n',
      memberId: 'other',
      shared: true,
      start: '2030-01-02T09:30',
      end: '2030-01-02T10:30',
    },
    { ...event, id: 'secret', memberId: 'other', end: '2030-01-02T15:00' },
  ]
  const slots = calendarPlan(events, member, [item, { ...item, id: 'task:def' }], '2030-01-02T09:00', 30, now)
  expect(slots.map((s) => new Date(s.start).getHours())).toEqual([10, 11])
  expect(slots[0].shared).toBe(false)
  const saved = { ...slots[0], id: 'saved' }
  expect(alreadyPlanned([saved], member, item, now)).toBe(true)
  expect(calendarPlan([saved], member, [item], '2030-01-02T12:00', 30, now)).toEqual([])
})
it('prevents backdating, exceeding local hours and writing without access', () => {
  for (const start of ['bad', '2030-01-02T07:30', '2030-01-02T17:45'])
    expect(calendarPlan([], member, [item], start, 30, now)).toEqual([])
  expect(calendarPlan([], { ...member, access: [] }, [item], '2030-01-02T16:00', 30, now)).toEqual([])
  expect(suggestStart(new Date('2026-12-18T23:55'))).toBe('2026-12-21T09:00')
})
it('accepts typed priorities and strips any unrelated response data', () => {
  expect(parsePolicy(JSON.stringify({ ...standard, send: true }))).toEqual(standard)
  for (const patch of [
    { order: ['misc'] },
    { order: ['deal', 'deal'] },
    { minutes: 300 },
    { limit: 9 },
    { days: 0 },
  ])
    expect(() => parsePolicy(JSON.stringify({ ...standard, ...patch }))).toThrow()
})
it('enforces Pipeline access, ownership, age and stage across the whole SQL table', async () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('CREATE TABLE crm_deals(id TEXT,stage_id TEXT,owner_id TEXT,data TEXT,amount REAL)')
    for (let n = 0; n < 205; n++) {
      db.prepare('INSERT INTO crm_deals VALUES (?,?,?,?,?)').run(
        'd' + n,
        n === 202 ? 'won' : 'open',
        n === 203 ? 'another' : 'self',
        JSON.stringify({
          title: 'Job ' + n,
          updatedAt: n === 204 ? new Date().toISOString() : '2020-01-01',
          notes: 'private',
        }),
        n,
      )
    }
    const env = { DB: testDatabase(db) } as Env
    const req = new Request('https://example.org/api/briefing?days=7')
    const rows = (await (await Fx.run(briefingRoute(req, env, auth))).json()) as Array<{ id: string }>
    expect(rows.length).toBe(10)
    expect(rows[0].id).toBe('d201')
    expect(JSON.stringify(rows)).not.toContain('private')
    await expect(
      Fx.run(briefingRoute(req, env, { ...auth, member: { ...member, access: [] } })),
    ).rejects.toMatchObject({ status: 403 })
  } finally {
    db.close()
  }
})
it('shares no CRM data when drafting a preference', async () => {
  const provider = vi.fn(async () =>
    Response.json({ choices: [{ message: { content: JSON.stringify(standard) } }] }),
  )
  vi.stubGlobal('fetch', provider)
  try {
    const request = new Request('https://crm.example.org/api/assistant', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'openrouter', briefing: true, message: 'Tasks first please' }),
    })
    const response = await Fx.run(assistantRoute(
      request,
      { OPENROUTER_API_KEY: 'demo', OPENROUTER_MODEL: 'demo' } as unknown as Env,
      {
        ...auth,
        member: { ...member, role: 'admin' },
        state: { ...auth.state, workspace: { ...workspace, company: 'Private business', members: [member] } },
      },
    ))
    expect(await response.json()).toEqual({ policy: standard })
    expect(JSON.stringify(provider.mock.calls)).not.toMatch(/private/i)
  } finally {
    vi.unstubAllGlobals()
  }
})
