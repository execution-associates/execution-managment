import * as Fx from './effects'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../vm/storage.mjs'
import worker from './runtime'
import { requireWorkspace } from './platform'
import { pruneStudio } from './paired'
import { clientArgs, inspectChange } from '../scripts/customize.mjs'
import { localAppearance, parseSuggestion } from '../src/assistant'
import { verifyDomains } from '../scripts/verify-domains.mjs'

it('checks the actual CRM asset path on the public host and rejects leaked assets', async () => {
  const crm = 'https://crm.example.org',
    site = 'https://example.org'
  const mock = async (url) =>
    new Response('<script src="/assets/app123.js"></script>', {
      status: url.startsWith(crm) || url === site + '/' ? 200 : 404,
    })
  await verifyDomains(crm, site, mock)
  await expect(
    verifyDomains(crm, site, async (url) =>
      url === site + '/assets/app123.js' ? new Response('asset') : mock(url),
    ),
  ).rejects.toThrow(/app123/)
})
let directory, env, session
const origin = 'https://crm.example.org'
const api = (path, body, extra = {}) =>
  worker.fetch(
    new Request(origin + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Cookie: session || '', ...extra },
      body: body ? JSON.stringify(body) : undefined,
    }),
    env,
    {},
  )
const pair = (body) => api('assistant/pair', body)
async function rpc(name, args = {}) {
  const res = await worker.fetch(
    new Request(origin + '/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.MCP_TOKEN },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    }),
    env,
    {},
  )
  const payload = await res.json()
  return payload.error || JSON.parse(payload.result.content[0].text)
}
const rule = {
  name: 'New deal',
  trigger: 'deal.created',
  channel: 'chat',
  provider: 'slack',
  body: 'New deal {{deal.value}}',
  delayMinutes: 0,
}
beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'em-studio-'))
  env = {
    DB: openDatabase(directory),
    ADMIN_TOKEN: crypto.randomUUID(),
    CREDENTIALS_KEY: crypto.randomUUID(),
    MCP_TOKEN: crypto.randomUUID(),
  }
  session = (await api('login', { token: env.ADMIN_TOKEN })).headers.get('Set-Cookie').split(';')[0]
  vi.stubGlobal('fetch', vi.fn())
})
afterEach(() => {
  vi.unstubAllGlobals()
  env.DB.close()
  rmSync(directory, { recursive: true, force: true })
})
it('protects provider credentials, sends only approved context and leaves proposals unapplied', async () => {
  const provider = 'openrouter',
    key = crypto.randomUUID(),
    connection = { provider, key, model: 'vision/test' }
  expect((await api('assistant', undefined, { Cookie: '' })).status).toBe(401)
  expect(
    (await api('assistant/connection', connection, { Origin: 'https://elsewhere.example.org' })).status,
  ).toBe(403)
  expect((await api('assistant/connection', connection)).status).toBe(200)
  expect(JSON.stringify(await env.DB.prepare('SELECT * FROM provider_credentials').all())).not.toContain(key)
  expect(await (await api('assistant')).text()).not.toContain(key)
  const request = {
    provider,
    message: 'Draft a notification',
    history: [],
    contacts: ['private'],
    image: 'https://example.org/test.png',
  }
  expect((await api('assistant', request)).status).toBe(400)
  expect((await api('assistant', { ...request, provider: 'constructor' })).status).toBe(400)
  expect(fetch).not.toHaveBeenCalled()
  request.image = 'data:image/png;base64,iVBORw0KGgoAAA=='
  fetch.mockResolvedValueOnce(
    Response.json({
      choices: [
        { message: { content: JSON.stringify({ reply: 'Here', rules: [{ ...rule, enabled: true }] }) } },
      ],
    }),
  )
  const answer = await (await api('assistant', request)).json()
  expect(answer.rules[0].enabled).toBe(false)
  expect((await requireWorkspace(env)).workspace.rules).toHaveLength(0)
  const [url, init] = fetch.mock.calls[0]
  expect(url).toBe('https://openrouter.ai/api/v1/chat/completions')
  expect(init.headers.Authorization).toBe('Bearer ' + key)
  expect(init.body).not.toContain('private')
  expect(init.body).toContain(request.image)
  fetch.mockResolvedValueOnce(new Response(key, { status: 403 }))
  const failure = await api('assistant', request)
  expect(failure.status).toBe(502)
  expect(await failure.text()).not.toContain(key)
  await api('assistant/connection', { provider, remove: true })
  expect((await api('assistant', request)).status).toBe(400)
})
it('keeps operations questions separate from chat context and rejects model actions', async () => {
  const provider = 'openrouter'
  const key = crypto.randomUUID()
  await api('assistant/connection', { provider, key, model: 'vision/test' })
  const request = {
    provider,
    message: 'Which deals are stuck for 14 days?',
    operations: true,
    image: 'data:image/png;base64,iVBORw0KGgoAAA==',
    history: [{ role: 'user', content: 'Confidential history' }],
    contacts: ['Confidential contact'],
  }
  const reply = (value) =>
    fetch.mockResolvedValueOnce(Response.json({ choices: [{ message: { content: JSON.stringify(value) } }] }))
  const query = { topic: 'pipeline', rank: 'value', quiet: 14, days: 30 }
  reply({ ...query, action: 'start', rules: [rule] })
  expect(await (await api('assistant', request)).json()).toEqual({ query })
  const { body } = fetch.mock.calls[0][1]
  const { messages } = JSON.parse(body)
  expect(messages).toHaveLength(2)
  expect(messages[0].content).toMatch(/one JSON query/)
  expect(messages[1].content).toBe(request.message)
  for (const secret of [key, request.image, 'Confidential']) expect(body).not.toContain(secret)
  reply({ action: 'erase', confirm: true })
  expect((await api('assistant', request)).status).toBe(422)
  expect(await env.DB.prepare('SELECT * FROM crm_timing_settings').first()).toBeNull()
  expect((await requireWorkspace(env)).workspace.rules).toHaveLength(0)
})
it('requires opt-in scopes and a live request, accepts only one reply and enforces session revocation', async () => {
  const code = crypto.randomUUID()
  const ask = { action: 'ask', code, message: 'Can you draft a site?' }
  expect((await pair(ask)).status).toBe(403)
  expect((await rpc('studio_read', { code })).code).toBe(-32602)
  env.MCP_SCOPES = 'studio:chat'
  const { id } = await (await pair(ask)).json()
  expect((await rpc('studio_read', { code: crypto.randomUUID() })).status).toBe('no_pending_request')
  expect((await rpc('studio_read', { code })).question).toBe(ask.message)
  const answer = JSON.stringify({ reply: 'What do you offer?' })
  expect((await rpc('studio_reply', { code, turnId: 'stale', answer })).error).toBeTruthy()
  expect((await rpc('studio_reply', { code, turnId: id, answer: 'oops' })).error).toBeTruthy()
  expect((await rpc('studio_reply', { code, turnId: id, answer })).status).toBe('submitted_for_review')
  expect((await rpc('studio_reply', { code, turnId: id, answer })).status).toBe('no_pending_request')
  expect((await (await pair({ action: 'poll', code, id })).json()).answer).toEqual(JSON.parse(answer))
  await pair(ask)
  await api('logout', {})
  expect((await rpc('studio_read', { code })).status).toBe('no_pending_request')
  await env.DB.prepare('UPDATE studio_turns SET expires_at=0').run()
  await Fx.run(pruneStudio(env))
  expect(await env.DB.prepare('SELECT * FROM studio_turns').first()).toBeNull()
})
it('blocks a demoted admin from prompting or continuing a paired conversation', async () => {
  env.MCP_SCOPES = 'studio:chat'
  const code = crypto.randomUUID()
  await pair({ code, action: 'ask', message: 'Review my pipeline' })
  const { workspace } = await requireWorkspace(env)
  workspace.members[0].role = 'member'
  await env.DB.prepare('UPDATE workspace_state SET document=?').bind(JSON.stringify(workspace)).run()
  expect((await rpc('studio_read', { code })).status).toBe('no_pending_request')
  expect((await api('assistant')).status).toBe(403)
})
it('validates draft tools and prevents auto-enablement, scheduling and unintended chat fields', async () => {
  expect((await rpc('workflow_schema')).code).toBe(-32602)
  env.MCP_SCOPES = 'workflows:draft,social:draft'
  for (const change of [
    { stageId: 'invalid' },
    { webhook: 'https://example.org' },
    { delayMinutes: -5 },
    { body: '{{contact.email}}' },
  ]) {
    expect((await rpc('draft_workflows', { rules: [{ ...rule, ...change }] })).error).toBeTruthy()
  }
  expect((await rpc('draft_workflows', { rules: [{ ...rule, enabled: true }] })).status).toBe('paused')
  expect((await rpc('draft_social_post', { platform: 'TikTok', text: 'Hello' })).error).toBeTruthy()
  expect((await rpc('draft_social_post', { platform: 'Instagram', text: 'Hello' })).status).toBe('draft')
  const { workspace } = await requireWorkspace(env)
  expect(workspace.rules).toHaveLength(1)
  expect(workspace.rules[0].enabled).toBe(false)
  expect(workspace.posts[0].status).toBe('draft')
  expect(fetch).not.toHaveBeenCalled()
})
it('limits Slack access to an operator-selected channel and strips metadata', async () => {
  Object.assign(env, {
    MCP_SCOPES: 'slack:read',
    COMPOSIO_API_KEY: 'test',
    COMPOSIO_SLACK_CONNECTED_ACCOUNT_ID: 'account',
    COMPOSIO_SLACK_CHANNEL_ID: 'C1234567',
    COMPOSIO_SLACK_TOOL_VERSION: 'test',
  })
  expect((await rpc('read_slack_channel', { channel: 'another' })).code).toBe(-32602)
  fetch.mockResolvedValueOnce(
    Response.json({
      successful: true,
      data: { response_dict: { ok: true, messages: [{ text: 'untrusted', ts: '1', user: 'hidden' }] } },
    }),
  )
  expect((await rpc('read_slack_channel')).messages).toEqual([{ text: 'untrusted', ts: '1' }])
  expect(JSON.parse(fetch.mock.calls[0][1].body).arguments.channel).toBe('C1234567')
})
it('validates local changes and keeps CLI arguments independent of the brief', () => {
  expect(localAppearance('Make the buttons blue').appearance).toEqual({ accent: 'blue' })
  expect(localAppearance('turn this black').appearance).toEqual({ accent: 'black' })
  expect(() => parseSuggestion('{"reply":"yes","appearance":{"html":"css"}}', {})).toThrow()
  const message = 'test " && echo hello'
  expect(inspectChange({ section: 'Pipeline', message }).message).toBe(message)
  expect(() => inspectChange({ section: 'Pipeline', message, image: 'file:///outside' })).toThrow()
  for (const client of ['codex', 'claude'])
    expect(clientArgs(client, 'file.json').join(' ')).not.toContain(message)
  expect(() => clientArgs('shell', 'file.json')).toThrow()
})

