import { mkdtempSync, rmdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { emptyWorkspace } from '../src/model'
import { parseStudioRecordAction, studioRecordInstruction } from '../src/studio-records'
import { openDatabase } from '../vm/storage.mjs'
import { requireWorkspace, writeWorkspace } from './platform'
import { lookup } from './records'
import { applyStudioRecord, reviewStudioRecord } from './studio-records'

const member = {
  id: 'self',
  email: 'member@example.test',
  name: 'Example member',
  role: 'member',
  active: true,
  quotaGB: 0,
  access: ['Projects', 'Calendar', 'Pipeline', 'Social'],
  agentAccess: [
    'readProjects',
    'writeTasks',
    'readCalendar',
    'writeCalendar',
    'readPipeline',
    'moveDeals',
    'readSocial',
    'draftSocial',
  ],
}
const other = { ...member, id: 'other', email: 'other@example.test' }
const move = { type: 'moveDeal', dealId: 'mine', stageId: 'closed' }
const event = {
  type: 'createEvent',
  title: 'Planning',
  start: '2027-01-15T09:00:00-08:00',
  end: '2027-01-15T09:30:00-08:00',
  meetingUrl: 'https://meet.example.test/room',
}
let dir, env
const auth = async () => ({ member, state: await requireWorkspace(env), sessionHash: 'test-session' })
const apply = async (action) => {
  const session = await auth()
  return applyStudioRecord(env, session, action, session.state.revision)
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'studio-records-'))
  env = { DB: openDatabase(dir) }
  const ws = {
    ...emptyWorkspace(),
    members: [member, other],
    pipelines: [{ id: 'sales', name: 'Sales' }],
    stages: [
      { id: 'open', name: 'Open', color: '', outcome: 'open', pipelineId: 'sales' },
      { id: 'closed', name: 'Won', color: '', outcome: 'won', pipelineId: 'sales' },
    ],
    projects: [
      { id: 'visible', name: 'Visible project', ownerId: 'self', dealId: '', description: '', due: '' },
      { id: 'hidden', name: 'Hidden project', ownerId: 'other', dealId: '', description: '', due: '' },
    ],
  }
  await env.DB.prepare(
    'INSERT INTO workspace_state(id, document, revision, last_write, updated_at) VALUES(1, ?, 1, ?, ?)',
  )
    .bind(JSON.stringify(ws), 'seed', '2026-01-01T00:00:00Z')
    .run()
  await env.DB.prepare(
    'INSERT INTO member_sessions(token_hash, member_id, member_email, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
  )
    .bind('test-session', member.id, member.email, '2026-01-01T00:00:00Z', '2099-01-01T00:00:00Z')
    .run()
  const state = await requireWorkspace(env)
  const deal = {
    id: 'mine',
    title: 'Example deal',
    contactId: '',
    ownerId: 'self',
    stageId: 'open',
    value: 0,
    notes: '',
    updatedAt: '',
  }
  await writeWorkspace(env, state, {
    ...state.workspace,
    deals: [
      deal,
      { ...deal, id: 'hidden', ownerId: 'other', title: 'Hidden deal' },
      ...Array.from({ length: 100 }, (_, i) => ({ ...deal, id: 'later-' + i })),
    ],
  })
})

afterEach(() => {
  env?.DB.close()
  rmSync(join(dir, 'workspace.sqlite'), { force: true })
  rmdirSync(dir)
})

it('validates action fields, real dates, offsets and HTTPS video; excludes routed social drafts', () => {
  expect(parseStudioRecordAction(event)).toEqual(event)
  expect(() =>
    parseStudioRecordAction({ ...event, meetingUrl: 'https://user:password@meet.example.test' }),
  ).toThrow()
  expect(() => parseStudioRecordAction({ ...event, start: '2027-01-15T09:00:00' })).toThrow()
  expect(() => parseStudioRecordAction({ ...event, start: '2027-02-30T09:00:00Z' })).toThrow()
  expect(() => parseStudioRecordAction({ ...move, stageId: '../wrong!' })).toThrow()
  expect(() =>
    parseStudioRecordAction({ type: 'draftSocial', platform: 'TikTok', text: 'Caption' }),
  ).toThrow()
  expect(() =>
    parseStudioRecordAction({ type: 'draftSocial', platform: 'X', text: 'Caption', scheduledAt: '' }),
  ).toThrow()
  expect(studioRecordInstruction({ ...member, agentAccess: [] })).toBe('')
})

