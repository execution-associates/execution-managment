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
it('permits questions but no model actions, pairing, connection changes or other privileged prompts', async () => {
  const user = await create('Jordan', ['api'])
  const status = await (await api(user, 'assistant')).json()
  expect(status.connections.openrouter).toEqual({ configured: true, model: '', saved: false })
  expect(status.editable || status.pair).toBe(false)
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
it('separates onboarding from suspension, protects privileged accounts and revokes sessions and invites', async () => {
  const recruiter = await create('Jordan', ['api', 'onboard'])
  const operator = await create('Rae', ['api', 'offboard'])
  const lead = await create('Sam', [], 'manager')
  expect((await apply(operator, hire)).status).toBe(403)
  expect((await apply(recruiter, { ...hire, team: { ...hire.team, role: 'admin' } })).status).toBe(400)
  expect((await api(recruiter, 'invites', { memberId: 'Sam' })).status).toBe(403)
  const result = await (await apply(recruiter, hire)).json()
  const target = (await get()).workspace.members.find((m) => m.name === 'Terry')
  expect(target).toMatchObject({ active: true, role: 'member', access: ['Overview', 'Calendar'] })
  expect(target.agentAccess).toBeUndefined()
  expect((await apply(recruiter, hire)).status).toBe(400)
  const invited = session(
    await api('', 'login', { token: result.invitation.token, passphrase: crypto.randomUUID() }),
  )
  const pending = await (await api(owner, 'invites', { memberId: target.id })).json()
  for (const memberId of ['Sam', 'Jordan', 'Rae', 'administrator']) {
    expect(
      (
        await apply(operator, suspend(memberId === 'administrator' ? 'Administrator' : memberId), {
          memberId,
        })
      ).status,
    ).toBe(403)
  }
  expect((await api(lead, 'workspace')).status).toBe(200)
  expect((await apply(recruiter, suspend('Terry'), { memberId: target.id })).status).toBe(403)
  expect((await apply(operator, suspend('Terry'), { memberId: 'Jordan' })).status).toBe(409)
  expect((await apply(operator, suspend('Terry'), { memberId: target.id })).status).toBe(200)
  expect((await api(invited, 'workspace')).status).toBe(401)
  expect((await api('', 'login', { token: pending.token, passphrase: crypto.randomUUID() })).status).toBe(401)
  expect((await get()).workspace.members.find((m) => m.id === target.id).active).toBe(false)
  expect(fetch).not.toHaveBeenCalled()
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
  expect((await apply(author, email)).status).toBe(200)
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
  expect(fetch).not.toHaveBeenCalled()
})