for (const client of ['codex', 'claude'])
  it('pairs an isolated ' + client + ' runner once, answers follow-ups and revokes it', async () => {
    delete env.MCP_TOKEN
    const { key } = await (await api('assistant/client', { action: 'begin', client })).json()
    const runner = (token, action, data = {}) =>
      api('studio-runner', { action, client, ...data }, { Authorization: 'Bearer ' + token, Cookie: '' })
    expect((await runner(key, 'next')).status).toBe(401)
    const { grant } = await (await runner(key, 'connect')).json()
    expect(grant).toHaveLength(43)
    expect((await runner(key, 'connect')).status).toBe(401)
    expect((await runner(grant, 'connect')).status).toBe(401)
    expect((await api('workspace', undefined, { Cookie: '', Authorization: 'Bearer ' + grant })).status).toBe(
      401,
    )
    expect(await (await api('assistant/client')).json()).toEqual({ client, online: true })
    for (const q of ['Which features are available?', 'Can you change my theme?']) {
      const history = [{ role: 'user', content: 'Earlier request' }]
      const { id } = await (
        await api('assistant/live', { action: 'ask', client, message: q, history })
      ).json()
      const job = await (await runner(grant, 'next')).json()
      expect(job.question).toBe(q)
      expect(job.history).toEqual(history)
      expect(job.format).toContain('Settings')
      expect((await runner(grant, 'reply', { turnId: id, answer: 'invalid' })).status).toBe(400)
      expect(
        (
          await runner(grant, 'reply', {
            turnId: id,
            answer: JSON.stringify({ reply: 'Here you go', appearance: { theme: 'dark' } }),
          })
        ).status,
      ).toBe(200)
      expect(await (await runner(grant, 'next')).json()).toEqual({ status: 'no_pending_request' })
      const poll = await (await api('assistant/live', { action: 'poll', client, id })).json()
      expect(poll.answer.appearance.theme).toBe('dark')
    }
    if (client === 'codex') await api('assistant/client', { action: 'disconnect' })
    else await api('logout', {})
    expect((await runner(grant, 'next')).status).toBe(401)
  })
