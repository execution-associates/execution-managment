import { identifyMember } from './member-mcp'
import { runPersonalTool } from './personal-tools'
import { dispatchCampaigns } from './campaigns'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../vm/storage.mjs'
import worker from './runtime'
const origin = 'https://crm.example.org'
let directory, env, owner
const session = (response) => response.headers.get('Set-Cookie').split(';')[0]
const api = (cookie, path, body, token) =>
  worker.fetch(
    new Request(origin + '/api/' + path, {
      method: !body ? 'GET' : path === 'workspace' ? 'PUT' : 'POST',
      headers: {
        origin,
        Cookie: cookie,
        'Content-Type': 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    }),
    env,
    {},
  )
const get = async (cookie = owner) => (await api(cookie, 'workspace')).json()
async function edit(f) {
  const data = await get()
  f(data.workspace)
  const response = await api(owner, 'workspace', data)
  if (!response.ok) throw Error(await response.text())
}
async function create(id, agentAccess = [], role = 'member') {
  await edit((w) =>
    w.members.push({
      id,
      name: id,
      email: id + '@example.org',
      agentAccess,
      role,
      access: ['Overview'],
      active: true,
      quotaGB: 1,
    }),
  )
  const { token } = await (await api(owner, 'invites', { memberId: id })).json()
  return session(await api('', 'login', { token, passphrase: crypto.randomUUID() }))
}
const email = {
  reply: 'Review this',
  rules: [
    {
      channel: 'email',
      name: 'Welcome',
      trigger: 'contact.created',
      provider: 'cloudflare',
      body: 'Hello',
      subject: 'Welcome',
      delayMinutes: 0,
      enabled: true,
    },
  ],
}
const hire = { reply: 'Review', team: { type: 'onboard', name: 'Terry', email: 'terry@example.org' } }
const suspend = (name) => ({ reply: 'Review', team: { type: 'offboard', name } })
const apply = (cookie, proposal, extra = {}) =>
  api(cookie, 'assistant/apply', { proposal, via: 'api', confirm: true, ...extra })
async function reviewed(cookie, proposal, extra = {}) {
  respond(proposal)
  const message = proposal.team
    ? 'Review teammate ' + proposal.team.name
    : proposal.crmAction?.listName || 'Prepare a paused workflow'
  const res = await api(cookie, 'assistant', { ...ask, message })
  expect(res.status).toBe(200)
  return apply(cookie, await res.json(), extra)
}
const ask = { provider: 'openrouter', message: 'Help me' }
const respond = (proposal) =>
  fetch.mockResolvedValueOnce(
    Response.json({ choices: [{ message: { content: JSON.stringify(proposal) } }] }),
  )
beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'crm-access-'))
  env = {
    DB: openDatabase(directory),
    ADMIN_TOKEN: crypto.randomUUID(),
    CREDENTIALS_KEY: crypto.randomUUID(),
    MCP_TOKEN: crypto.randomUUID(),
    MCP_SCOPES: 'studio:chat',
  }
  owner = session(await api('', 'login', { token: env.ADMIN_TOKEN }))
  expect(
    (
      await api(owner, 'assistant/connection', {
        provider: 'openrouter',
        key: crypto.randomUUID(),
        model: 'example/private',
      })
    ).status,
  ).toBe(200)
  vi.stubGlobal('fetch', vi.fn())
})
afterEach(() => {
  vi.unstubAllGlobals()
  env.DB.close()
  rmSync(directory, { recursive: true, force: true })
})

it('defaults to no AI and prevents permission escalation and disclosure in ordinary workspace writes', async () => {
  const user = await create('Jordan')
  await create('Rae', ['api', 'offboard'])
  for (const path of [
    'assistant',
    'assistant/client',
    'assistant/live',
    'assistant/pair',
    'assistant/connection',
    'assistant/apply',
  ])
    expect((await api(user, path, ask)).status).toBe(403)
  const snapshot = await get(user)
  expect(snapshot.workspace.members.find((m) => m.name === 'Rae').agentAccess).toBeUndefined()
  expect((await api(user, 'workspace', snapshot)).status).toBe(200)
  const data = await get(user)
  data.workspace.members.find((m) => m.id === 'Jordan').agentAccess = ['api', 'onboard']
  expect((await api(user, 'workspace', data)).status).toBe(403)
  expect(fetch).not.toHaveBeenCalled()
})
it('permits API chat and personal connections while restricting team settings and privileged prompts', async () => {
  const user = await create('Jordan', ['api'])
  const status = await (await api(user, 'assistant')).json()
  expect(status.connections.openrouter).toEqual({ configured: true, model: '', saved: false })
  expect(status.editable).toBe(true)
  expect(status.pair).toBe(false)
  for (const path of ['assistant/client', 'assistant/connection', 'assistant/pair', 'assistant/live'])
    expect((await api(user, path, ask)).status).toBe(403)
  for (const key of ['operations', 'siteEdit', 'briefing', 'report'])
    expect((await api(user, 'assistant', { ...ask, [key]: true })).status).toBe(403)
  expect(fetch).not.toHaveBeenCalled()
  respond({ reply: 'Hi' })
  expect((await api(user, 'assistant', ask)).status).toBe(200)
  expect(fetch.mock.calls[0][1].body).not.toContain('Jordan')
  for (const value of [
    email,
    hire,
    suspend('Rae'),
    { reply: 'Hi', pipeline: { name: 'Sales', stages: ['New'] } },
  ]) {
    respond(value)
    expect((await api(user, 'assistant', ask)).status).toBe(403)
    expect((await apply(user, value)).status).toBe(403)
  }
})
it('email-only saves paused validated drafts and rechecks permissions before confirmation', async () => {
  const user = await create('Jordan', ['email', 'api'])
  respond(email)
  const proposal = await (await api(user, 'assistant', ask)).json()
  expect(proposal.rules[0].enabled).toBe(false)
  expect((await get()).workspace.rules).toHaveLength(0)
  expect((await apply(user, proposal, { confirm: false })).status).toBe(400)
  expect((await apply(user, proposal, { via: 'cli' })).status).toBe(403)
  expect((await apply(user, hire)).status).toBe(403)
  expect(
    (await apply(user, { ...email, rules: [{ ...email.rules[0], channel: 'sms', provider: 'twilio' }] }))
      .status,
  ).toBe(403)
  expect((await apply(user, proposal)).status).toBe(200)
  expect((await get()).workspace.rules).toMatchObject([{ enabled: false, channel: 'email' }])
  await edit((w) => (w.members[1].agentAccess = ['api']))
  expect((await apply(user, proposal)).status).toBe(403)
})

