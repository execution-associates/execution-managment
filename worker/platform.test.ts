import { readFile, readdir } from 'node:fs/promises'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Snapshot } from '../src/model'
import { emailHeaders, encodeMetadata, hashEmail, signEmail } from './email-signature'

const origin = 'http://localhost'
const adminToken = 'local-testing-admin-token-at-least-32-characters'
const mcpToken = 'local-testing-mcp-token-at-least-32-characters'
const emailSecret = 'local-testing-email-signature-secret-32-characters'
let runtime: Miniflare

beforeAll(async () => {
  const bundled = await build({
    entryPoints: ['worker/cloudflare.ts'],
    external: ['cloudflare:sockets', 'node:*'],
    bundle: true,
    format: 'esm',
    write: false,
  })
  runtime = new Miniflare({
    enableDevRegistry: false,
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          name: 'execution-test',
          compatibilityDate: '2026-12-01',
          compatibilityFlags: ['nodejs_compat', 'fetch_redirect_error'],
          manifest: {
            mainModule: 'worker.js',
            modules: { 'worker.js': { type: 'esm', contents: bundled.outputFiles[0].text } },
          },
          env: {
            DB: { type: 'd1', id: 'execution-test' },
            FILES: { type: 'r2', name: 'execution-test' },
            FILE_ADOPTION_PREFIX: { type: 'text', value: 'f/' },
            ADMIN_TOKEN: { type: 'text', value: adminToken },
            MCP_TOKEN: { type: 'text', value: mcpToken },
            CREDENTIALS_KEY: { type: 'text', value: 'local-testing-credentials-encryption-key' },
            ADMIN_EMAIL: { type: 'text', value: 'admin@example.com' },
            DEV_TOKEN: { type: 'text', value: 'dev-only' },
            AUTOMATION_SEND_ENABLED: { type: 'text', value: 'true' },
            INBOUND_EMAIL_SECRET: { type: 'text', value: emailSecret },
          },
        },
      },
    ],
  })
  const database = await runtime.getD1Database('DB')
  const migration = (
    await Promise.all(
      (await readdir('migrations'))
        .filter((name) => name.endsWith('.sql'))
        .sort()
        .map((name) => readFile('migrations/' + name, 'utf8')),
    )
  ).join('\n')
  const statements = migration
    .split(';')
    .map((statement) => statement.trim())
    .filter(Boolean)
  await database.batch(statements.map((statement) => database.prepare(statement)))
}, 20_000)

afterAll(async () => {
  await runtime?.dispose()
})

