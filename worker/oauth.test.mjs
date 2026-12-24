import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Miniflare } from 'miniflare'
import { localFiles, openDatabase } from '../vm/storage.mjs'
import { agentActions } from './agent-actions'
import { digest } from './http'
import { initializeWorkspace, mutateWorkspace } from './platform'
import runtime from './runtime'

const origin = 'https://crm.example.org'
const back = 'https://agent.example.test/callback'
const person = (id, role, access = []) => ({
  id,
  name: id[0].toUpperCase() + id.slice(1),
  email: id + '@example.org',
  role,
  quotaGB: 1,
  active: true,
  access: ['Overview', ...access],
})

describe.each(['VM SQLite', 'Cloudflare D1 and R2'])('Agents signed in through OAuth on %s', (adapter) => {
  let env, dir, mf, mail
  beforeAll(async () => {
    env = {
      PUBLIC_URL: origin,
      INBOX_SEND_DOMAIN: 'example.org',
      EMAIL_FROM: 'crm@example.org',
      CREDENTIALS_KEY: 'a'.repeat(64),
      EMAIL: {
        send: async (message) => {
          mail.push(message)
          return { messageId: crypto.randomUUID() }
        },
      },
    }
    if (adapter === 'VM SQLite') {
      dir = mkdtempSync(join(tmpdir(), 'crm-oauth-'))
      Object.assign(env, { DB: openDatabase(dir), FILES: localFiles(dir) })
    } else {
      mf = new Miniflare({
        enableDevRegistry: false,
        telemetry: { enabled: false },
        workers: [
          {
            config: {
              name: 'oauth-test',
              compatibilityDate: '2026-12-01',
              manifest: {
                mainModule: 'worker.js',
                modules: {
                  'worker.js': { type: 'esm', contents: 'export default {fetch(){return new Response()}}' },
                },
              },
              env: { DB: { type: 'd1', id: 'oauth-test' }, FILES: { type: 'r2', name: 'oauth-test' } },
            },
          },
        ],
      })
      Object.assign(env, { DB: await mf.getD1Database('DB'), FILES: await mf.getR2Bucket('FILES') })
      const statements = readdirSync('migrations')
        .filter((name) => name.endsWith('.sql'))
        .sort()
        .flatMap((name) => readFileSync('migrations/' + name, 'utf8').split(';'))
        .filter((sql) => sql.trim())
      await env.DB.batch(statements.map((sql) => env.DB.prepare(sql)))
    }
    await initializeWorkspace(env)
    await mutateWorkspace(env, (ws) => ({
      company: 'Harborlight Events Co.',
      setupComplete: true,
      members: [
        ...ws.members,
        person('robin', 'admin'),
        person('sam', 'member', ['Files', 'Projects', 'Contacts']),
        person('pat', 'member', ['Inbox']),
      ],
    }))
  }, 30_000)
  afterAll(async () => {
    await mf?.dispose()
    if (dir) {
      env.DB.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
  beforeEach(async () => {
    mail = []
    await env.DB.prepare('DELETE FROM login_attempts').run()
    for (const id of ['robin', 'sam', 'pat'])
      await env.DB.prepare(
        "INSERT OR REPLACE INTO member_sessions(token_hash,member_id,member_email,created_at,expires_at) VALUES(?,?,?,'2020-01-01T00:00:00.000Z','2099-01-01T00:00:00.000Z')",
      )
        .bind(await digest(cookie(id)), id, id + '@example.org')
        .run()
  })
  afterEach(() => vi.unstubAllGlobals())

  const cookie = (id) => (id + '-session-').padEnd(43, 'x')
  const fetchApp = (path, init = {}) => runtime.fetch(new Request(origin + path, init), env, {})
  const web = async (who, path, body, method) => {
    const response = await fetchApp('/api/' + path, {
      method: method ?? (body ? 'POST' : 'GET'),
      headers: { origin, 'content-type': 'application/json', cookie: 'execution_session=' + cookie(who) },
      body: body && JSON.stringify(body),
    })
    return { status: response.status, body: response.status === 204 ? null : await response.json() }
  }
  const register = async (extra = {}) => {
    const response = await fetchApp('/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'Test agent', redirect_uris: [back], ...extra }),
    })
    return { status: response.status, ...(await response.json()) }
  }
  const exchange = async (fields) => {
    const response = await fetchApp('/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
    })
    return { status: response.status, ...(await response.json()) }
  }
  async function begin(client, change = {}) {
    const verifier = randomBytes(32).toString('base64url')
    const request = {
      client_id: client,
      redirect_uri: back,
      response_type: 'code',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      resource: origin + '/mcp',
      state: 'state-1',
      ...change,
    }
    return { verifier, request }
  }
  async function connect(who) {
    const { client_id } = await register()
    const { verifier, request } = await begin(client_id)
    const { body } = await web(who, 'oauth/approve', { allow: true, request })
    const url = new URL(body.redirect)
    const code = { grant_type: 'authorization_code', client_id, redirect_uri: back, code_verifier: verifier }
    const tokens = await exchange({ ...code, code: url.searchParams.get('code') })
    return { client_id, url, code, ...tokens }
  }
  const rpc = (token, method, params) =>
    fetchApp('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
  const use = async (token, name, args = {}) => {
    const response = await rpc(token, 'tools/call', { name, arguments: args })
    const { result, error } = await response.json()
    if (!result) return { rpc: error, status: response.status }
    const [content] = result.content
    return content.type === 'resource'
      ? { ...content.resource, extra: result.content[1] && JSON.parse(result.content[1].text) }
      : JSON.parse(content.text)
  }
  const run = (token, action, rest = {}) => use(token, 'run_action', { action, ...rest })

  it('tells agents where to sign in and connects one with PKCE', async () => {
    const refused = await rpc(undefined, 'tools/list')
    expect(refused.status).toBe(401)
    const metadata = refused.headers.get('WWW-Authenticate').match(/resource_metadata="([^"]+)"/)[1]
    const resource = await (await fetchApp(new URL(metadata).pathname)).json()
    expect(resource).toMatchObject({ resource: origin + '/mcp', authorization_servers: [origin] })
    const server = await (await fetchApp('/.well-known/oauth-authorization-server')).json()
    expect(server).toMatchObject({ issuer: origin, code_challenge_methods_supported: ['S256'] })

    const { client_id } = await register()
    const { request } = await begin(client_id)
    const query = 'oauth/request?' + new URLSearchParams(request)
    expect((await fetchApp('/api/' + query)).status).toBe(401)
    expect((await web('sam', query)).body).toMatchObject({
      app: 'Test agent',
      returnsTo: 'agent.example.test',
      member: { email: 'sam@example.org' },
    })
    const no = await web('sam', 'oauth/approve', { allow: false, request })
    expect(no.body.redirect).toContain('error=access_denied')

    const agent = await connect('sam')
    expect(agent.url.searchParams.get('state')).toBe('state-1')
    expect(agent.url.searchParams.get('iss')).toBe(origin)
    expect(agent).toMatchObject({ status: 200, token_type: 'Bearer', expires_in: 3600 })
    expect(await use(agent.access_token, 'whoami')).toMatchObject({ id: 'sam', role: 'member' })
    const { body } = await web('sam', 'oauth/connections')
    expect(body.connections[0]).toMatchObject({ name: 'Test agent' })
    expect(JSON.stringify(body)).not.toContain(await digest(agent.access_token))
    // Tokens are stored only as digests.
    const stored = JSON.stringify((await env.DB.prepare('SELECT * FROM agent_grants').all()).results)
    expect(stored).not.toContain(agent.refresh_token)
  })

  it('refuses unsafe apps, wrong proofs and reused codes', async () => {
    for (const uri of ['javascript:alert(1)', 'http://agent.example.test/', 'data:text/html,x', 'nope'])
      expect((await register({ redirect_uris: [uri] })).status).toBe(400)
    const { client_id } = await register({ redirect_uris: ['http://127.0.0.1:1000/cb'] })
    // Desktop apps may return on another loopback port, never to another address.
    const local = await begin(client_id, { redirect_uri: 'http://127.0.0.1:5555/cb' })
    expect((await web('sam', 'oauth/approve', { allow: true, request: local.request })).status).toBe(200)
    for (const change of [
      { redirect_uri: back },
      { redirect_uri: 'http://127.0.0.1:5555/other' },
      { code_challenge_method: 'plain' },
      { code_challenge: 'short' },
      { resource: 'https://other.example/mcp' },
      { client_id: crypto.randomUUID() },
    ]) {
      const { request } = await begin(client_id, { redirect_uri: 'http://127.0.0.1:1/cb', ...change })
      const { status, body } = await web('sam', 'oauth/approve', { allow: true, request })
      expect(status).toBeGreaterThanOrEqual(400)
      expect(body.redirect).toBeUndefined()
    }
    const agent = await connect('sam')
    const code = agent.url.searchParams.get('code')
    expect(await exchange({ ...agent.code, code })).toMatchObject({ status: 400, error: 'invalid_grant' })
    const other = await register()
    const flow = await begin(other.client_id)
    const { body } = await web('sam', 'oauth/approve', { allow: true, request: flow.request })
    const wrong = {
      grant_type: 'authorization_code',
      client_id: other.client_id,
      redirect_uri: back,
      code: new URL(body.redirect).searchParams.get('code'),
      code_verifier: randomBytes(32).toString('base64url'),
    }
    expect((await exchange(wrong)).error).toBe('invalid_grant')
    // Another site cannot approve on someone's behalf.
    const forged = await fetchApp('/api/oauth/approve', {
      method: 'POST',
      headers: {
        origin: 'https://evil.example',
        'content-type': 'application/json',
        cookie: 'execution_session=' + cookie('sam'),
      },
      body: JSON.stringify({ allow: true, request: flow.request }),
    })
    expect(forged.status).toBe(403)
  })

  it('rotates refresh tokens and closes a connection whose old token returns', async () => {
    const first = await connect('sam')
    const refresh = (t) =>
      exchange({ grant_type: 'refresh_token', client_id: first.client_id, refresh_token: t.refresh_token })
    // A refresh token is not an access token or a browser session.
    expect((await rpc(first.refresh_token, 'tools/list')).status).toBe(401)
    for (const t of [first.access_token, first.refresh_token])
      expect(
        (await fetchApp('/api/workspace', { headers: { cookie: 'execution_session=' + t } })).status,
      ).toBe(401)
    const second = await refresh(first)
    expect(second.status).toBe(200)
    expect((await rpc(first.access_token, 'tools/list')).status).toBe(401)
    expect((await rpc(second.access_token, 'tools/list')).status).toBe(200)
    // A quick retry fails without punishing the connection. A later one closes it.
    expect((await refresh(first)).error).toBe('invalid_grant')
    expect((await rpc(second.access_token, 'tools/list')).status).toBe(200)
    await env.DB.prepare('UPDATE agent_grants SET rotated_at=1').run()
    expect((await refresh(first)).error).toBe('invalid_grant')
    expect((await rpc(second.access_token, 'tools/list')).status).toBe(401)
    expect((await refresh(second)).error).toBe('invalid_grant')

    const raced = await connect('sam')
    const both = await Promise.all(
      [1, 2].map(() =>
        exchange({
          grant_type: 'refresh_token',
          client_id: raced.client_id,
          refresh_token: raced.refresh_token,
        }),
      ),
    )
    const [won] = both.filter((r) => r.status === 200)
    expect(both.map((r) => r.status).sort()).toEqual([200, 400])
    expect((await rpc(won.access_token, 'tools/list')).status).toBe(200)
  })

  it('stops when the person disconnects it, is signed out or is suspended', async () => {
    const alive = async (t) => (await rpc(t.access_token, 'tools/list')).status === 200
    const refreshes = async (t) =>
      (
        await exchange({
          grant_type: 'refresh_token',
          client_id: t.client_id,
          refresh_token: t.refresh_token,
        })
      ).status === 200
    const own = await connect('pat')
    const { body } = await web('pat', 'oauth/connections')
    // Nobody can disconnect someone else's agent by its ID.
    expect(
      (await web('sam', 'oauth/connections', { action: 'disconnect', id: body.connections[0].id })).status,
    ).toBe(404)
    expect(await alive(own)).toBe(true)
    await web('pat', 'oauth/connections', { action: 'disconnect', id: body.connections[0].id })
    expect([await alive(own), await refreshes(own)]).toEqual([false, false])

    const revoked = await connect('pat')
    await fetchApp('/oauth/revoke', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: revoked.refresh_token }).toString(),
    })
    expect(await alive(revoked)).toBe(false)

    const out = await connect('pat')
    const admin = await connect('robin')
    expect(await run(admin.access_token, 'sign_out_member', { params: { id: 'pat' } })).toEqual({ ok: true })
    expect([await alive(out), await refreshes(out)]).toEqual([false, false])

    const suspended = await connect('sam')
    const suspend = (active) =>
      use(admin.access_token, 'change_records', { collection: 'members', save: [{ id: 'sam', active }] })
    expect((await suspend(false)).saved).toEqual(['sam'])
    expect([await alive(suspended), await refreshes(suspended)]).toEqual([false, false])
    expect((await suspend(true)).saved).toEqual(['sam'])
    expect(await alive(suspended)).toBe(false)
  })

  it('gives each agent exactly its person’s access', async () => {
    const admin = (await connect('robin')).access_token
    const sam = (await connect('sam')).access_token
    const names = async (t) => (await (await rpc(t, 'tools/list')).json()).result.tools.map((x) => x.name)
    expect(await names(admin)).toEqual(expect.arrayContaining(['run_action', 'change_records', 'run_report']))
    expect(await names(sam)).not.toContain('run_report')

    // The same request gives the same answer in the browser and through the agent.
    for (const [action, path] of [
      ['invitations', 'invites'],
      ['mailbox', 'mail'],
      ['search_contacts', 'contacts'],
      ['search_deals', 'deals'],
      ['provider_status', 'providers/status'],
      ['files', 'files'],
      ['website', 'website'],
      ['campaigns', 'campaigns'],
    ])
      for (const [who, token] of [
        ['robin', admin],
        ['sam', sam],
      ])
        expect(await run(token, action), who + ' ' + path).toEqual((await web(who, path)).body)

    // Members and settings stay out of a member's reach. An administrator's agent can change them.
    const promote = { collection: 'members', save: [{ id: 'sam', role: 'admin' }] }
    expect((await use(sam, 'change_records', promote)).error).toBeTruthy()
    const made = await use(admin, 'change_records', {
      collection: 'members',
      save: [{ name: 'Lee Park', email: 'lee@example.org' }],
    })
    expect(made.saved).toHaveLength(1)
    const invite = await run(admin, 'invite_member', { body: { memberId: made.saved[0], manual: true } })
    expect(invite.token).toBeTruthy()
    await use(admin, 'change_records', { collection: 'settings', save: [{ company: 'Harborlight' }] })
    expect((await use(admin, 'read_records', { collections: ['settings'] })).settings.company).toBe(
      'Harborlight',
    )
  })

  it('does everyday work: records, files, email and actions found by search', async () => {
    const token = (await connect('robin')).access_token
    const change = (collection, save, remove) => use(token, 'change_records', { collection, save, remove })
    const [contactId] = (await change('contacts', [{ name: 'Juniper Mills', email: 'j@client.test' }])).saved
    await change('contacts', [{ id: contactId, company: 'Tidepool' }])
    expect((await run(token, 'contact_timeline', { params: { id: contactId } })).contact).toMatchObject({
      name: 'Juniper Mills',
      company: 'Tidepool',
      emailConsent: false,
    })
    const [pipelineId] = (await change('pipelines', [{ name: 'Events' }])).saved
    const [stageId] = (await change('stages', [{ name: 'New', pipelineId }])).saved
    const [dealId] = (await change('deals', [{ title: 'Spring event', contactId, stageId }])).saved
    const [projectId] = (await change('projects', [{ name: 'Spring event', dealId }])).saved
    const [taskId] = (await change('tasks', [{ title: 'Book room', projectId }])).saved
    expect((await change('tasks', undefined, [taskId])).removed).toEqual([taskId])
    expect((await use(token, 'read_records', { collections: ['tasks'] })).tasks).toEqual([])
    expect((await change('tasks', [{ title: 'x', nope: 1 }])).error).toMatch(/no field called nope/)

    const file = { name: 'notes.txt', type: 'text/plain', base64: btoa('Hello') }
    const uploaded = await run(token, 'upload_file', { file, body: { shared: 'false' } })
    const id = uploaded.file.id
    const read = await run(token, 'download_file', { params: { id } })
    expect(atob(read.blob)).toBe('Hello')
    const part = await run(token, 'download_file', { params: { id }, headers: { Range: 'bytes=1-2' } })
    expect(atob(part.blob)).toBe('el')
    const sharing = await run(token, 'file_sharing', { params: { id } })
    expect(
      await run(token, 'share_file', {
        params: { id },
        body: { revision: sharing.revision, team: false, ids: ['sam'] },
      }),
    ).toEqual({ ok: true })
    // Miniflare cannot pass streamed parts from Node to R2. scripts/pilot-agents.mjs covers this on workerd.
    if (adapter === 'VM SQLite') {
      const big = await run(token, 'start_large_upload', {
        body: { name: 'part.txt', type: 'text/plain', size: 3, shared: false },
      })
      const sentPart = await run(token, 'upload_part', {
        params: { id: big.id, part: '1' },
        file: { base64: btoa('abc') },
      })
      expect(sentPart).toMatchObject({ nextPart: 2 })
      expect((await run(token, 'finish_large_upload', { params: { id: big.id }, body: {} })).complete).toBe(
        true,
      )
    }

    const found = await use(token, 'find_actions', { search: 'send an email' })
    expect(found.actions.find((a) => a.action === 'send_email')).toMatchObject({ confirm: true })
    expect(Object.keys((await use(token, 'find_actions')).areas).length).toBeGreaterThan(10)
    const sent = await run(token, 'send_email', {
      body: { requestId: crypto.randomUUID(), to: 'j@client.test', subject: 'Hello', body: 'From my agent' },
    })
    expect(sent.error).toBeUndefined()
    expect(mail.map((m) => [m.from, m.to])).toEqual([['robin@example.org', 'j@client.test']])

    for (const bad of [
      { action: 'nope' },
      { action: 'download_file', params: { id: '../workspace' } },
      { action: 'download_file' },
      { action: 'files', headers: { Cookie: 'x' } },
      { action: 'files', file },
    ])
      expect((await use(token, 'run_action', bad)).error).toBeTruthy()
  }, 20_000)

  // Keeps the list honest: each entry must reach a real route that knows the action.
  // The handlers are the same on both hosts, so one run is enough.
  it.runIf(adapter === 'VM SQLite')(
    'reaches a real handler with every listed action',
    async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          throw Error('No outside requests in tests.')
        }),
      )
      let token = (await connect('robin')).access_token
      const unknown =
        /endpoint not found|website endpoint|not found\.$|unknown (?!list)|^use (get|post|head|put|delete)\b|invalid action|valid action|route\b/i
      const known =
        /file not found|signature request not found|calendar not found|booking request not found|connection not found|contact not found|deal not found|media not found/i
      const problems = []
      for (const action of agentActions)
        for (const value of action.actions ?? [undefined]) {
          // This one would disconnect the test itself.
          if (action.name === 'change_password') continue
          const params = {
            id: action.path.includes('social') ? 'x'.repeat(43) : crypto.randomUUID(),
            part: '1',
          }
          const recovery = ['restore', 'purge'].includes(value)
          const answer = await run(token, action.name, {
            params,
            ...(recovery ? { query: { space: 'recovery' } } : {}),
            ...(action.method === 'POST' || action.method === 'PUT'
              ? {
                  body: {
                    ...(value ? { action: value } : {}),
                    ...(action.name === 'configure_provider' ? { provider: 'stripe' } : {}),
                  },
                }
              : {}),
            ...(action.file ? { file: { name: 'a.txt', type: 'text/plain', base64: btoa('a') } } : {}),
          })
          if (answer.rpc) problems.push([action.name, value, answer])
          else if (
            typeof answer.error === 'string' &&
            unknown.test(answer.error) &&
            !known.test(answer.error)
          )
            problems.push([action.name, value, answer.error])
        }
      expect(problems).toEqual([])
      expect(mail).toEqual([])
    },
    60_000,
  )
})