it('reviews contact lists and private email drafts before saving through the CRM assistant', async () => {
  const user = await create('Jordan', ['api'])
  const contactList = {
    reply: 'Review this smart list.',
    crmAction: {
      type: 'contactList',
      kind: 'smart',
      name: 'Newsletter',
      filters: { q: '', mode: 'all', rules: [{ field: 'tag', op: 'equals', value: 'News' }] },
    },
  }
  const mailDraft = {
    reply: 'Review this email draft.',
    crmAction: {
      type: 'mailDraft',
      to: 'avery@example.org',
      subject: 'Thank you',
      body: 'Hi Avery,\n\nThanks for the feedback.',
    },
  }
  const confirmationId = crypto.randomUUID()
  expect((await apply(user, contactList)).status).toBe(403)
  expect((await apply(user, mailDraft, { confirmationId })).status).toBe(403)
  await edit((w) => w.members[1].access.push('Contacts', 'Inbox'))
  expect((await apply(user, contactList)).status).toBe(403)
  expect((await apply(user, mailDraft, { confirmationId })).status).toBe(403)
  await edit((w) => w.members[1].agentAccess.push('contactList', 'mailDraft'))

  respond(contactList)
  const listReview = await api(user, 'assistant', ask)
  expect(listReview.status).toBe(200)
  expect(fetch.mock.calls[0][1].body).toContain('For a contact list')
  expect(await (await api(user, 'contact-lists?listsOnly')).json()).toEqual({ lists: [] })
  const proposal = await listReview.json()
  expect((await apply(user, proposal, { confirm: false })).status).toBe(400)
  expect((await apply(user, { ...proposal, rules: email.rules })).status).toBe(400)
  expect((await apply(user, proposal)).status).toBe(200)
  expect((await apply(user, proposal)).status).toBe(409)
  expect((await (await api(user, 'contact-lists?listsOnly')).json()).lists).toEqual([
    expect.objectContaining({ name: 'Newsletter', smart: true, editable: true }),
  ])

  respond(mailDraft)
  const draftProposal = await (
    await api(user, 'assistant', { ...ask, message: 'Draft a note to avery@example.org' })
  ).json()
  const readDrafts = async (cookie) => (await (await api(cookie, 'mail/drafts')).json()).drafts
  expect(await readDrafts(user)).toEqual([])
  expect((await apply(user, draftProposal, { confirmationId, confirm: false })).status).toBe(400)
  expect((await apply(user, draftProposal, { confirmationId })).status).toBe(200)
  expect((await apply(user, draftProposal, { confirmationId })).status).toBe(200)
  expect(await readDrafts(user)).toEqual([
    expect.objectContaining({
      draftId: confirmationId,
      to: 'avery@example.org',
      subject: 'Thank you',
      body: mailDraft.crmAction.body,
    }),
  ])
  expect(await readDrafts(owner)).toEqual([])
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('freezes an opted-in campaign audience and schedules only after its separate approval', async () => {
  const manager = await create('Rae', ['api', 'contactList', 'campaign'], 'manager')
  const staff = await create('Mira', ['api'])
  await edit((w) => {
    for (const member of w.members.slice(1)) member.access.push('Contacts', 'Workflows')
  })
  for (const [id, emailConsent] of [
    ['avery', true],
    ['morgan', false],
  ]) {
    await env.DB.prepare("INSERT INTO crm_contacts(id,data,updated) VALUES(?,?,'today')")
      .bind(id, JSON.stringify({ id, name: id, email: id + '@example.org', emailConsent, tags: 'News' }))
      .run()
  }
  const listReview = {
    reply: 'Review this list.',
    crmAction: {
      type: 'contactList',
      kind: 'smart',
      name: 'Newsletter',
      filters: { q: '', mode: 'all', rules: [{ field: 'tag', op: 'equals', value: 'News' }] },
    },
  }
  expect((await reviewed(manager, listReview)).status).toBe(200)

  env.EMAIL_FROM = 'news@example.org'
  env.EMAIL = { send: vi.fn(async () => ({ messageId: 'synthetic' })) }
  env.AUTOMATION_PUBLIC_URL = origin
  env.AUTOMATION_UNSUBSCRIBE_SECRET = 's'.repeat(32)
  env.AUTOMATION_SEND_ENABLED = 'false'
  const start = new Date(Date.now() + 86_400_000).toISOString().replace(/\.\d{3}Z$/, 'Z')
  const campaign = {
    reply: 'Review this scheduled campaign.',
    crmAction: {
      type: 'campaign',
      name: 'Newsletter launch',
      listName: 'Newsletter',
      provider: 'cloudflare',
      start,
      steps: [{ subject: 'News for {{firstName}}', body: 'Hello!', wait: 0 }],
    },
  }
  const confirmationId = crypto.randomUUID()
  expect((await apply(staff, campaign, { confirmationId })).status).toBe(403)
  expect(
    (
      await reviewed(
        manager,
        { ...campaign, crmAction: { ...campaign.crmAction, start: '2020-01-01T12:00:00Z' } },
        { confirmationId },
      )
    ).status,
  ).toBe(400)
  expect(
    (
      await reviewed(
        manager,
        { ...campaign, crmAction: { ...campaign.crmAction, listName: 'Missing' } },
        { confirmationId },
      )
    ).status,
  ).toBe(404)
  respond(campaign)
  const proposal = await (
    await api(manager, 'assistant', { ...ask, message: 'Schedule a campaign to Newsletter' })
  ).json()
  expect((await (await api(manager, 'campaigns')).json()).rows).toEqual([])
  expect((await apply(manager, proposal, { confirmationId, confirm: false })).status).toBe(400)
  const response = await apply(manager, proposal, { confirmationId })
  expect(response.status).toBe(200)
  const { row } = await response.json()
  expect(row).toMatchObject({
    id: confirmationId,
    status: 'draft',
    total: 1,
    config: { start: Date.parse(start) },
  })
  expect((await (await apply(manager, proposal, { confirmationId })).json()).row).toEqual(row)

  const launch = (approved) =>
    api(manager, 'campaigns', { action: 'launch', id: row.id, revision: row.revision, approved })
  expect((await launch(1)).status).toBe(400)
  env.AUTOMATION_SEND_ENABLED = 'true'
  expect((await launch(2)).status).toBe(409)
  const scheduled = await launch(1)
  expect(scheduled.status).toBe(200)
  expect((await scheduled.json()).row).toMatchObject({ id: row.id, status: 'active', total: 1 })
  expect((await launch(1)).status).toBe(409)
  await dispatchCampaigns(env, Date.parse(start) - 1)
  expect(env.EMAIL.send).not.toHaveBeenCalled()
  await dispatchCampaigns(env, Date.parse(start))
  expect(env.EMAIL.send).toHaveBeenCalledTimes(1)
  expect(env.EMAIL.send.mock.calls[0][0].to).toBe('avery@example.org')
  expect(fetch).toHaveBeenCalledTimes(4)
})
it('Studio undo removes only confirmed, unedited paused drafts belonging to the requester', async () => {
  const user = await create('Jordan', ['email', 'api'])
  const colleague = await create('Rae', ['email', 'api'])
  const { addedRules } = await (await reviewed(user, email)).json()
  const undo = (cookie, extra = {}) =>
    api(cookie, 'assistant/undo', { confirm: true, rules: addedRules, ...extra })
  expect(addedRules).toEqual((await get()).workspace.rules)
  expect(addedRules[0]).toMatchObject({ draftedBy: 'Jordan', enabled: false })
  expect((await undo(user, { confirm: false })).status).toBe(400)
  expect((await undo(colleague)).status).toBe(403)
  expect((await undo(colleague, { rules: [{ ...addedRules[0], draftedBy: 'Rae' }] })).status).toBe(409)
  await edit((workspace) => (workspace.rules[0].enabled = true))
  expect((await undo(user)).status).toBe(409)
  await edit((workspace) => (workspace.rules[0].enabled = false))
  const other = await (await reviewed(colleague, email)).json()
  expect((await undo(user)).status).toBe(200)
  expect((await get()).workspace.rules).toEqual(other.addedRules)
  expect((await undo(user)).status).toBe(409)
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('Studio undo preserves a pipeline referenced by a saved website draft', async () => {
  const pipelines = [{ id: 'studio-pipeline', name: 'Studio fixture' }]
  const stages = [
    { id: 'studio-stage', pipelineId: 'studio-pipeline', name: 'New', outcome: 'open', color: '#123456' },
  ]
  await edit((workspace) => {
    workspace.pipelines.push(...pipelines)
    workspace.stages.push(...stages)
  })
  await env.DB.prepare('INSERT INTO website_settings (id, revision, draft) VALUES (1, 1, ?)')
    .bind(JSON.stringify({ dealStageId: 'studio-stage' }))
    .run()
  const undo = () => api(owner, 'assistant/undo', { confirm: true, pipelines, stages })
  expect((await undo()).status).toBe(409)
  expect((await get()).workspace.stages).toContainEqual(stages[0])
  await env.DB.prepare('DELETE FROM website_settings WHERE id=1').run()
  expect((await undo()).status).toBe(200)
  expect((await get()).workspace.stages).not.toContainEqual(stages[0])
  expect(fetch).not.toHaveBeenCalled()
})
it('Studio undo leaves a paused draft with delivery history intact', async () => {
  const { addedRules } = await (await reviewed(owner, email)).json()
  await env.DB.prepare(
    `
    INSERT INTO automation_outbox (
      id, event_id, rule_id, rule_name, contact_id, channel, provider, recipient, subject, body,
      status, due_at, created_at, updated_at
    ) VALUES ('fixture', 'fixture', ?, 'Welcome', 'contact', 'email', 'cloudflare',
      'fixture@example.org', 'Welcome', 'Hello', 'accepted', 0, 0, 0)
  `,
  )
    .bind(addedRules[0].id)
    .run()
  const response = await api(owner, 'assistant/undo', { confirm: true, rules: addedRules })
  expect(response.status).toBe(409)
  expect((await get()).workspace.rules).toEqual(addedRules)
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('separates onboarding from suspension, protects privileged accounts and revokes sessions and invites', async () => {
  const recruiter = await create('Jordan', ['api', 'onboard'])
  const operator = await create('Rae', ['api', 'offboard'])
  const lead = await create('Sam', [], 'manager')
  expect((await apply(operator, hire)).status).toBe(403)
  expect((await apply(recruiter, { ...hire, team: { ...hire.team, role: 'admin' } })).status).toBe(400)
  expect((await api(recruiter, 'invites', { memberId: 'Sam' })).status).toBe(403)
  const result = await (await reviewed(recruiter, hire)).json()
  const target = (await get()).workspace.members.find((m) => m.name === 'Terry')
  expect(target).toMatchObject({ active: true, role: 'member', access: ['Overview', 'Calendar'] })
  expect(target.agentAccess).toBeUndefined()
  expect((await reviewed(recruiter, hire)).status).toBe(400)
  const invited = session(
    await api('', 'login', { token: result.invitation.token, passphrase: crypto.randomUUID() }),
  )
  const pending = await (await api(owner, 'invites', { memberId: target.id })).json()
  for (const memberId of ['Sam', 'Jordan', 'Rae', 'administrator']) {
    expect(
      (
        await reviewed(operator, suspend(memberId === 'administrator' ? 'Administrator' : memberId), {
          memberId,
        })
      ).status,
    ).toBe(403)
  }
  expect((await api(lead, 'workspace')).status).toBe(200)
  expect((await apply(recruiter, suspend('Terry'), { memberId: target.id })).status).toBe(403)
  expect((await reviewed(operator, suspend('Terry'), { memberId: 'Jordan' })).status).toBe(409)
  expect((await reviewed(operator, suspend('Terry'), { memberId: target.id })).status).toBe(200)
  expect((await api(invited, 'workspace')).status).toBe(401)
  expect((await api('', 'login', { token: pending.token, passphrase: crypto.randomUUID() })).status).toBe(401)
  expect((await get()).workspace.members.find((m) => m.id === target.id).active).toBe(false)
  expect(fetch).toHaveBeenCalledTimes(8)
})
for (const client of ['codex', 'claude'])
  it(
    'limits a ' + client + ' runner to the active session and drops pending work on revocation',
    async () => {
      const user = await create('Jordan', ['cli', 'onboard'])
      expect((await api(user, 'assistant', ask)).status).toBe(403)
      const { key } = await (await api(user, 'assistant/client', { action: 'begin', client })).json()
      const runner = (token, action, data = {}) =>
        api('', 'studio-runner', { action, client, ...data }, token)
      const { grant } = await (await runner(key, 'connect')).json()
      const askCli = () => api(user, 'assistant/live', { action: 'ask', client, message: 'Invite Terry' })
      const { id } = await (await askCli()).json()
      const job = await (await runner(grant, 'next')).json()
      expect(job.format).toContain('onboard')
      expect(job.format).not.toContain('offboard')
      expect((await runner(grant, 'reply', { turnId: id, answer: JSON.stringify(email) })).status).toBe(400)
      expect((await runner(grant, 'reply', { turnId: id, answer: JSON.stringify(hire) })).status).toBe(200)
      const { answer } = await (await api(user, 'assistant/live', { action: 'poll', client, id })).json()
      expect(answer).toEqual(hire)
      expect((await api(user, 'assistant/live', { action: 'poll', client, id })).status).toBe(409)
      expect((await apply(user, answer, { via: 'cli' })).status).toBe(200)
      await askCli()
      await edit((w) => (w.members[1].agentAccess = []))
      expect((await runner(grant, 'next')).status).toBe(401)
      expect((await askCli()).status).toBe(403)
      expect((await apply(user, answer, { via: 'cli' })).status).toBe(403)
      expect(fetch).not.toHaveBeenCalled()
    },
  )

it('only allows toggling the author’s own email rule with a separate grant and Workflows', async () => {
  const author = await create('Alex', ['api', 'email'])
  const other = await create('Other', ['cli', 'email', 'activate'])
  await edit((w) => {
    w.members[1].access.push('Workflows')
    w.members[2].access.push('Workflows')
  })
  expect((await reviewed(author, email)).status).toBe(200)
  async function toggle(user, extra = {}) {
    const s = await get(user)
    const rule = s.workspace.rules[0]
    Object.assign(rule, { enabled: !rule.enabled }, extra)
    return (await api(user, 'workspace', s)).status
  }
  expect(await toggle(author)).toBe(403)
  expect(await toggle(other)).toBe(403)
  await edit((w) => w.members[1].agentAccess.push('activate'))
  expect(await toggle(author, { body: 'tamper' })).toBe(403)
  expect(await toggle(author, { channel: 'sms', provider: 'twilio' })).toBe(403)
  expect(await toggle(author)).toBe(200)
  expect((await get()).workspace.rules[0].enabled).toBe(true)
  expect(await toggle(author)).toBe(200)
  expect((await get()).workspace.rules[0].enabled).toBe(false)
  expect(fetch).toHaveBeenCalledTimes(1)
})

const access = async (cookie, id = '') =>
  (await api(cookie, 'mcp-access' + (id ? '?member=' + id : ''))).json()
async function change(cookie, action, extra = {}, id = '') {
  const { version } = await access(cookie, id)
  return api(cookie, 'mcp-access' + (id ? '?member=' + id : ''), { action, version, ...extra })
}
async function allow(id, grants) {
  const result = await change(owner, 'grant', { grants }, id)
  if (!result.ok) throw Error(await result.text())
}
const issue = async (cookie) => (await (await change(cookie, 'issue')).json()).token
const rpc = (token, name, args = {}) =>
  worker.fetch(
    new Request(origin + '/mcp', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: name ? 'tools/call' : 'tools/list',
        params: name ? { name, arguments: args } : {},
      }),
    }),
    env,
    {},
  )
async function run(token, name, args) {
  const data = await (await rpc(token, name, args)).json()
  if (!data.result || data.result.isError) throw Error(JSON.stringify(data))
  return JSON.parse(data.result.content[0].text)
}
it('offers migration planning over personal MCP and never expands an existing key', async () => {
  await allow('', ['integration_setup'])
  const key = await issue(owner)
  const plan = await run(key, 'integration_setup', { provider: 'import', columns: ['Email', 'Territory'] })
  expect(plan.suggestions).toEqual([
    { column: 1, target: 'email', review: false },
    { column: 2, target: 'custom', review: true },
  ])
  expect(JSON.stringify(plan)).not.toContain('Territory')
  await expect(run(key, 'integration_setup', { provider: 'import', rows: [{}] })).rejects.toThrow()
  expect(plan.instructions.join(' ')).toContain('Upload CSV')
  expect(plan.instructions.join(' ')).toContain('Import from CRM')
  expect((await change(owner, 'inherit')).status).toBe(200)
  expect((await rpc(key)).status).toBe(401)
})
it('drops delegations outside a new role without adding tools to an override', async () => {
  const user = await create('Mira', [], 'manager')
  await edit((w) => w.members[1].access.push('Contacts'))
  await allow('Mira', ['request_offboarding', 'list_contacts', 'create_contact'])
  const old = await issue(user)
  await edit((w) => {
    w.members[1].role = 'member'
  })
  expect((await rpc(old)).status).toBe(401)
  expect(await access(user)).toMatchObject({ grants: ['list_contacts'], inherited: false })
  const next = await issue(user)
  expect((await (await rpc(next, 'request_offboarding')).json()).error.code).toBe(-32602)
})
it('inherits scoped tools without an admin setup step and preserves explicit restrictions', async () => {
  const user = await create('Mira')
  await edit((w) => w.members[1].access.push('Contacts'))
  expect(await access(user)).toMatchObject({ inherited: true, grants: ['list_contacts', 'get_contact'] })
  const key = await issue(user)
  expect((await rpc(key)).status).toBe(200)
  expect((await (await rpc(key, 'create_contact')).json()).error.code).toBe(-32602)
  await edit((w) => (w.members[1].role = 'manager'))
  expect((await rpc(key)).status).toBe(401)
  expect((await access(user)).grants).toEqual([
    'list_contacts',
    'get_contact',
    'create_contact',
    'update_contact',
  ])
  await allow('Mira', [])
  await edit((w) => w.members[1].access.push('Calendar'))
  expect((await change(user, 'issue')).status).toBe(403)
  expect((await change(user, 'inherit')).status).toBe(403)
  expect((await change(owner, 'inherit', {}, 'Mira')).status).toBe(200)
  expect((await access(user)).grants).toContain('create_event')
  expect((await rpc(await issue(user))).status).toBe(200)
})
it('enforces custom role limits, propagates changes, and prevents unauthorized edits and deletion in use', async () => {
  const user = await create('Mira')
  const second = await create('Evan')
  const role = {
    id: 'sales',
    name: 'Sales team',
    base: 'member',
    access: ['Overview', 'Contacts'],
    agentAccess: ['api'],
    tools: ['list_contacts'],
  }
  await edit((w) => {
    w.customRoles = [role]
    for (const m of w.members.slice(1)) {
      m.customRoleId = role.id
      m.role = 'admin'
    }
  })
  const personal = await get(user)
  expect(personal.workspace.customRoles).toBeUndefined()
  expect(personal.workspace.members.find((m) => m.id === 'Mira')).toMatchObject({
    role: 'member',
    agentAccess: ['api'],
    access: role.access,
  })
  personal.workspace.customRoles = [role]
  expect((await api(user, 'workspace', personal)).status).toBe(403)
  const forged = await get(user)
  forged.workspace.members.find((m) => m.id === 'Mira').customRoleId = 'other'
  expect((await api(user, 'workspace', forged)).status).toBe(403)
  expect((await change(owner, 'grant', { grants: ['get_contact'] }, 'Mira')).status).toBe(403)
  const token = await issue(user)
  expect((await access(second)).grants).toEqual(['list_contacts'])
  await edit((w) => {
    w.customRoles[0].tools = ['list_events']
    w.customRoles[0].access = ['Overview', 'Calendar']
  })
  expect((await rpc(token)).status).toBe(401)
  for (const cookie of [user, second]) expect((await access(cookie)).grants).toEqual(['list_events'])
  const admin = await get()
  admin.workspace.customRoles = []
  expect((await api(owner, 'workspace', admin)).status).toBe(409)
  for (const invalid of [
    [role, { ...role, id: 'other', name: 'SALES team' }],
    [{ ...role, tools: ['run_report'] }],
    [{ ...role, tools: ['list_events'] }],
    [{ ...role, access: ['Overview', 'Team'] }],
  ]) {
    admin.workspace.customRoles = invalid
    expect((await api(owner, 'workspace', admin)).status).toBe(400)
  }
  await edit((w) => {
    for (const m of w.members) delete m.customRoleId
    w.customRoles = []
  })
  expect((await get()).workspace.customRoles).toEqual([])
})
it('rechecks every personal grant without relying on tool discovery', async () => {
  const user = await create('Mira')
  expect((await access(owner)).grants).toContain('run_report')
  expect((await change(owner, 'issue')).status).toBe(200)
  expect((await change(user, 'grant', { grants: ['list_team'] })).status).toBe(403)
  expect((await change(owner, 'grant', { grants: ['list_contacts'] }, 'Mira')).status).toBe(403)
  expect((await change(owner, 'grant', { grants: ['run_report'] }, 'Mira')).status).toBe(403)
  expect((await change(owner, 'grant', { grants: ['workspace_context'] }, 'Mira')).status).toBe(403)
  await allow('Mira', ['list_team'])
  expect((await change(owner, 'issue', {}, 'Mira')).status).toBe(403)
  const userVersion = (await access(user)).version
  const key = await issue(user)
  expect((await change(user, 'issue', { version: userVersion })).status).toBe(409)
  expect(JSON.stringify(await access(owner, 'Mira'))).not.toContain(key)
  expect((await (await rpc(key)).json()).result.tools.map((t) => t.name)).toEqual(['list_team'])
  for (const name of [
    'create_contact',
    'workspace_context',
    'propose_onboarding',
    'studio_read',
    'request_onboarding',
  ])
    expect((await (await rpc(key, name)).json()).error.code).toBe(-32602)
  expect((await run(key, 'list_team')).find((m) => m.id === 'Mira')).toEqual({ id: 'Mira', name: 'Mira' })
  await allow('Mira', ['read_website'])
  expect((await rpc(key)).status).toBe(401)
  const rotated = await issue(user)
  expect((await run(rotated, 'read_website')).copy).toBeNull()
  expect((await rpc(key)).status).toBe(401)
  expect((await rpc(env.MCP_TOKEN)).status).toBe(200)
  expect((await change(user, 'shared', { enabled: false })).status).toBe(403)
  expect((await change(owner, 'shared', { enabled: false })).status).toBe(200)
  expect((await rpc(env.MCP_TOKEN)).status).toBe(401)
  expect((await rpc(rotated)).status).toBe(200)
  await allow('Mira', [])
  expect((await rpc(rotated)).status).toBe(401)
  expect((await change(user, 'issue')).status).toBe(403)
})
it('keeps personal website changes in drafts, rejects routing changes and detects stale revisions', async () => {
  env.MCP_TOKEN = ''
  await allow('', ['draft_landing_page', 'edit_website_draft', 'read_website'])
  const key = await issue(owner)
  const slug = 'test'
  await run(key, 'draft_landing_page', {
    slug,
    copy: { headline: 'First', action: 'Contact', introduction: 'Welcome' },
  })
  const read = () => run(key, 'read_website', { slug })
  const draft = await read()
  expect(draft.copy.headline).toBe('First')
  expect(draft.copy.ownerId).toBeUndefined()
  const update = (copy) => run(key, 'edit_website_draft', { slug, revision: draft.revision, copy })
  await expect(update({ ownerId: 'new' })).rejects.toThrow()
  await update({ headline: 'Updated', buttonColor: '#0033ff' })
  await expect(update({ headline: 'Stale' })).rejects.toThrow()
  expect((await read()).copy.headline).toBe('Updated')
  expect((await env.DB.prepare('SELECT published FROM website_landing_pages').first()).published).toBeNull()
  expect((await change(owner, 'revoke')).status).toBe(200)
  expect((await rpc(key)).status).toBe(401)
})
it('binds invitations and suspensions to the signed-in person, pending request and live permission', async () => {
  const user = await create('Mira')
  await allow('Mira', ['request_onboarding'])
  let key = await issue(user)
  const hire = { name: 'Paula', email: 'paula@example.org' }
  const request = () => run(key, 'request_onboarding', hire)
  expect((await request()).status).toBe('pending_review')
  expect((await get()).workspace.members.some((m) => m.name === 'Paula')).toBe(false)
  const { pending } = await access(user)
  expect((await access(owner, 'Mira')).pending).toBeUndefined()
  expect((await change(owner, 'approve', { id: pending.id }, 'Mira')).status).toBe(403)
  await allow('Mira', ['request_onboarding', 'request_offboarding'])
  expect((await rpc(key)).status).toBe(401)
  key = await issue(user)
  expect((await change(user, 'approve', { id: pending.id })).status).toBe(403)
  await request()
  const approve = async () => change(user, 'approve', { id: (await access(user)).pending.id })
  expect((await (await approve()).json()).invitation.token).toBeTruthy()
  expect((await access(user)).pending).toBeUndefined()
  expect((await get()).workspace.members.find((m) => m.name === 'Paula').access).toEqual([
    'Overview',
    'Calendar',
  ])
  await run(key, 'request_offboarding', { name: 'Paula' })
  expect((await approve()).status).toBe(200)
  expect((await get()).workspace.members.find((m) => m.name === 'Paula').active).toBe(false)
  await edit((w) => (w.members[1].active = false))
  expect((await rpc(key)).status).toBe(401)
  await edit((w) => (w.members[1].active = true))
  expect((await access(owner, 'Mira')).grants).toEqual([])
})
it('keeps write responses minimal, mail personal, automation paused and removes keys on lost access', async () => {
  const user = await create('Mira')
  await edit((w) => w.members[1].access.push('Inbox', 'Contacts', 'Workflows'))
  await allow('Mira', ['create_contact', 'draft_workflows', 'list_mail', 'list_contacts'])
  let key = await issue(user)
  const contact = await run(key, 'create_contact', {
    name: 'Gina',
    notes: 'hidden',
    email: 'private@example.org',
  })
  expect(Object.keys(contact).sort()).toEqual(['id', 'status'])
  expect(await run(key, 'list_contacts', { q: 'hidden' })).toEqual([])
  expect(await run(key, 'list_contacts', { q: 'Gin' })).toContainEqual({
    id: contact.id,
    name: 'Gina',
    company: '',
  })
  for (const id of ['Mira', 'other'])
    await env.DB.prepare('INSERT INTO mailbox(id,member_id,sent,is_read,message) VALUES(?,?,0,0,?)')
      .bind(id, id, JSON.stringify({ id, subject: id, body: 'body', bcc: 'secret' }))
      .run()
  expect(await run(key, 'list_mail')).toEqual([{ id: 'Mira', subject: 'Mira' }])
  await expect(run(key, 'read_mail', { id: 'Mira' })).rejects.toThrow()
  await allow('Mira', ['read_mail', 'draft_workflows'])
  expect((await rpc(key)).status).toBe(401)
  key = await issue(user)
  await expect(run(key, 'read_mail', { id: 'other' })).rejects.toThrow()
  expect(await run(key, 'read_mail', { id: 'Mira' })).toEqual({ body: 'body' })
  await run(key, 'draft_workflows', { rules: email.rules })
  expect((await get()).workspace.rules.at(-1).enabled).toBe(false)
  await edit((w) => (w.members[1].access = ['Overview']))
  expect((await rpc(key)).status).toBe(401)
  expect(fetch).not.toHaveBeenCalled()
})

it('requires a separate task grant before reporting project health', async () => {
  const user = await create('Mira')
  await edit((w) => w.members[1].access.push('Projects'))
  await allow('Mira', ['list_projects'])
  const key = await issue(user)
  expect(await run(key, 'list_projects')).toEqual([])
  await expect(run(key, 'list_projects', { asOf: '2027-01-01' })).rejects.toThrow(/task read access/)
})

it('scopes deals, tasks and events to member ownership and blocks alternate assignees', async () => {
  const user = await create('Mira')
  await edit((w) => {
    const ownerId = w.members[0].id
    w.members[1].access.push('Projects', 'Pipeline', 'Calendar', 'Social')
    w.pipelines = [{ id: 'p', name: 'Sales' }]
    w.stages = ['new', 'closed'].map((id) => ({
      id,
      pipelineId: 'p',
      name: id,
      color: '#0066aa',
      outcome: 'open',
    }))
    for (const id of [ownerId, 'Mira']) {
      w.projects.push({ id, ownerId: id, name: id, dealId: '', due: '', description: '' })
      w.deals.push({
        id,
        ownerId: id,
        contactId: '',
        stageId: 'new',
        title: id,
        notes: 'hidden',
        updatedAt: new Date().toISOString(),
        value: 50,
      })
    }
  })
  await allow('Mira', [
    'list_pipeline',
    'list_deals',
    'move_deal',
    'list_tasks',
    'create_task',
    'set_task_done',
    'list_events',
    'create_event',
    'list_projects',
    'draft_social_post',
    'list_social_posts',
  ])
  const key = await issue(user)
  const ownerId = (await get()).workspace.members[0].id
  expect(await run(key, 'list_projects')).toEqual([{ id: 'Mira', name: 'Mira' }])
  expect(await run(key, 'list_deals')).toEqual([{ id: 'Mira', title: 'Mira', stageId: 'new', value: 50 }])
  await expect(run(key, 'move_deal', { id: ownerId, stageId: 'closed' })).rejects.toThrow()
  await run(key, 'move_deal', { id: 'Mira', stageId: 'closed' })
  expect((await run(key, 'list_deals'))[0].stageId).toBe('closed')
  await expect(run(key, 'create_task', { projectId: ownerId, title: 'hidden' })).rejects.toThrow()
  await expect(
    run(key, 'create_task', { projectId: 'Mira', assigneeId: ownerId, title: 'assign' }),
  ).rejects.toThrow()
  const task = await run(key, 'create_task', { projectId: 'Mira', title: 'write' })
  await edit((w) => {
    w.tasks.push({ ...w.tasks[0], id: 'private-step', title: 'Internal review', assigneeId: ownerId })
    w.tasks[0].dependsOn = ['private-step']
  })
  const visibleTasks = await run(key, 'list_tasks')
  const health = await run(key, 'list_projects', { asOf: '2027-01-01' })
  expect(health[0]).toMatchObject({ scope: 'assigned work', waiting: 1, percent: 0 })
  expect(JSON.stringify(health)).not.toMatch(/private-step|Internal review/)
  await expect(run(key, 'list_projects', { asOf: '2027-02-30' })).rejects.toThrow()
  expect(visibleTasks[0].waitingOnTeam).toBe(true)
  expect(JSON.stringify(visibleTasks)).not.toMatch(/private-step|Internal review/)
  await expect(run(key, 'set_task_done', { id: task.id, done: true })).rejects.toThrow()
  await edit((w) => {
    w.tasks.find((t) => t.id === 'private-step').done = true
  })
  await run(key, 'set_task_done', { id: task.id, done: true })
  expect((await run(key, 'list_tasks'))[0].done).toBe(true)
  await run(key, 'create_event', {
    title: 'personal',
    start: '2027-01-02T09:00:00Z',
    end: '2027-01-02T10:00:00Z',
  })
  expect((await run(key, 'list_events'))[0].shared).toBe(false)
  await expect(
    run(key, 'draft_social_post', { platform: 'TikTok', provider: 'adaptlypost', text: 'Hello' }),
  ).rejects.toThrow()
  await run(key, 'draft_social_post', { platform: 'LinkedIn', text: 'hello' })
  expect((await run(key, 'list_social_posts'))[0].status).toBe('draft')
})

it('checks the granting key again at the write, after a request has started', async () => {
  await allow('', ['create_contact', 'draft_landing_page', 'request_onboarding'])
  const key = await issue(owner)
  const grant = await identifyMember(env, key)
  await allow('', ['list_team'])
  await expect(runPersonalTool(env, grant, 'create_contact', { name: 'Stale' })).rejects.toThrow()
  await expect(
    runPersonalTool(env, grant, 'draft_landing_page', {
      slug: 'stale',
      copy: { headline: 'Hi', introduction: 'Hello', action: 'Call' },
    }),
  ).rejects.toThrow()
  await expect(
    runPersonalTool(env, grant, 'request_onboarding', { name: 'Stale', email: 'stale@example.org' }),
  ).rejects.toThrow()
  expect((await access(owner)).pending).toBeUndefined()
  expect((await get()).workspace.contacts).toEqual([])
  expect(await env.DB.prepare("SELECT id FROM website_landing_pages WHERE id='stale'").first()).toBeNull()
})
it('gates Finance across sessions, roles and personal AI, clears access but retains books on disable', async () => {
  const staff = await create('Pat')
  const settings = (body, cookie = owner) => api(cookie, 'finance/status', body)
  const grant = (role, version) => settings({ action: 'grant', version, memberId: 'Pat', role })
  const view = async (cookie) => await api(cookie, 'finance/summary')
  expect((await view(owner)).status).toBe(403)
  expect((await settings({ action: 'enable', version: 0 }, staff)).status).toBe(403)
  expect((await settings({ action: 'enable', version: 0 })).status).toBe(200)
  expect((await grant('books', 0)).status).toBe(409)
  expect((await grant('read', 1)).status).toBe(400)
  await edit((w) => w.members.find((m) => m.id === 'Pat').access.push('Contacts', 'Payments'))
  expect((await view(staff)).status).toBe(403)
  await allow('Pat', ['finance_summary'])
  const key = await issue(staff)
  const tools = async () => (await (await rpc(key)).json()).result.tools.map((t) => t.name)
  expect(await tools()).toEqual([])
  await expect(run(key, 'finance_summary')).rejects.toThrow()
  expect((await grant('read', 1)).status).toBe(200)
  expect(await tools()).toEqual(['finance_summary'])
  expect(await (await settings(undefined, staff)).json()).toEqual({ role: 'read' })
  expect((await view(staff)).status).toBe(200)
  const expense = {
    id: crypto.randomUUID(),
    date: new Date().toISOString().slice(0, 10),
    category: '5100',
    vendor: 'Confidential printing company',
    cents: 2705,
  }
  const post = () => api(staff, 'finance/spending/expenses', expense)
  expect((await post()).status).toBe(403)
  expect((await grant('billing', 2)).status).toBe(200)
  expect((await post()).status).toBe(403)
  expect((await grant('spend', 3)).status).toBe(200)
  expect((await api(staff, 'finance/invoices', {})).status).toBe(403)
  expect((await api(staff, 'finance/ledger/accounts', {})).status).toBe(403)
  expect((await post()).ok).toBe(true)
  const summary = await run(key, 'finance_summary')
  expect(summary.books).toMatchObject({ cash: -2705, profit: -2705, expenses: 2705 })
  expect(summary.books.accounts).toBeUndefined()
  expect(JSON.stringify(summary)).not.toContain(expense.vendor)
  await expect(run(key, 'finance_summary', { from: '2026-06-31' })).rejects.toThrow()
  expect((await grant('books', 4)).status).toBe(200)
  expect(
    (await api(staff, 'finance/ledger/accounts', { code: '5220', name: 'Services', type: 'expense' })).status,
  ).toBe(201)
  expect((await settings({ action: 'disable', version: 5 })).status).toBe(200)
  expect((await view(owner)).status).toBe(403)
  expect(await tools()).toEqual([])
  await expect(run(key, 'finance_summary')).rejects.toThrow()
  expect((await settings({ action: 'enable', version: 6 })).status).toBe(200)
  expect((await view(staff)).status).toBe(403)
  expect((await (await view(owner)).json()).books.expenses).toBe(2705)
  expect((await (await settings()).json()).history).toHaveLength(7)
})
it('binds record approvals to the exact session, revision and reviewed content', async () => {
  const user = await create('Mira', ['api', 'readCalendar', 'writeCalendar'])
  await edit((w) => w.members[1].access.push('Calendar'))
  const request = {
    ...ask,
    provider: 'refuseless',
    message: 'Create a private review event',
    useRecords: true,
  }
  const input = {
    reply: 'Review',
    record: {
      type: 'createEvent',
      title: 'Meet',
      start: '2032-04-01T09:00:00-07:00',
      end: '2032-04-01T09:30:00-07:00',
    },
  }
  expect(
    (await api(owner, 'assistant/connection', { provider: 'refuseless', key: 'fixture-key', model: 'fixture' }))
      .status,
  ).toBe(200)
  respond(input)
  const result = await api(user, 'assistant', request)
  expect(result.status).toBe(200)
  const proposal = await result.json()
  expect(proposal.recordReview.title).toBeTruthy()
  expect((await apply(owner, proposal)).status).toBe(409)
  expect(
    (await apply(user, { ...proposal, record: { ...proposal.record, title: 'Substituted' } })).status,
  ).toBe(409)
  expect((await apply(user, proposal, { confirm: false })).status).toBe(400)
  respond({ reply: 'Discarded' })
  await api(user, 'assistant', { ...request, message: 'Forget it' })
  expect((await apply(user, proposal)).status).toBe(409)
  respond(input)
  const fresh = await (await api(user, 'assistant', request)).json()
  expect((await apply(user, fresh)).status).toBe(200)
  expect((await apply(user, fresh)).status).toBe(409)
  expect((await get()).workspace.events).toEqual([])
  expect((await get(user)).workspace.events.map((t) => t.title)).toEqual(['Meet'])
  await edit((w) => (w.members[1].agentAccess = ['api', 'readCalendar']))
  expect((await apply(user, fresh)).status).toBe(403)
})

it('persists Studio grants on a custom role, applies corrections and honors removal', async () => {
  const user = await create('Nia')
  const role = {
    id: 'planner',
    name: 'Planner',
    base: 'member',
    access: ['Overview', 'Projects', 'Files'],
    agentAccess: ['api', 'readProjects', 'writeTasks', 'readFiles'],
    tools: [],
  }
  await edit((w) => {
    w.customRoles = [role]
    w.members[1].customRoleId = role.id
    w.projects.push({ id: 'p', name: 'Launch', ownerId: 'Nia', dealId: '', due: '', description: '' })
  })
  const member = async () => (await get(user)).workspace.members.find((m) => m.id === 'Nia')
  expect((await member()).agentAccess).toEqual(role.agentAccess)
  expect(
    (await api(owner, 'assistant/connection', { provider: 'refuseless', key: 'fixture-key', model: 'fixture' }))
      .status,
  ).toBe(200)
  const request = {
    provider: 'refuseless',
    message: 'Make a task to check signs for Launch',
    useRecords: true,
  }
  const original = { reply: 'review', record: { type: 'createTask', projectId: 'p', title: 'Check signs' } }
  respond(original)
  const pending = await (await api(user, 'assistant', request)).json()
  expect(pending.recordReview).toBeTruthy()
  const corrected = { ...original, record: { ...original.record, due: '2032-04-09' } }
  respond(corrected)
  const followup = {
    ...request,
    message: 'Actually make that due April 9 2032',
    previous: pending,
    history: [
      { role: 'user', content: request.message },
      { role: 'assistant', content: pending.reply },
    ],
  }
  const fresh = await (await api(user, 'assistant', followup)).json()
  const last = JSON.parse(fetch.mock.calls.at(-1)[1].body).messages.at(-2)
  expect(JSON.parse(last.content).record).toEqual(original.record)
  expect((await apply(user, pending)).status).toBe(409)
  expect((await apply(user, fresh)).status).toBe(200)
  expect((await get(user)).workspace.tasks).toMatchObject([
    { title: 'Check signs', due: '2032-04-09', assigneeId: 'Nia' },
  ])
  await edit((w) => {
    w.customRoles[0].agentAccess = ['api', 'readProjects']
  })
  expect((await member()).agentAccess).toEqual(['api', 'readProjects'])
  respond(original)
  expect((await api(user, 'assistant', request)).status).toBe(403)
  expect(JSON.parse(fetch.mock.calls.at(-1)[1].body).tools.map((t) => t.function.name)).not.toContain(
    'list_files',
  )
  expect((await apply(user, fresh)).status).toBe(403)
})

it('rejects a late provider response, fails closed on errors and cannot replay previous actions', async () => {
  const user = await create('Taylor', ['api', 'mailDraft'])
  await edit((w) => w.members[1].access.push('Inbox'))
  const draft = { reply: 'Review', crmAction: { type: 'mailDraft', subject: 'A note', body: 'A draft' } }
  const request = { ...ask, message: 'Draft a message to myself' }
  const started = Promise.withResolvers(),
    delayed = Promise.withResolvers()
  fetch.mockImplementationOnce(() => {
    started.resolve()
    return delayed.promise
  })
  const slow = api(user, 'assistant', request)
  await started.promise
  respond(draft)
  const newest = await (await api(user, 'assistant', request)).json()
  delayed.resolve(Response.json({ choices: [{ message: { content: JSON.stringify(draft) } }] }))
  expect((await slow).status).toBe(409)
  fetch.mockResolvedValueOnce(new Response('sensitive provider details', { status: 503 }))
  const failure = await api(user, 'assistant', request)
  expect(failure.status).toBe(502)
  expect(await failure.text()).not.toContain('sensitive provider details')
  expect((await apply(user, newest, { confirmationId: crypto.randomUUID() })).status).toBe(409)
  expect((await (await api(user, 'mail/drafts')).json()).drafts).toEqual([])
})

it('does not reuse the previous audience on an explicit campaign list correction', async () => {
  const manager = await create('Nia', ['api', 'campaign'], 'manager')
  await edit((w) => w.members[1].access.push('Contacts', 'Workflows'))
  const request = { ...ask, message: 'Schedule a campaign for the Newsletter list' }
  const draft = {
    reply: 'Review',
    crmAction: {
      type: 'campaign',
      name: 'Summer news',
      listName: 'Newsletter',
      provider: 'cloudflare',
      start: '2032-04-09T09:00:00Z',
      steps: [{ subject: 'News', body: 'Hello', wait: 0 }],
    },
  }
  respond(draft)
  const previous = await (await api(manager, 'assistant', request)).json()
  expect(previous.crmAction.listName).toBe('Newsletter')
  const fix = {
    ...request,
    previous,
    message: 'Use the Partners list instead',
    history: [
      { role: 'user', content: request.message },
      { role: 'assistant', content: previous.reply },
    ],
  }
  respond(draft)
  expect(await (await api(manager, 'assistant', fix)).json()).not.toHaveProperty('crmAction')
  expect(JSON.parse(JSON.parse(fetch.mock.calls.at(-1)[1].body).messages.at(-2).content).crmAction).toEqual(
    draft.crmAction,
  )
  expect((await apply(manager, previous, { confirmationId: crypto.randomUUID() })).status).toBe(409)
  respond({ ...draft, crmAction: { ...draft.crmAction, listName: 'Partners' } })
  expect((await (await api(manager, 'assistant', fix)).json()).crmAction.listName).toBe('Partners')
  expect((await (await api(manager, 'campaigns')).json()).rows).toEqual([])
})
