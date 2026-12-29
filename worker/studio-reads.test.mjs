import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../vm/storage.mjs'
import { emptyWorkspace } from '../src/model'
import { allowed } from '../src/agent-permissions'
import { studioRead, studioTools } from './studio-reads'
import { assistantRoute } from './assistant'
import { guardStudioReply } from './studio-review'
import { parseCrmAction } from '../src/assistant-crm'

let dir, env, auth
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'studio-reads-'))
  env = { DB: openDatabase(dir), REFUSELESS_API_KEY: 'fixture', REFUSELESS_MODEL: 'fixture' }
  const member = {
    id: 'me',
    email: 'me@example.org',
    role: 'member',
    active: true,
    access: ['Inbox', 'Files', 'Calendar', 'Projects'],
    agentAccess: ['api', 'readFiles'],
  }
  auth = {
    sessionHash: 'test',
    member,
    state: { workspace: { ...emptyWorkspace(), members: [member] }, revision: 1, embedded: true },
  }
  await env.DB.prepare(
    "INSERT INTO workspace_state(id,document,revision,last_write,updated_at) VALUES(1,?,1,'seed','2026-01-01')",
  )
    .bind(JSON.stringify(auth.state.workspace))
    .run()
  await env.DB.prepare(
    "INSERT INTO member_sessions(token_hash,member_id,member_email,created_at,expires_at) VALUES ('test','me','me@example.org','2026-01-01','2099-01-01')",
  ).run()
})
afterEach(() => {
  vi.unstubAllGlobals()
  env.DB.close()
  rmSync(dir, { recursive: true })
})
const run = (name, args = {}) => studioRead(env, auth, name, args)
const ask = (values = {}) =>
  assistantRoute(
    new Request('https://example.org/api/assistant', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        provider: 'refuseless',
        section: 'Files',
        message: 'What files are visible?',
        useRecords: true,
        ...values,
      }),
    }),
    env,
    auth,
  )