it('requires read, write and module access and scopes project and task mutations to self', async () => {
  const task = { type: 'createTask', projectId: 'visible', title: 'Follow up', due: '2027-01-15' }
  const session = await auth()
  for (const actor of [
    { ...member, agentAccess: ['readProjects'] },
    { ...member, agentAccess: ['writeTasks'] },
    { ...member, access: ['Overview'] },
  ]) {
    await expect(reviewStudioRecord(env, { ...session, member: actor }, task)).rejects.toMatchObject({
      status: 403,
    })
  }
  await expect(reviewStudioRecord(env, session, { ...task, projectId: 'hidden' })).rejects.toMatchObject({
    status: 404,
  })
  const { recordId } = await (await apply(task)).json()
  await apply({ type: 'setTaskDone', taskId: recordId, done: true })
  expect((await auth()).state.workspace.tasks).toMatchObject([
    { id: recordId, done: true, assigneeId: 'self' },
  ])
  const current = await auth()
  await expect(
    reviewStudioRecord(
      env,
      { ...current, member: other },
      { type: 'setTaskDone', taskId: recordId, done: false },
    ),
  ).rejects.toMatchObject({ status: 404 })
  await apply({ type: 'setTaskDone', taskId: recordId, done: false })
  expect((await auth()).state.workspace.tasks).toMatchObject([{ id: recordId, done: false }])
})

it('writes a personal event with the reviewed offset converted to UTC and rejects own overlap', async () => {
  expect((await reviewStudioRecord(env, await auth(), event)).details).toContain('Starts: ' + event.start)
  await apply(event)
  expect((await auth()).state.workspace.events).toMatchObject([
    { memberId: 'self', shared: false, start: '2027-01-15T17:00:00.000Z', meetingUrl: event.meetingUrl },
  ])
  await expect(apply(event)).rejects.toMatchObject({ status: 409 })
})

it('moves only a visible normalized deal and rejects a stale confirmation', async () => {
  const session = await auth()
  expect(session.state.embedded).toBe(false)
  expect(session.state.workspace.deals.some(({ id }) => id === 'mine')).toBe(false)
  await expect(reviewStudioRecord(env, session, { ...move, dealId: 'hidden' })).rejects.toMatchObject({
    status: 404,
  })
  expect((await reviewStudioRecord(env, session, move)).details).toContain('To: Sales / Won')
  await apply(move)
  expect(await lookup(env, 'deals', ['mine', 'hidden'])).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: 'mine', stageId: 'closed' }),
      expect.objectContaining({ id: 'hidden', stageId: 'open' }),
    ]),
  )
  await expect(applyStudioRecord(env, session, event, session.state.revision)).rejects.toMatchObject({
    status: 409,
  })
  await expect(applyStudioRecord(env, await auth(), event, session.state.revision)).rejects.toMatchObject({
    status: 409,
  })
})

it('saves an unscheduled social draft without contacting a provider', async () => {
  await apply({ type: 'draftSocial', platform: 'LinkedIn', text: 'Caption' })
  const [post] = (await auth()).state.workspace.posts
  expect(post).toMatchObject({
    status: 'draft',
    scheduledAt: '',
    fileId: '',
    platform: 'LinkedIn',
    text: 'Caption',
  })
  expect(post).not.toHaveProperty('accountId')
})
it('rejects a revoked browser session even when the revision still matches', async () => {
  const session = await auth()
  await env.DB.prepare('UPDATE member_sessions SET revoked_at=? WHERE token_hash=?')
    .bind('2026-01-02T00:00:00Z', session.sessionHash)
    .run()
  await expect(applyStudioRecord(env, session, event, session.state.revision)).rejects.toMatchObject({
    status: 409,
  })
  expect((await auth()).state.workspace.events).toEqual([])
})
