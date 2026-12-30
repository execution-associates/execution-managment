import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { emptyWorkspace } from '../src/model'
import { openDatabase } from '../vm/storage.mjs'
import { digest } from './http'
import runtime from './runtime'
import { agendaInstant, dispatchStudioAgendas } from './studio-agenda'

const origin = 'https://crm.example.com'
const member = {
  id: 'ada',
  email: 'ada@example.com',
  name: 'Ada',
  role: 'member',
  access: ['Calendar', 'Projects', 'Inbox'],
  agentAccess: ['agenda', 'readCalendar', 'readProjects'],
  quotaGB: 1,
  active: true,
}
const other = { ...member, id: 'other', email: 'other@example.com' }
const tokens = { ada: 'A'.repeat(43), other: 'B'.repeat(43) }
const sendAt = Date.parse('2027-01-02T17:00:00Z')
const draft = {
  action: 'review',
  sendLocal: '2027-01-02T09:00',
  agendaDate: '2027-01-03',
  timeZone: 'America/Los_Angeles',
}
const event = {
  id: 'event',
  title: 'Morning meeting',
  start: '2027-01-03T17:15:00Z',
  end: '2027-01-03T18:00:00Z',
  memberId: member.id,
}
const task = { id: 'task', title: 'Open task', assigneeId: member.id, due: '2027-01-03', done: false }
const send = vi.fn()
let dir, env, workspace

async function call(data, actor = member.id) {
  return runtime.fetch(
    new Request(origin + '/api/assistant/agenda', {
      method: data ? 'POST' : 'GET',
      headers: {
        Origin: origin,
        Cookie: 'execution_session=' + tokens[actor],
        'Content-Type': 'application/json',
      },
      ...(data ? { body: JSON.stringify(data) } : {}),
    }),
    env,
    {},
  )
}

async function review() {
  const response = await call(draft)
  expect(response.status).toBe(200)
  return response.json()
}

async function approval(id) {
  const response = await call({ action: 'approve', id })
  expect(response.status).toBe(200)
  return (await response.json()).receipt
}

async function updateWorkspace() {
  await env.DB.prepare('UPDATE workspace_state SET document=?,revision=revision+1 WHERE id=1')
    .bind(JSON.stringify(workspace))
    .run()
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2027-01-02T16:00:00Z'))
  send.mockReset().mockResolvedValue({ messageId: 'receipt-1' })
  dir = mkdtempSync(join(tmpdir(), 'studio-agenda-'))
  env = { DB: openDatabase(dir), EMAIL_FROM: 'service@example.com', EMAIL: { send } }
  workspace = {
    ...emptyWorkspace(),
    members: [structuredClone(member), structuredClone(other)],
    events: [
      structuredClone(event),
      { ...event, id: 'other-event', title: 'Private event', memberId: other.id },
    ],
    tasks: [
      structuredClone(task),
      { ...task, id: 'done', title: 'Completed task', done: true },
      { ...task, id: 'other-task', title: 'Other task', assigneeId: other.id },
    ],
  }
  await env.DB.prepare('INSERT INTO workspace_state VALUES (1, ?, 1, ?, ?)')
    .bind(JSON.stringify(workspace), 'seed', new Date().toISOString())
    .run()
  for (const actor of [member, other])
    await env.DB.prepare(
      'INSERT INTO member_sessions (token_hash,member_id,member_email,created_at,expires_at) VALUES (?,?,?,?,?)',
    )
      .bind(
        await digest(tokens[actor.id]),
        actor.id,
        actor.email,
        new Date().toISOString(),
        '2027-01-04T00:00:00.000Z',
      )
      .run()
})

afterEach(() => {
  env.DB.close()
  rmSync(dir, { recursive: true, force: true })
  vi.useRealTimers()
})