it('keeps file grants separate from AI access and never includes blobs or private files', async () => {
  for (const [id, owner, shared] of [
    ['own', 'me', 0],
    ['visible', 'other', 1],
    ['limited', 'other', 0],
    ['secret', 'other', 0],
    ['attachment', 'me', null],
  ]) {
    await env.DB.prepare(
      "INSERT INTO workspace_files(id,owner_id,drive_shared,name,media_type,size,created_at) VALUES(?,?,?,?,'text/plain',15,'2027-01-01')",
    )
      .bind(id, owner, shared, id)
      .run()
  }
  await env.DB.prepare("INSERT INTO file_shares VALUES ('limited','me','1')").run()
  expect((await run('list_files')).rows.map((r) => r.name).sort()).toEqual(['limited', 'own', 'visible'])
  expect(Object.keys((await run('list_files')).rows[0]).sort()).toEqual(['createdAt', 'name', 'size'])
  await env.DB.prepare('DELETE FROM file_shares').run()
  expect((await run('list_files', { q: 'limited' })).rows).toEqual([])
  auth.member.role = 'admin'
  expect((await run('list_files', { q: 'secret' })).rows).toEqual([])
  auth.member.role = 'member'
  auth.member.access = []
  await expect(run('list_files')).rejects.toMatchObject({ status: 403 })
  auth.member.access = ['Files']
  auth.member.agentAccess = ['api']
  await expect(run('list_files')).rejects.toMatchObject({ status: 403 })
})
it('isolates own Inbox, requires extra body access and respects unread filter', async () => {
  for (const [id, owner, read] of [
    ['mine', 'me', 0],
    ['other', 'other', 0],
    ['read', 'me', 1],
  ]) {
    await env.DB.prepare(
      "INSERT INTO mailbox(id,member_id,sent,is_read,message,folder) VALUES(?,?,0,?,?,'inbox')",
    )
      .bind(id, owner, read, JSON.stringify({ subject: id, body: 'body-' + id, from: 'fixture' }))
      .run()
  }
  auth.member.agentAccess.push('readInbox')
  const result = await run('list_mail', { unread: true })
  expect(result.rows.map((r) => r.subject)).toEqual(['mine'])
  expect(JSON.stringify(result)).not.toContain('body-')
  await expect(run('read_mail', { id: 'mine' })).rejects.toMatchObject({ status: 403 })
  auth.member.agentAccess.push('readMailBody')
  expect(await run('read_mail', { id: 'mine' })).toEqual({ excerpt: 'body-mine' })
  expect(await run('read_mail', { id: 'other' })).not.toHaveProperty('excerpt')
})
it('calls only granted tools in a bounded provider conversation', async () => {
  const model = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        choices: [
          {
            message: {
              tool_calls: [{ id: '1', type: 'function', function: { name: 'list_files', arguments: '{}' } }],
            },
          },
        ],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ choices: [{ message: { content: '{"reply":"No visible files."}' } }] }),
    )
  vi.stubGlobal('fetch', model)
  expect(await (await ask()).json()).toEqual({ reply: 'No visible files.' })
  const requests = model.mock.calls.map(([, init]) => JSON.parse(init.body))
  expect(requests[0].tools.map((t) => t.function.name)).toEqual(['list_files'])
  expect(requests[1].messages.at(-1)).toMatchObject({ role: 'tool', tool_call_id: '1' })
  model.mockResolvedValueOnce(
    Response.json({
      choices: [
        {
          message: {
            tool_calls: [{ id: '1', type: 'function', function: { name: 'read_mail', arguments: '{}' } }],
          },
        },
      ],
    }),
  )
  await expect(ask()).rejects.toMatchObject({ status: 403 })
  expect(model).toHaveBeenCalledTimes(3)
})
it('does not expose tools to a deactivated account or widen a grant', async () => {
  expect(studioTools(auth.member)).toHaveLength(1)
  auth.member.agentAccess.push('agenda', 'writeTasks')
  expect(allowed(auth.member, 'agenda')).toBe(false)
  expect(allowed(auth.member, 'writeTasks')).toBe(false)
  auth.member.agentAccess.push('readProjects', 'readCalendar')
  expect(allowed(auth.member, 'agenda')).toBe(true)
  expect(allowed(auth.member, 'writeTasks')).toBe(true)
  auth.member.active = false
  expect(studioTools(auth.member)).toEqual([])
})
it('rejects substituted intent, filters and success claims, resolves self locally', () => {
  const draft = {
    reply: 'draft',
    crmAction: { type: 'mailDraft', to: 'fake@example.org', body: 'Body', subject: 'Test' },
  }
  const check = (proposal, message) => guardStudioReply(structuredClone(proposal), message, [], auth)
  expect(check(draft, 'draft a note')).not.toHaveProperty('crmAction')
  expect(check(draft, 'email me').crmAction.to).toBe('me@example.org')
  expect(check(draft, 'forget the email')).not.toHaveProperty('crmAction')
  expect(check({ reply: 'I scheduled the agenda email for tomorrow.' }, 'what happened').reply).not.toContain(
    'scheduled',
  )
  expect(
    check(
      { reply: 'invite', team: { type: 'onboard', name: 'Casey', email: 'casey@example.org' } },
      'Invite as admin',
    ),
  ).not.toHaveProperty('team')
  expect(
    parseCrmAction({
      type: 'contactList',
      kind: 'smart',
      name: 'Phone',
      filters: { mode: 'all', q: '', rules: [{ field: 'phone', op: 'present' }] },
    }).filters.rules[0].value,
  ).toBe('')
})

it('drafts my own open tasks locally without sending records to the model', async () => {
  const model = vi.fn()
  vi.stubGlobal('fetch', model)
  auth.member.agentAccess.push('readProjects', 'mailDraft')
  auth.state.workspace.tasks = [
    { title: 'Prepare report', done: false, assigneeId: 'me' },
    { title: 'Done task', done: true, assigneeId: 'me' },
    { title: 'Their task', done: false, assigneeId: 'them' },
  ]
  const res = await ask({ message: 'Draft an email to me with my own open tasks and subject My tasks.' })
  expect((await res.json()).crmAction).toEqual({
    type: 'mailDraft',
    body: '- Prepare report',
    subject: 'My tasks',
    to: 'me@example.org',
  })
  expect(model).not.toHaveBeenCalled()
})
it('blocks a provider tool call if permissions change while the answer is pending', async () => {
  const model = vi.fn(async () => {
    await env.DB.prepare("UPDATE member_sessions SET revoked_at='2026-01-02'").run()
    return Response.json({
      choices: [
        { message: { tool_calls: [{ id: '1', function: { name: 'list_files', arguments: '{}' } }] } },
      ],
    })
  })
  vi.stubGlobal('fetch', model)
  await expect(ask()).rejects.toMatchObject({ status: 409 })
  expect(model).toHaveBeenCalledTimes(1)
})
