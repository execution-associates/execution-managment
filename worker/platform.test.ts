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
    external: ['cloudflare:sockets'],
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
          manifest: {
            mainModule: 'worker.js',
            modules: { 'worker.js': { type: 'esm', contents: bundled.outputFiles[0].text } },
          },
          env: {
            DB: { type: 'd1', id: 'execution-test' },
            FILES: { type: 'r2', name: 'execution-test' },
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
    const google = await invoke('tools/call', {
      name: 'integration_setup',
      arguments: { provider: 'google' },
    })
    expect(await google.text()).toContain(origin + '/api/providers/google/callback')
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
})
