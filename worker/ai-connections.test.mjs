import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { openDatabase } from '../vm/storage.mjs'
import { withCredentials } from './credentials'
import worker from './runtime'

const origin = 'https://crm.example.org'
const provider = 'cheaperinference'
const connection = 'assistant/connection'
const catalog = connection + '/models'
const teamKey = 'fixture-team-key-1234'
const personalKey = 'fixture-personal-key-5678'
let directory, env, admin

const api = (path, body, cookie = admin) =>
  worker.fetch(
    new Request(origin + '/api/' + path, {
      method: !body ? 'GET' : path === 'workspace' ? 'PUT' : 'POST',
      headers: { Origin: origin, Cookie: cookie || '', 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    }),
    env,
    {},
  )

const ok = async (response) => {
  expect(response.ok, `HTTP ${response.status}`).toBe(true)
  return response.json()
}
const readCookie = (response) => response.headers.get('Set-Cookie').split(';')[0]

async function editMembers(change) {
  const data = await ok(await api('workspace'))
  change(data.workspace.members)
  await ok(await api('workspace', data))
}

async function member(id, agentAccess = ['api']) {
  await editMembers((members) =>
    members.push({
      id,
      name: id,
      email: id + '@example.org',
      agentAccess,
      role: 'member',
      access: ['Overview'],
      active: true,
      quotaGB: 1,
    }),
  )
  const { token } = await ok(await api('invites', { memberId: id }))
  return readCookie(await api('login', { token, passphrase: crypto.randomUUID() }, ''))
}

const chat = async (cookie, key, model) => {
  fetch.mockResolvedValueOnce(
    Response.json({
      choices: [{ message: { content: JSON.stringify({ reply: 'Sample reply' }) } }],
    }),
  )
  const response = await ok(await api('assistant', { provider, message: 'Test question' }, cookie))
  expect(response.reply).toBe('Sample reply')
  const [url, request] = fetch.mock.lastCall
  expect(url).toBe('https://api.cheaperinference.com/v1/chat/completions')
  expect(request.headers.Authorization).toBe('Bearer ' + key)
  expect(JSON.parse(request.body).model).toBe(model)
  expect(request.body).not.toContain(key)
}

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'em-ai-connections-'))
  env = {
    DB: openDatabase(directory),
    ADMIN_TOKEN: crypto.randomUUID(),
    CREDENTIALS_KEY: crypto.randomUUID(),
  }
  admin = readCookie(await api('login', { token: env.ADMIN_TOKEN }, ''))
  vi.stubGlobal('fetch', vi.fn())
})

afterEach(() => {
  vi.unstubAllGlobals()
  env.DB.close()
  rmSync(directory, { recursive: true, force: true })
})

it('loads chat models with a previously saved team key and switches models without rewriting the key', async () => {
  const old = { provider, key: teamKey, model: 'example/old' }
  await ok(await api(connection, old))
  const previousKey = await env.DB.prepare(
    "SELECT * FROM provider_credentials WHERE name='CHEAPERINFERENCE_API_KEY'",
  ).first()
  fetch.mockResolvedValueOnce(
    Response.json({
      data: [
        { id: 'example/vision', name: 'Example Vision', type: 'text', endpoint: '/v1/chat/completions' },
        { id: 'example/vision', name: 'Duplicate' },
        { id: 'example/image', type: 'image', endpoint: '/v1/images/generations' },
        { id: 'example/responses', type: 'text', endpoint: '/v1/responses' },
        { id: 'unusable model' },
        { id: old.key },
        { id: 'example/other', name: old.key },
      ],
    }),
  )
  const response = await api(catalog, { provider, scope: 'team' })
  expect(response.headers.get('Cache-Control')).toBe('no-store')
  expect(await ok(response)).toEqual({
    models: [
      { id: 'example/vision', name: 'Example Vision' },
      { id: 'example/other', name: 'example/other' },
    ],
  })
  const [url, request] = fetch.mock.lastCall
  expect(url).toBe('https://api.cheaperinference.com/v1/models?type=text')
  expect(request.headers.Authorization).toBe('Bearer ' + old.key)
  expect(request.redirect).toBe('manual')
  await ok(await api(connection, { provider, scope: 'team', model: 'example/vision' }))
  expect(
    await env.DB.prepare("SELECT * FROM provider_credentials WHERE name='CHEAPERINFERENCE_API_KEY'").first(),
  ).toEqual(previousKey)
  expect((await ok(await api('assistant'))).scopes[provider]).toEqual({
    active: 'team',
    personal: null,
    team: { hasKey: true, model: 'example/vision', saved: true },
  })
  await chat(admin, old.key, 'example/vision')
})

it.each([
  ['openrouter', 'https://openrouter.ai/api/v1/models/user'],
  ['refuseless', 'https://api.refuseless.com/v1/models'],
])('uses %s’s fixed, authenticated catalog endpoint to preview a new key', async (gateway, url) => {
  fetch.mockResolvedValueOnce(
    Response.json({
      data: [{ id: 'example/chat', endpoints: ['/api/v1/chat/completions'], pricing: { private: 'omit' } }],
    }),
  )
  expect(await ok(await api(catalog, { provider: gateway, key: personalKey, scope: 'personal' }))).toEqual({
    models: [{ id: 'example/chat', name: 'example/chat' }],
  })
  expect(fetch.mock.lastCall[0]).toBe(url)
  expect(fetch.mock.lastCall[1].headers.Authorization).toBe('Bearer ' + personalKey)
  expect(await env.DB.prepare('SELECT * FROM ai_personal_connections').first()).toBeNull()
})