async function call(
  path: string,
  method = 'GET',
  body?: unknown,
  cookie?: string,
  headers?: Record<string, string>,
) {
  return runtime.dispatchFetch(`${origin}${path}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
  })
}

function session(response: { headers: Pick<Headers, 'get'> }) {
  const value = response.headers.get('Set-Cookie')
  expect(value).toContain('HttpOnly')
  expect(value).toContain('SameSite=Strict')
  expect(value).toContain('Secure')
  return value!.split(';')[0]
}

describe('Worker workspace', () => {
  it('streams a private scheduled video into R2 and supports authenticated playback ranges', async () => {
    const base = 'https://crm.example.org'
    const login = await runtime.dispatchFetch(base + '/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: adminToken }),
    })
    const cookie = session(login)
    const video = new Uint8Array(131072)
    video.set([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109])
    const upload = await runtime.dispatchFetch(base + '/api/social/media', {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'video/mp4', 'X-File-Name': 'short.mp4' },
      body: video,
    })
    if (upload.status !== 201) throw Error('R2 upload ' + upload.status + ': ' + (await upload.text()))
    const { media } = (await upload.json()) as { media: { id: string; url: string } }
    expect((await runtime.dispatchFetch(media.url)).status).toBe(404)
    const preview = base + '/api/social/media/' + media.id
    const response = await runtime.dispatchFetch(preview, { headers: { Cookie: cookie, Range: 'bytes=4-7' } })
    expect(response.status).toBe(206)
    expect(await response.text()).toBe('ftyp')
    expect(
      (await runtime.dispatchFetch(preview, { method: 'DELETE', headers: { Cookie: cookie } })).status,
    ).toBe(200)
  })
  it('redirects public HTTP navigation and rejects cleartext login attempts', async () => {
    const address = 'http://pilot.example.org'
    const redirect = await runtime.dispatchFetch(address + '/', { redirect: 'manual' })
    expect(redirect.status).toBe(308)
    expect(redirect.headers.get('Location')).toBe('https://pilot.example.org/')
    expect((await runtime.dispatchFetch(address + '/api/login', { method: 'POST' })).status).toBe(400)
  })
  it('onboards members, enforces section and owner access, and persists private files', async () => {
    expect((await call('/api/workspace')).status).toBe(401)
    expect((await call('/api/login', 'POST', { token: 'dev-only' })).status).toBe(401)
    expect(
      (
        await call('/api/login', 'POST', { token: adminToken }, undefined, {
          Origin: 'https://untrusted.example',
        })
      ).status,
    ).toBe(403)
    const response = await call('/api/login', 'POST', { token: adminToken })
    expect(response.status).toBe(200)
    const admin = session(response)
    const data = (await response.json()) as Snapshot
    expect(data.workspace.setupComplete).toBe(false)
    const secondAdminSession = session(await call('/api/login', 'POST', { token: adminToken }))
    data.workspace.members[0].email = 'operations@example.com'
    const teammateId = 'some-member'
    data.workspace.members.push({
      id: teammateId,
      active: true,
      role: 'member',
      access: ['Projects', 'Files', 'Calendar'],
      quotaGB: 1,
      name: 'Teammate',
      email: 'teammate@example.com',
    })
    data.workspace.projects.push({
      id: 'private-project',
      name: 'Other project',
      dealId: '',
      ownerId: data.memberId,
      due: '',
      description: '',
    })
    const saved = await call('/api/workspace', 'PUT', data, admin)
    expect(saved.status).toBe(200)
    expect((await call('/api/workspace', 'GET', undefined, admin)).status).toBe(200)
    expect((await call('/api/workspace', 'GET', undefined, secondAdminSession)).status).toBe(401)
    expect((await call('/api/workspace', 'PUT', data, admin)).status).toBe(409)
    const invite = await call('/api/invites', 'POST', { memberId: teammateId }, admin)
    expect(invite.status).toBe(201)
    const { token } = (await invite.json()) as { token: string }
    const passphrase = 'a long passphrase for the test'
    const accepted = await call('/api/login', 'POST', { token, passphrase })
    expect(accepted.status).toBe(200)
    const member = session(accepted)
    const scoped = (await accepted.json()) as Snapshot
    expect(scoped.workspace.projects).toEqual([])
    expect(scoped.workspace.members.find((row) => row.id === data.memberId)?.email).toBe('')
    expect((await call('/api/login', 'POST', { token })).status).toBe(401)
    expect((await call('/api/login', 'POST', { email: 'teammate@example.com', passphrase })).status).toBe(200)

    scoped.workspace.tasks.push({
      id: 'task',
      title: 'Attempt to use private project',
      projectId: 'private-project',
      assigneeId: teammateId,
      due: '',
      done: false,
      milestone: false,
    })
    expect((await call('/api/workspace', 'PUT', scoped, member)).status).toBe(403)

    const uploaded = await runtime.dispatchFetch(`${origin}/api/files`, {
      method: 'POST',
      body: '--testpart\r\nContent-Disposition: form-data; name="file"; filename="private.txt"\r\nContent-Type: text/plain\r\n\r\nprivate bytes\r\n--testpart--\r\n',
      headers: { Cookie: member, 'Content-Type': 'multipart/form-data; boundary=testpart' },
    })
    expect(uploaded.status).toBe(201)
    const { file, ...state } = (await uploaded.json()) as Snapshot & { file: { id: string } }
    const path = `/api/files/${file.id}`
    expect((await call(path, 'GET', undefined, admin)).status).toBe(404)
    const ranged = await call(path, 'GET', undefined, member, { Range: 'bytes=0-6' })
    expect(ranged.status).toBe(206)
    expect(await ranged.text()).toBe('private')
    state.workspace.files[0].shared = true
    expect((await call('/api/workspace', 'PUT', state, member)).status).toBe(200)
    expect(await (await call(path, 'GET', undefined, admin)).text()).toBe('private bytes')
    expect((await call(path, 'DELETE', undefined, member)).status).toBe(200)
    expect((await call(path, 'GET', undefined, member)).status).toBe(404)
    expect((await call(`/api/members/${teammateId}/sessions`, 'DELETE', undefined, admin)).status).toBe(204)
    expect((await call('/api/workspace', 'GET', undefined, member)).status).toBe(401)
  }, 20_000)

  it('isolates MCP credentials and stages onboarding for admin review', async () => {
    const invoke = (method: string, params = {}, bearer = mcpToken) =>
      call('/mcp', 'POST', { jsonrpc: '2.0', id: 1, method, params }, undefined, {
        Authorization: `Bearer ${bearer}`,
        Accept: 'application/json, text/event-stream',
      })
    expect((await invoke('tools/list', {}, adminToken)).status).toBe(401)
    const listed = (await (await invoke('tools/list')).json()) as { result: { tools: { name: string }[] } }
    expect(listed.result.tools.map(({ name }) => name)).toEqual([
      'workspace_schema',
      'workspace_context',
      'propose_onboarding',
      'integration_setup',
    ])
    const migration = await invoke('tools/call', {
      name: 'integration_setup',
      arguments: { provider: 'import' },
    })
    expect(await migration.text()).toContain(origin + '/#Contacts')
    const google = await invoke('tools/call', {
      name: 'integration_setup',
      arguments: { provider: 'google' },
    })
    expect(await google.text()).toContain(origin + '/api/providers/google/callback')
    for (const provider of ['twilio', 'vonage']) {
      const setup = await invoke('tools/call', {
        name: 'integration_setup',
        arguments: { provider: 'voice-' + provider },
      })
      expect(await setup.text()).toContain(origin + '/api/voice/' + provider + '/answer')
    }
    const loggedIn = await call('/api/login', 'POST', { token: adminToken })
    const admin = session(loggedIn)
    const initial = (await loggedIn.json()) as Snapshot
    initial.workspace.setupComplete = true
    expect((await call('/api/workspace', 'PUT', initial, admin)).status).toBe(200)
    const proposed = await invoke('tools/call', {
      name: 'propose_onboarding',
      arguments: { company: 'Acme', pipeline: 'Sales', stages: ['Inquiry', 'Won'] },
    })
    expect(await proposed.text()).toContain('pending_review')
    const state = (await (await call('/api/workspace', 'GET', undefined, admin)).json()) as Snapshot
    expect(state.workspace.proposal?.company).toBe('Acme')
    expect(state.workspace.setupComplete).toBe(true)
    expect(state.workspace.pipelines).toEqual([])
    const submitAgain = () =>
      invoke('tools/call', {
        name: 'propose_onboarding',
        arguments: { company: 'Revised', pipeline: 'New sales', stages: ['Lead', 'Won'] },
      })
    expect(await (await submitAgain()).text()).toContain('already awaiting review')
    delete state.workspace.proposal
    const cleared = await call('/api/workspace', 'PUT', state, admin)
    expect(cleared.status).toBe(200)
    expect(((await cleared.json()) as Snapshot).workspace).toEqual(initial.workspace)
    expect(await (await submitAgain()).text()).toContain('pending_review')
  })

  it('enforces personal tool grants on D1 even when the client ignores discovery', async () => {
    const cookie = session(await call('/api/login', 'POST', { token: adminToken }))
    const change = async (action: string, grants: string[] = []) => {
      const { version } = (await (await call('/api/mcp-access', 'GET', undefined, cookie)).json()) as {
        version: string
      }
      const result = await call('/api/mcp-access', 'POST', { action, grants, version }, cookie)
      expect(result.status).toBe(200)
      return (await result.json()) as { token?: string }
    }
    await change('grant', ['list_team'])
    const { token } = await change('issue')
    const team = () =>
      call(
        '/mcp',
        'POST',
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_team' } },
        undefined,
        { Authorization: 'Bearer ' + token },
      )
    expect(await (await team()).text()).toContain('"result"')
    await change('grant', ['list_contacts'])
    expect(await (await team()).text()).toContain('Tool unavailable')
    await change('grant', [])
    expect((await team()).status).toBe(401)
  })

  it('verifies relay signatures and MIME bodies and deduplicates accepted messages', async () => {
    const login = await call('/api/login', 'POST', { token: adminToken })
    const admin = session(login)
    const initial = (await login.json()) as Snapshot
    const recipient = initial.workspace.members.find((member) => member.id === initial.memberId)!.email
    const raw = new TextEncoder().encode(
      'Subject: Hello\r\nContent-Type: text/plain\r\n\r\nMessage for the administrator.',
    ).buffer
    const metadata = encodeMetadata({
      sender: 'sender@example.com',
      recipient,
      subject: 'Hello',
      contentType: 'text/plain',
      transferEncoding: '',
    })
    const hash = await hashEmail(raw)
    const relay = async (timestamp: string, body: ArrayBuffer, secret = emailSecret) =>
      runtime.dispatchFetch(`${origin}/api/inbound`, {
        method: 'POST',
        body,
        headers: {
          [emailHeaders.timestamp]: timestamp,
          [emailHeaders.metadata]: metadata,
          [emailHeaders.hash]: hash,
          [emailHeaders.signature]: await signEmail(secret, timestamp, metadata, hash),
        },
      })
    const timestamp = String(Date.now())
    expect((await relay(timestamp, raw, adminToken)).status).toBe(401)
    expect((await relay(timestamp, new ArrayBuffer(0))).status).toBe(401)
    expect((await relay(String(Date.now() - 6 * 60_000), raw)).status).toBe(401)
    expect((await relay(timestamp, raw)).status).toBe(204)
    expect((await relay(timestamp, raw)).status).toBe(204)
    const workspace = (await (
      await call('/api/mail', 'GET', undefined, admin)
    ).json()) as Snapshot['workspace']
    expect(workspace.messages).toHaveLength(1)
    expect(workspace.messages[0].body).toBe('Message for the administrator.')
    const original = await call(`/api/files/${workspace.messages[0].fileIds[0]}`, 'GET', undefined, admin)
    expect(await original.arrayBuffer()).toEqual(raw)
    expect(
      (await call('/api/mail', 'POST', { id: workspace.messages[0].id, read: true }, admin)).status,
    ).toBe(200)
    expect(await (await call('/api/mail?folder=unread', 'GET', undefined, admin)).json()).toMatchObject({
      messages: [],
      unread: 0,
    })
    expect(
      await (await call('/api/mail?search=administrator', 'GET', undefined, admin)).json(),
    ).toMatchObject({ messages: [{ read: true }] })
  })
  it('runs the Cloudflare scheduled handler and checks consent again before dispatch', async () => {
    const login = await call('/api/login', 'POST', { token: adminToken })
    const cookie = session(login)
    const data = (await login.json()) as Snapshot
    data.workspace.rules.push({
      id: 'welcome',
      name: 'Welcome',
      trigger: 'contact.created',
      stageId: '',
      channel: 'email',
      provider: 'cloudflare',
      subject: 'Welcome',
      body: 'Hello {{name}}',
      enabled: true,
      delayMinutes: 0,
    })
    data.workspace.contacts.push({
      id: 'opted-out',
      name: 'Pilot',
      email: 'pilot@example.org',
      company: '',
      phone: '',
      smsConsent: false,
      emailConsent: true,
      notes: '',
    })
    const saved = await call('/api/workspace', 'PUT', data, cookie)
    expect(saved.status).toBe(200)
    const revised = (await saved.json()) as Snapshot
    revised.workspace.contacts.find((c) => c.id === 'opted-out')!.emailConsent = false
    expect((await call('/api/workspace', 'PUT', revised, cookie)).status).toBe(200)
    const outbox = async () => (await call('/api/outbox', 'GET', undefined, cookie)).json()
    expect(await outbox()).toMatchObject({ items: [{ status: 'queued' }] })
    const worker = await runtime.getWorker()
    await worker.scheduled({ cron: '* * * * *' })
    expect(await outbox()).toMatchObject({ items: [{ status: 'skipped' }] })
  })
  it('reads an accepted workflow text from the unified D1 mailbox', async () => {
    const cookie = session(await call('/api/login', 'POST', { token: adminToken }))
    const db = await runtime.getD1Database('DB')
    await db
      .prepare(
        `
      INSERT INTO automation_outbox (
        id,event_id,rule_id,rule_name,contact_id,channel,provider,recipient,subject,body,
        status,due_at,created_at,updated_at
      ) VALUES ('text','fixture','rule','Reminder','pilot','sms','textlink','+15550001234','',
        'Details enclosed','accepted',0,0,1700000000123)
    `,
      )
      .run()
    try {
      const response = await call(
        '/api/mail?folder=messages&channel=sms&search=details',
        'GET',
        undefined,
        cookie,
      )
      expect(await response.json()).toMatchObject({
        messages: [
          {
            id: 'workflow:text',
            provider: 'textlink',
            direction: 'sent',
            channel: 'sms',
            createdAt: new Date(1700000000123).toISOString(),
          },
        ],
        unread: 0,
        next: null,
      })
    } finally {
      await db.prepare("DELETE FROM automation_outbox WHERE id='text'").run()
    }
  })
  it('preserves a self-edited admin login and resets reassigned addresses and replaced logins', async () => {
    const login = (body: object) => call('/api/login', 'POST', body)
    const primary = await login({ token: adminToken })
    const owner = session(primary)
    const data = (await primary.json()) as Snapshot
    const invite = async (memberId: string) => {
      const response = await call('/api/invites', 'POST', { memberId }, owner)
      expect(response.status).toBe(201)
      return ((await response.json()) as { token: string }).token
    }
    const active = (cookie: string) => call('/api/workspace', 'GET', undefined, cookie)
    for (const id of ['invited-admin', 'coworker']) {
      data.workspace.members.push({
        id,
        active: true,
        role: id === 'invited-admin' ? 'admin' : 'member',
        access: ['Overview'],
        quotaGB: 1,
        name: id,
        email: id + '@example.com',
      })
    }
    expect((await call('/api/workspace', 'PUT', data, owner)).status).toBe(200)
    const passphrase = 'synthetic test passphrase'
    const token = await invite('invited-admin')
    expect((await login({ token })).status).toBe(400)
    const first = await login({ token, passphrase })
    const admin = session(first)
    const oldLogin = { email: 'invited-admin@example.com', passphrase }
    const otherDevice = session(await login(oldLogin))
    const coworker = session(await login({ token: await invite('coworker'), passphrase }))
    const stale = await invite('coworker')
    const edit = (await first.json()) as Snapshot
    const newLogin = { email: 'new-admin@example.com', passphrase }
    edit.workspace.members.find((m) => m.id === edit.memberId)!.email = newLogin.email.toUpperCase()
    edit.workspace.members.find((m) => m.id === 'coworker')!.email = 'new-coworker@example.com'
    expect((await call('/api/workspace', 'PUT', edit, admin)).status).toBe(200)
    expect((await active(admin)).status).toBe(200)
    expect((await active(otherDevice)).status).toBe(401)
    expect((await active(coworker)).status).toBe(401)
    expect((await login({ token: stale, passphrase })).status).toBe(401)
    expect((await login({ email: 'new-coworker@example.com', passphrase })).status).toBe(401)
    expect((await login(oldLogin)).status).toBe(401)
    const signedIn = session(await login(newLogin))

    const replacement = await invite('invited-admin')
    expect((await active(admin)).status).toBe(200)
    const changed = 'replacement passphrase'
    const renewed = session(await login({ token: replacement, passphrase: changed }))
    expect((await active(admin)).status).toBe(401)
    expect((await active(signedIn)).status).toBe(401)
    expect((await active(renewed)).status).toBe(200)
    expect((await login(newLogin)).status).toBe(401)
    expect((await login({ email: newLogin.email, passphrase: changed })).status).toBe(200)
  }, 20_000)
})

it('streams resumable parts and registers a legacy object in local R2 and D1', async () => {
  const cookie = session(await call('/api/login', 'POST', { token: adminToken }))
  const size = 8 * 1024 ** 2 + 4
  const created = await call(
    '/api/files/uploads',
    'POST',
    { name: 'movie.mp4', type: 'video/mp4', size, shared: false },
    cookie,
  )
  expect(created.status).toBe(201)
  const { id, partSize } = (await created.json()) as { id: string; partSize: number }
  const prefix = '/api/files/uploads/' + id
  const put = (part: number, body: Uint8Array) =>
    runtime.dispatchFetch(origin + prefix + '/' + part, { method: 'PUT', body, headers: { Cookie: cookie } })
  expect((await put(1, new Uint8Array(partSize).fill(1))).status).toBe(200)
  expect(await (await call(prefix, 'GET', undefined, cookie)).json()).toMatchObject({ nextPart: 2 })
  expect((await put(2, new Uint8Array([2, 3, 4, 5]))).status).toBe(200)
  expect((await call(prefix + '/complete', 'POST', {}, cookie)).status).toBe(200)
  const tail = await call('/api/files/' + id, 'GET', undefined, cookie, { Range: 'bytes=-5' })
  expect([...new Uint8Array(await tail.arrayBuffer())]).toEqual([1, 2, 3, 4, 5])
  const bucket = await runtime.getR2Bucket('FILES')
  await bucket.put('f/fixture', 'hello')
  const body = {
    ownerId: 'administrator',
    space: 'private',
    dryRun: false,
    files: [
      {
        key: 'f/fixture',
        size: 5,
        type: 'video/mp4',
        name: 'original.mp4',
        createdAt: '2026-01-01T00:00:00Z',
        folder: ['Originals'],
      },
    ],
  }
  const response = await call('/api/files/adopt', 'POST', body, cookie)
  expect(response.status).toBe(200)
  const registered = (await response.json()) as { files: { id: string }[] }
  expect(await (await call('/api/files/adopt', 'POST', body, cookie)).json()).toMatchObject({ skipped: 1 })
  const path = '/api/files/' + registered.files[0].id
  expect(await (await call(path, 'GET', undefined, cookie, { Range: 'bytes=1-3' })).text()).toBe('ell')
  expect(await bucket.head('workspace/' + registered.files[0].id)).toBeNull()
  await bucket.put('f/fixture', 'world')
  expect((await call(path, 'GET', undefined, cookie)).status).toBe(409)
}, 30000)
