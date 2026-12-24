import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash, randomBytes } from 'node:crypto'
import { mcpOAuthPublic, pruneMcpOAuth } from './mcp-oauth'
import { identifyMember, keyGuard } from './member-mcp'
import worker from './runtime'

const origin = 'https://crm.example.org'
const callback = 'http://127.0.0.1:4567/callback'
const claude = 'https://claude.ai/api/mcp/auth_callback'
let env, owner

const serve = (request) => worker.fetch(request, env, {})
const session = (response) => response.headers.get('Set-Cookie').split(';')[0]
const api = (cookie, path, body, headers = {}) =>
  serve(
    new Request(origin + '/api/' + path, {
      method: !body ? 'GET' : path === 'workspace' ? 'PUT' : 'POST',
      headers: { origin, Cookie: cookie, 'Content-Type': 'application/json', ...headers },
      body: body ? JSON.stringify(body) : undefined,
    }),
  )
async function edit(change) {
  const data = await (await api(owner, 'workspace')).json()
  change(data.workspace)
  const response = await api(owner, 'workspace', data)
  if (!response.ok) throw Error(await response.text())
}
const find = (workspace, id) => workspace.members.find((m) => m.id === id)
async function create(id, role = 'member', access = ['Overview', 'Contacts']) {
  await edit((w) =>
    w.members.push({ id, name: id, email: id + '@example.org', role, access, active: true, quotaGB: 1 }),
  )
  // The same row sign-in writes, without hashing a passphrase for every test.
  const token = randomBytes(32).toString('base64url')
  const now = Date.now()
  await env.DB.prepare(
    'INSERT INTO member_sessions(token_hash,member_id,member_email,created_at,expires_at) VALUES(?,?,?,?,?)',
  )
    .bind(
      createHash('sha256').update(token).digest('hex'),
      id,
      id.toLowerCase() + '@example.org',
      new Date(now).toISOString(),
      new Date(now + 7 * 86_400_000).toISOString(),
    )
    .run()
  return 'execution_session=' + token
}
const register = (redirect_uris = [callback], extra = {}) =>
  serve(
    new Request(origin + '/oauth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'Test app', redirect_uris, ...extra }),
    }),
  )
const form = (path, values) =>
  serve(
    new Request(origin + '/oauth/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(values),
    }),
  )
async function begin(redirect = callback, extra = {}) {
  const { client_id } = await (await register([redirect])).json()
  const verifier = randomBytes(32).toString('base64url')
  const request = {
    response_type: 'code',
    client_id,
    redirect_uri: redirect,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    state: 'state value&x=1',
    resource: origin + '/mcp',
    ...extra,
  }
  return { client_id, verifier, request, redirect }
}
const review = (cookie, request) => api(cookie, 'mcp-oauth', { action: 'review', request })
async function approve(cookie, flow, tools) {
  const shown = await (await review(cookie, flow.request)).json()
  return api(cookie, 'mcp-oauth', {
    action: 'approve',
    request: flow.request,
    tools: tools ?? shown.tools,
    version: shown.version,
  })
}
const exchange = (flow, code, extra = {}) =>
  form('token', {
    grant_type: 'authorization_code',
    client_id: flow.client_id,
    redirect_uri: flow.redirect,
    code_verifier: flow.verifier,
    resource: origin + '/mcp',
    code,
    ...extra,
  })
async function connect(cookie, tools) {
  const flow = await begin()
  const approved = await approve(cookie, flow, tools)
  if (!approved.ok) throw Error(await approved.text())
  const code = new URL((await approved.json()).redirect).searchParams.get('code')
  const response = await exchange(flow, code)
  if (!response.ok) throw Error(await response.text())
  return { ...flow, code, ...(await response.json()) }
}
const refresh = (app, extra = {}) =>
  form('token', {
    grant_type: 'refresh_token',
    client_id: app.client_id,
    refresh_token: app.refresh_token,
    ...extra,
  })
const rpc = (token, name, args = {}) =>
  serve(
    new Request(origin + '/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: name ? 'tools/call' : 'tools/list',
        params: name ? { name, arguments: args } : {},
      }),
    }),
  )