it('reviews only personal data, locks the recipient, refreshes records, and delivers one message', async () => {
  expect((await call({ ...draft, recipient: other.email })).status).toBe(400)
  const result = await review()
  expect(result.review).toMatchObject({
    status: 'review',
    recipient: member.email,
    sendAt: new Date(sendAt).toISOString(),
  })
  expect(result.body).toContain(event.title)
  expect(result.body).toContain(task.title)
  expect(result.body).not.toMatch(/Private event|Completed task|Other task/)
  expect(send).not.toHaveBeenCalled()
  expect((await call({ action: 'approve', id: result.review.id }, other.id)).status).toBe(404)
  await Promise.all([approval(result.review.id), approval(result.review.id)])
  await dispatchStudioAgendas(env, sendAt - 1)
  expect(send).not.toHaveBeenCalled()
  workspace.events[0].title = 'Updated at delivery'
  workspace.tasks[0].done = true
  await updateWorkspace()
  await Promise.all([dispatchStudioAgendas(env, sendAt), dispatchStudioAgendas(env, sendAt)])
  expect(send).toHaveBeenCalledTimes(1)
  const email = send.mock.calls[0][0]
  expect(email.to).toBe(member.email)
  expect(email.text).toContain('Updated at delivery')
  expect(email.text).not.toMatch(/Morning meeting|Open task|Private event|Completed task|Other task/)
  expect((await call().then((response) => response.json())).receipts[0]).toMatchObject({
    status: 'sent',
    providerId: 'receipt-1',
  })
})

it('invalidates a replaced review, denies changed read grants, and cancels a schedule', async () => {
  const first = await review()
  const second = await review()
  expect((await call({ action: 'approve', id: first.review.id })).status).toBe(404)
  workspace.members[0].agentAccess = ['agenda', 'readCalendar']
  await updateWorkspace()
  expect((await call({ action: 'approve', id: second.review.id })).status).toBe(403)
  expect((await call(draft)).status).toBe(403)
  workspace.members[0].agentAccess = [...member.agentAccess]
  await updateWorkspace()
  const restored = await review()
  expect(restored.review).toMatchObject({ calendar: true, tasks: true })
  await approval(restored.review.id)
  expect((await call({ action: 'cancel', id: restored.review.id })).status).toBe(200)
  expect((await call({ action: 'approve', id: restored.review.id })).status).toBe(409)
  await dispatchStudioAgendas(env, sendAt)
  expect(send).not.toHaveBeenCalled()
})

it.each([
  { email: 'changed@example.com' },
  { active: false },
  { access: ['Calendar'] },
  { agentAccess: ['readCalendar', 'readProjects'] },
])('blocks delivery when the approved account changes %j', async (change) => {
  const { review: preview } = await review()
  await approval(preview.id)
  Object.assign(workspace.members[0], change)
  await updateWorkspace()
  await dispatchStudioAgendas(env, sendAt)
  expect(send).not.toHaveBeenCalled()
  expect(
    await env.DB.prepare('SELECT status FROM studio_agenda WHERE id=?').bind(preview.id).first('status'),
  ).toBe('failed')
})

it('retries confirmed rejections and never retries an uncertain delivery', async () => {
  const { review: preview } = await review()
  await approval(preview.id)
  send.mockRejectedValueOnce({ code: 'E_RATE_LIMIT_EXCEEDED' }).mockRejectedValueOnce(new Error('Timeout'))
  await dispatchStudioAgendas(env, sendAt)
  await dispatchStudioAgendas(env, sendAt + 60_000)
  expect(send).toHaveBeenCalledTimes(1)
  await dispatchStudioAgendas(env, sendAt + 5 * 60_000)
  await dispatchStudioAgendas(env, sendAt + 10 * 60_000)
  expect(send).toHaveBeenCalledTimes(2)
  expect((await call().then((response) => response.json())).receipts[0]).toMatchObject({
    status: 'uncertain',
  })
})

it('resolves time zones and rejects nonexistent and ambiguous local times', async () => {
  expect(agendaInstant('2027-01-02T09:15', 'Asia/Kathmandu')).toBe(Date.parse('2027-01-02T03:30:00Z'))
  expect(() => agendaInstant('2027-03-14T02:30', 'America/Los_Angeles')).toThrow(/clock change/)
  expect(() => agendaInstant('2027-11-07T01:30', 'America/Los_Angeles')).toThrow(/clock change/)
  expect(() => agendaInstant('2027-01-02T24:00', 'UTC')).toThrow(/valid send/)
})