it('isolates personal keys, reuses a personal key on model changes, and falls back after disconnect', async () => {
  const alice = await member('Alice')
  const bob = await member('Bob')
  await ok(await api(connection, { provider, key: teamKey, model: 'example/team', scope: 'team' }))
  await ok(
    await api(
      connection,
      {
        provider,
        key: personalKey,
        model: 'example/first',
        scope: 'personal',
        memberId: 'Bob',
      },
      alice,
    ),
  )
  const rows = (await env.DB.prepare('SELECT * FROM ai_personal_connections').all()).results
  expect(rows).toHaveLength(1)
  expect(rows[0].member_id).toBe('Alice')
  expect(JSON.stringify(rows)).not.toContain(personalKey)
  expect(JSON.stringify(rows)).not.toContain('example/first')
  const aliceStatus = await ok(await api('assistant', undefined, alice))
  expect(aliceStatus.scopes[provider]).toEqual({
    active: 'personal',
    personal: { hasKey: true, model: 'example/first', saved: true },
  })
  for (const person of [bob, admin]) {
    const status = await ok(await api('assistant', undefined, person))
    expect(status.scopes[provider].active).toBe('team')
    expect(status.scopes[provider].personal).toBeNull()
    expect(JSON.stringify(status)).not.toContain(personalKey)
  }
  expect((await api('providers/configure', { provider, key: 'ignored' })).status).toBe(400)
  expect(await (await api('providers/status')).text()).not.toContain('Alice')
  expect((await withCredentials(env)).CHEAPERINFERENCE_API_KEY).toBe(teamKey)
  expect((await api(catalog, { provider, scope: 'team' }, alice)).status).toBe(403)
  expect((await api(connection, { provider, scope: 'team', remove: true }, alice)).status).toBe(403)
  expect((await api(connection, { provider, scope: 'personal', model: 'missing' }, bob)).status).toBe(400)
  expect(fetch).not.toHaveBeenCalled()
  fetch.mockResolvedValueOnce(Response.json({ data: [{ id: 'example/second' }] }))
  expect((await ok(await api(catalog, { provider, scope: 'personal' }, alice))).models).toHaveLength(1)
  expect(fetch.mock.lastCall[1].headers.Authorization).toBe('Bearer ' + personalKey)
  await ok(await api(connection, { provider, scope: 'personal', model: 'example/second' }, alice))
  await chat(alice, personalKey, 'example/second')
  await chat(bob, teamKey, 'example/team')
  await ok(await api(connection, { provider, scope: 'personal', remove: true }, alice))
  await chat(alice, teamKey, 'example/team')
  expect(await env.DB.prepare('SELECT * FROM ai_personal_connections').first()).toBeNull()
})

it('honors permission withdrawal and removes old keys when a member’s email is reassigned', async () => {
  const alice = await member('Alice')
  await ok(
    await api(connection, { provider, key: personalKey, model: 'example/first', scope: 'personal' }, alice),
  )
  await editMembers((members) => {
    members.find((m) => m.id === 'Alice').agentAccess = ['cli']
  })
  expect((await api(catalog, { provider, key: personalKey, scope: 'personal' }, alice)).status).toBe(403)
  expect(
    (await api(connection, { provider, scope: 'personal', model: 'example/second' }, alice)).status,
  ).toBe(403)
  expect((await api('assistant', { provider, message: 'Hello' }, alice)).status).toBe(403)
  expect((await ok(await api('assistant', undefined, alice))).scopes[provider].personal).toBeNull()
  expect(fetch).not.toHaveBeenCalled()
  await editMembers((members) => {
    members.find((m) => m.id === 'Alice').email = 'new@example.org'
  })
  expect(await env.DB.prepare('SELECT * FROM ai_personal_connections').first()).toBeNull()
})

it('lets an administrator switch a host-backed model and disconnect back to host defaults', async () => {
  env.CHEAPERINFERENCE_API_KEY = teamKey
  env.CHEAPERINFERENCE_MODEL = 'example/host'
  await ok(await api(connection, { provider, scope: 'team', model: 'example/override' }))
  await chat(admin, teamKey, 'example/override')
  expect(
    await env.DB.prepare("SELECT * FROM provider_credentials WHERE name='CHEAPERINFERENCE_API_KEY'").first(),
  ).toBeNull()
  await ok(await api(connection, { provider, scope: 'team', remove: true }))
  await chat(admin, teamKey, 'example/host')
})

it('keeps a manual model fallback after a catalog failure and does not expose provider errors', async () => {
  fetch.mockResolvedValueOnce(
    new Response(personalKey, {
      status: 302,
      headers: { Location: 'https://elsewhere.example.org/' },
    }),
  )
  const response = await api(catalog, { provider, key: personalKey, scope: 'personal' })
  expect(response.status).toBe(502)
  expect(await response.text()).not.toContain(personalKey)
  expect(fetch).toHaveBeenCalledTimes(1)
  await ok(await api(connection, { provider, key: personalKey, model: 'example/custom', scope: 'personal' }))
  await chat(admin, personalKey, 'example/custom')
})