const toolNames = async (token) => (await (await rpc(token)).json()).result.tools.map((t) => t.name)
async function keyChange(cookie, action, extra = {}, id = '') {
  const path = 'mcp-access' + (id ? '?member=' + id : '')
  const { version } = await (await api(cookie, path)).json()
  const response = await api(cookie, path, { action, version, ...extra })
  if (!response.ok) throw Error(await response.text())
  return response.json()
}
const connections = async (cookie, id) =>
  (await (await api(cookie, 'mcp-oauth' + (id ? '?member=' + id : ''))).json()).connections
const ended = async (app) => {
  expect((await rpc(app.access_token)).status).toBe(401)
  const response = await refresh(app)
  expect(response.status).toBe(400)
  expect((await response.json()).error).toBe('invalid_grant')
}

// Each test file supplies a host with one clean database per test.
export function signInSuite(name, host) {
  describe('personal MCP sign-in on ' + name, () => {
    beforeAll(() => host.start?.(), 60_000)
    afterAll(() => host.stop?.())
    beforeEach(async () => {
      env = { DB: await host.open(), ADMIN_TOKEN: crypto.randomUUID() }
      owner = session(await api('', 'login', { token: env.ADMIN_TOKEN }))
    })
    afterEach(async () => {
      vi.useRealTimers()
      await host.close()
    })

    it('leads an app from a 401 through discovery, consent and PKCE to its approved tools only', async () => {
      const user = await create('Mira')
      const denied = await rpc()
      expect(denied.status).toBe(401)
      const metadata = denied.headers.get('WWW-Authenticate').match(/resource_metadata="([^"]+)"/)[1]
      const resource = await (await serve(new Request(metadata))).json()
      expect(resource).toMatchObject({ resource: origin + '/mcp', authorization_servers: [origin] })
      const server = await (
        await serve(new Request(origin + '/.well-known/oauth-authorization-server'))
      ).json()
      expect(server).toMatchObject({
        issuer: origin,
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
      })

      const flow = await begin()
      const page = await serve(
        new Request(server.authorization_endpoint + '?' + new URLSearchParams(flow.request)),
      )
      expect(page.status).toBe(302)
      expect(page.headers.get('Location')).toMatch(origin + '/#mcp-authorize?')
      const shown = await (await review(user, flow.request)).json()
      expect(shown).toMatchObject({ app: 'Test app', local: true, returnsTo: '127.0.0.1:4567' })
      expect(shown.member.email).toBe('Mira@example.org')
      expect(shown.tools).toEqual(['list_contacts', 'get_contact'])

      const { redirect } = await (await approve(user, flow, ['list_contacts'])).json()
      const back = new URL(redirect)
      expect(back.origin + back.pathname).toBe(callback)
      expect(back.searchParams.get('state')).toBe('state value&x=1')
      expect(back.searchParams.get('iss')).toBe(origin)
      const response = await exchange(flow, back.searchParams.get('code'))
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      const tokens = await response.json()
      expect(tokens).toMatchObject({ token_type: 'Bearer', expires_in: 1800, scope: 'crm:read' })
      expect(await toolNames(tokens.access_token)).toEqual(['list_contacts'])
      for (const tool of ['get_contact', 'create_contact', 'workspace_context', 'propose_onboarding'])
        expect((await (await rpc(tokens.access_token, tool, { id: 'x' })).json()).error.code).toBe(-32602)
      expect((await (await rpc(tokens.access_token, 'list_contacts')).json()).result.isError).toBeUndefined()
      expect(await connections(user)).toMatchObject([
        { name: 'Test app', tools: ['list_contacts'], lastTool: 'list_contacts' },
      ])
    })

    it('never serves sign-in from the public website', async () => {
      env.WEBSITE_ORIGIN = 'https://www.example.org'
      for (const path of ['/.well-known/oauth-authorization-server', '/oauth/authorize']) {
        const response = await serve(new Request(env.WEBSITE_ORIGIN + path))
        expect(response.status).toBeGreaterThanOrEqual(400)
        expect(await response.text()).not.toContain('token_endpoint')
      }
    })

    it('requires a signed-in, same-origin person and never treats a token as a session', async () => {
      const user = await create('Mira')
      const flow = await begin()
      expect((await review('', flow.request)).status).toBe(401)
      expect((await api('', 'mcp-oauth', { action: 'approve', request: flow.request })).status).toBe(401)
      for (const headers of [{ origin: 'https://evil.example' }, { 'Sec-Fetch-Site': 'cross-site' }])
        expect(
          (await api(user, 'mcp-oauth', { action: 'review', request: flow.request }, headers)).status,
        ).toBe(403)
      const app = await connect(user)
      for (const token of [app.access_token, app.refresh_token]) {
        expect((await api('execution_session=' + token, 'workspace')).status).toBe(401)
        expect((await api('', 'workspace', undefined, { Authorization: 'Bearer ' + token })).status).toBe(401)
      }
      expect((await rpc(app.refresh_token)).status).toBe(401)
      expect((await api(user, 'mcp-oauth?member=administrator')).status).toBe(403)
      expect(
        (await api(owner, 'mcp-oauth?member=Mira', { action: 'approve', request: flow.request })).status,
      ).toBe(403)
      // Signing out ends an open consent page.
      const shown = await (await review(user, flow.request)).json()
      await api(user, 'logout', {})
      const late = { action: 'approve', request: flow.request, tools: shown.tools, version: shown.version }
      expect((await api(user, 'mcp-oauth', late)).status).toBe(401)
    })

    it('accepts trusted return addresses only and matches them exactly', async () => {
      for (const uri of [
        'https://evil.example/callback',
        'https://claude.ai.evil.example/api/mcp/auth_callback',
        claude + '/',
        claude + '?next=x',
        claude + '#x',
        'https://claude.ai/api/mcp/../mcp/auth_callback',
        'https://user@claude.ai/api/mcp/auth_callback',
        'http://claude.ai/api/mcp/auth_callback',
        'https://chatgpt.com/connector/oauth/a/../../x',
        'http://localhost.evil.example/callback',
        'http://user@127.0.0.1/callback',
        'http://192.168.1.4/callback',
        'javascript:alert(1)',
        'myapp://callback',
        42,
      ]) {
        const response = await register([uri])
        expect([uri, response.status]).toEqual([uri, 400])
        expect((await response.json()).error).toBe('invalid_redirect_uri')
      }
    })

    it('keeps the browser here unless the app and return address are both known', async () => {
      const user = await create('Mira')
      const mixed = await (await register([claude, 'https://evil.example/cb'])).json()
      expect(mixed.redirect_uris).toEqual([claude])
      const flow = await begin(claude)
      const visit = async (changes) => {
        const url = origin + '/oauth/authorize?' + new URLSearchParams({ ...flow.request, ...changes })
        return (await serve(new Request(url))).headers.get('Location')
      }
      for (const changes of [
        { client_id: 'unknown' },
        { redirect_uri: 'https://evil.example/cb' },
        { redirect_uri: callback },
        { redirect_uri: claude + '?x=1' },
      ]) {
        expect(await visit(changes)).toMatch(origin + '/#mcp-authorize?')
        expect((await review(user, { ...flow.request, ...changes })).status).toBe(400)
      }
      for (const [changes, error] of [
        [{ code_challenge_method: 'plain' }, 'invalid_request'],
        [{ code_challenge: '' }, 'invalid_request'],
        [{ response_type: 'token' }, 'unsupported_response_type'],
        [{ resource: 'https://other.example/mcp' }, 'invalid_target'],
        [{ scope: 'admin' }, 'invalid_scope'],
      ]) {
        const location = new URL(await visit(changes))
        expect(location.origin + location.pathname).toBe(claude)
        expect(location.searchParams.get('error')).toBe(error)
        expect(location.searchParams.get('state')).toBe(flow.request.state)
        expect((await review(user, { ...flow.request, ...changes })).status).toBe(400)
      }
      const { redirect } = await (
        await api(user, 'mcp-oauth', { action: 'deny', request: flow.request })
      ).json()
      expect(new URL(redirect).searchParams.get('error')).toBe('access_denied')
      expect(new URL(redirect).searchParams.has('code')).toBe(false)
    })

    it('allows a new loopback port but nothing else, and honors the operator list at every step', async () => {
      const user = await create('Mira')
      const flow = await begin()
      const moved = (redirect_uri) => review(user, { ...flow.request, redirect_uri })
      expect((await moved('http://127.0.0.1:9999/callback')).status).toBe(200)
      expect((await moved('http://127.0.0.1:9999/other')).status).toBe(400)
      expect((await moved('http://localhost:4567/callback')).status).toBe(400)
      // The exchange must repeat the address that was approved, port included.
      const code = new URL((await (await approve(user, flow)).json()).redirect).searchParams.get('code')
      expect((await exchange(flow, code, { redirect_uri: 'http://127.0.0.1:9999/callback' })).status).toBe(
        400,
      )
      expect((await exchange(flow, code)).status).toBe(200)

      const custom = 'https://agent.example.com/oauth/done'
      env.MCP_OAUTH_REDIRECTS = custom
      const own = await begin(custom)
      expect((await review(user, own.request)).status).toBe(200)
      delete env.MCP_OAUTH_REDIRECTS
      expect((await review(user, own.request)).status).toBe(400)
    })

    it('makes a code short-lived, bound to its app and verifier, and single use', async () => {
      const user = await create('Mira')
      const flow = await begin()
      const other = await begin()
      const newCode = async () =>
        new URL((await (await approve(user, flow)).json()).redirect).searchParams.get('code')
      const code = await newCode()
      for (const extra of [
        { client_id: other.client_id },
        { code_verifier: other.verifier },
        { code_verifier: '' },
        { redirect_uri: claude },
        { code: 'x' },
      ])
        expect((await exchange(flow, code, extra)).status).toBe(400)
      expect((await exchange(flow, code, { resource: 'https://other.example' })).status).toBe(400)
      const responses = await Promise.all([exchange(flow, code), exchange(flow, code)])
      const statuses = responses.map((r) => r.status).sort()
      expect(statuses.filter((s) => s === 200).length).toBeLessThanOrEqual(1)

      const again = await newCode()
      const app = { ...flow, ...(await (await exchange(flow, again)).json()) }
      expect((await rpc(app.access_token)).status).toBe(200)
      expect((await exchange(flow, again)).status).toBe(400)
      await ended(app)

      const slow = await newCode()
      vi.useFakeTimers({ now: Date.now() + 121_000, toFake: ['Date'] })
      expect((await exchange(flow, slow)).status).toBe(400)
    })

    it('expires access quickly, rotates refresh tokens and closes a connection when one is reused', async () => {
      const user = await create('Mira')
      const first = await connect(user)
      const start = Date.now()
      const later = (ms) => vi.useFakeTimers({ now: start + ms, toFake: ['Date'] })
      later(31 * 60_000)
      expect((await rpc(first.access_token)).status).toBe(401)
      expect((await refresh(first, { client_id: 'other' })).status).toBe(400)
      expect((await refresh(first, { scope: 'crm:write' })).status).toBe(400)
      const second = { ...first, ...(await (await refresh(first)).json()) }
      expect(second.refresh_token).not.toBe(first.refresh_token)
      expect((await rpc(second.access_token)).status).toBe(200)
      // An immediate retry fails quietly.
      expect((await refresh(first)).status).toBe(400)
      expect((await rpc(second.access_token)).status).toBe(200)
      const third = { ...second, ...(await (await refresh(second)).json()) }
      expect((await rpc(second.access_token)).status).toBe(401)
      // Any older token, not only the last one, closes the connection.
      later(33 * 60_000)
      expect((await refresh(first)).status).toBe(400)
      await ended(third)
    })

    it('ends idle and old connections and cleans up', async () => {
      const user = await create('Mira')
      const idle = await connect(user)
      const start = Date.now()
      const day = 86_400_000
      vi.useFakeTimers({ now: start + 31 * day, toFake: ['Date'] })
      expect((await refresh(idle)).status).toBe(400)
      await pruneMcpOAuth(env)
      for (const table of ['grants', 'codes', 'spent'])
        expect(await env.DB.prepare(`SELECT count(*) AS n FROM mcp_oauth_${table}`).first('n')).toBe(0)
      vi.setSystemTime(start)
      let active = await connect(user)
      for (const days of [25, 50, 75]) {
        vi.setSystemTime(start + days * day)
        active = { ...active, ...(await (await refresh(active)).json()) }
        expect(active.access_token).toBeTruthy()
      }
      // Regular use does not extend a connection past 90 days.
      vi.setSystemTime(start + 91 * day)
      expect((await refresh(active)).status).toBe(400)
    })

    it.each([
      ['role', (w) => (find(w, 'Mira').role = 'manager')],
      ['module access', (w) => find(w, 'Mira').access.push('Calendar')],
      ['removed module', (w) => (find(w, 'Mira').access = ['Overview'])],
      ['suspension', (w) => (find(w, 'Mira').active = false)],
      ['email', (w) => (find(w, 'Mira').email = 'new@example.org')],
      ['removal', (w) => (w.members = w.members.filter((m) => m.id !== 'Mira'))],
    ])('disconnects after a change of %s, including for unused codes', async (_, change) => {
      const user = await create('Mira')
      const app = await connect(user)
      const flow = await begin()
      const code = new URL((await (await approve(user, flow)).json()).redirect).searchParams.get('code')
      await edit(change)
      await ended(app)
      expect((await exchange(flow, code)).status).toBe(400)
    })

    it('disconnects when a custom role loses tools, sessions are revoked or an administrator revokes', async () => {
      const user = await create('Mira')
      const role = {
        id: 'sales',
        name: 'Sales',
        base: 'member',
        access: ['Overview', 'Contacts'],
        agentAccess: [],
        tools: ['list_contacts', 'get_contact'],
      }
      await edit((w) => {
        w.customRoles = [role]
        find(w, 'Mira').customRoleId = 'sales'
      })
      let app = await connect(user)
      expect(await toolNames(app.access_token)).toEqual(['list_contacts', 'get_contact'])
      await edit((w) => (w.customRoles[0].tools = ['list_contacts']))
      await ended(app)
      app = await connect(user)
      expect(await toolNames(app.access_token)).toEqual(['list_contacts'])
      await keyChange(owner, 'revoke', {}, 'Mira')
      await ended(app)
      app = await connect(user)
      const response = await serve(
        new Request(origin + '/api/members/Mira/sessions', {
          method: 'DELETE',
          headers: { origin, Cookie: owner },
        }),
      )
      expect(response.status).toBe(204)
      await ended(app)
    })

    it('disconnects apps when the member changes or resets their password, and nobody else', async () => {
      const other = await create('Evan')
      const untouched = await connect(other)
      await create('Mira')
      const invite = async () => (await (await api(owner, 'invites', { memberId: 'Mira' })).json()).token
      const join = async (passphrase) =>
        session(await api('', 'login', { token: await invite(), passphrase }))
      const first = 'synthetic first passphrase'
      const user = await join(first)
      let app = await connect(user)
      const flow = await begin()
      const code = new URL((await (await approve(user, flow)).json()).redirect).searchParams.get('code')
      const change = (currentPassword) =>
        api(user, 'password', { currentPassword, newPassword: 'synthetic second passphrase' })
      expect((await change('a wrong passphrase')).status).toBe(403)
      expect((await rpc(app.access_token)).status).toBe(200)
      expect((await change(first)).status).toBe(200)
      await ended(app)
      expect((await exchange(flow, code)).status).toBe(400)
      expect(await connections(user)).toEqual([])
      // The browser that changed the password stays signed in and can connect again.
      app = await connect(user)
      expect((await rpc(app.access_token)).status).toBe(200)
      // A replacement invitation is the other way to set a new password.
      await join('synthetic third passphrase')
      await ended(app)
      expect((await rpc(untouched.access_token)).status).toBe(200)
    })

    it('never exceeds individual overrides and applies narrowing without a new sign-in', async () => {
      const user = await create('Mira', 'manager')
      await keyChange(owner, 'grant', { grants: ['list_contacts', 'create_contact'] }, 'Mira')
      const flow = await begin()
      const shown = await (await review(user, flow.request)).json()
      expect(shown.tools).toEqual(['list_contacts', 'create_contact'])
      expect((await approve(user, flow, ['list_contacts', 'get_contact'])).status).toBe(403)
      expect((await approve(user, flow, [])).status).toBe(403)
      const readOnly = await (await review(user, { ...flow.request, scope: 'crm:read' })).json()
      expect(readOnly.tools).toEqual(['list_contacts'])

      const app = await connect(user)
      // An approval prepared before a permission change cannot go through.
      const stale = { action: 'approve', request: flow.request, tools: shown.tools, version: shown.version }
      await keyChange(owner, 'grant', { grants: ['list_contacts'] }, 'Mira')
      expect((await api(user, 'mcp-oauth', stale)).status).toBe(409)
      expect(await toolNames(app.access_token)).toEqual(['list_contacts'])
      expect((await (await rpc(app.access_token, 'create_contact', { name: 'X' })).json()).error.code).toBe(
        -32602,
      )
      const next = await (await refresh(app)).json()
      expect(next.scope).toBe('crm:read')
      // Adding a tool back disconnects, so old approvals never regain it.
      await keyChange(owner, 'grant', { grants: ['list_contacts', 'create_contact'] }, 'Mira')
      await ended({ ...app, ...next })
      await keyChange(owner, 'grant', { grants: [] }, 'Mira')
      expect((await (await review(user, flow.request)).json()).tools).toEqual([])
      expect((await approve(user, flow, ['list_contacts'])).status).toBe(403)
    })

    it('keeps team requests with personal keys, where the CRM can confirm them', async () => {
      await keyChange(owner, 'grant', { grants: ['list_team', 'request_offboarding'] })
      expect((await (await review(owner, (await begin()).request)).json()).tools).toEqual(['list_team'])
    })

    it('manages keys and apps separately, and only for their owner', async () => {
      const user = await create('Mira')
      const other = await create('Evan')
      const app = await connect(user)
      const second = await connect(user)
      const { token } = await keyChange(user, 'issue')
      expect((await rpc(token)).status).toBe(200)
      expect((await rpc(app.access_token)).status).toBe(200)
      await keyChange(user, 'revoke')
      expect((await rpc(token)).status).toBe(401)
      expect((await rpc(app.access_token)).status).toBe(200)

      const list = await connections(user)
      expect(list).toHaveLength(2)
      expect(await connections(other)).toEqual([])
      expect((await api(other, 'mcp-oauth', { action: 'disconnect', id: list[0].id })).status).toBe(404)
      expect(
        (await api(owner, 'mcp-oauth?member=Mira', { action: 'disconnect', id: list[0].id })).status,
      ).toBe(200)
      expect((await api(user, 'mcp-oauth', { action: 'disconnect', id: list[1].id })).status).toBe(200)
      await ended(app)
      await ended(second)
      const last = await connect(user)
      expect((await form('revoke', { token: last.refresh_token })).status).toBe(200)
      await ended(last)
      expect((await form('revoke', { token: 'unknown' })).status).toBe(200)
    })

    it('blocks a write already in progress once the connection ends', async () => {
      const user = await create('Mira')
      const app = await connect(user)
      const guard = keyGuard(await identifyMember(env, app.access_token))
      const allowed = () =>
        env.DB.prepare(`SELECT ${guard.sql} AS ok`)
          .bind(...guard.params)
          .first('ok')
      expect(await allowed()).toBe(1)
      await form('revoke', { token: app.access_token })
      expect(await allowed()).toBe(0)
    })

    it('stores no usable code or token', async () => {
      const user = await create('Mira')
      const app = await connect(user)
      const next = await (await refresh(app)).json()
      let saved = ''
      for (const table of ['clients', 'codes', 'grants', 'spent'])
        saved += JSON.stringify((await env.DB.prepare(`SELECT * FROM mcp_oauth_${table}`).all()).results)
      for (const secret of [
        app.code,
        app.verifier,
        app.access_token,
        app.refresh_token,
        next.access_token,
        next.refresh_token,
      ])
        expect(saved).not.toContain(secret)
    })

    it('limits registration and rejects malformed requests', async () => {
      const repeated = 'grant_type=refresh_token&grant_type=authorization_code'
      const response = await serve(
        new Request(origin + '/oauth/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: repeated,
        }),
      )
      expect(response.status).toBe(400)
      expect((await form('token', { grant_type: 'password' })).status).toBe(400)
      expect((await serve(new Request(origin + '/oauth/token'))).status).toBe(405)
      expect(await mcpOAuthPublic(new Request(origin + '/oauth/other'), env)).toBeNull()
      const statuses = []
      for (let i = 0; i < 26; i++) statuses.push((await register()).status)
      expect(statuses[0]).toBe(201)
      expect(statuses.at(-1)).toBe(429)
    })
  })
}
