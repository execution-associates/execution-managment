import { beforeEach, afterEach, it, expect, vi } from 'vitest'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Miniflare } from 'miniflare'
import runtime from './runtime'
import { localFiles, openDatabase } from '../vm/storage.mjs'
import { storeInboundEmail } from './files'
import { emptyWorkspace } from '../src/model'
const origin = 'https://crm.example.org'
const admin = {
  id: 'administrator',
  email: 'chief@example.org',
  name: 'Owner',
  role: 'admin',
  active: true,
  access: [],
  quotaGB: 1,
}
const employee = {
  ...admin,
  id: 'a',
  email: 'amy@example.org',
  name: 'Amy',
  role: 'member',
  access: ['Inbox'],
}
const config = {
  domain: 'example.org',
  aliases: ['example.com'],
  catchAll: 'info@example.org',
  routes: [{ address: 'info@example.org', receive: ['a', admin.id], send: ['a'] }],
  version: '',
}
const meta = {
  recipient: 'info@example.com',
  sender: 'sender@third.test',
  subject: 'Subject',
  contentType: 'text/plain',
  transferEncoding: '',
}
const eml =
  'From: sender@third.test\r\nTo: info@example.com\r\nDate: Wed, 1 May 2024 10:30:00 +0000\r\nSubject: Original subject\r\n\r\nContent'
const bytes = new TextEncoder().encode(eml).buffer
let env, dir, owner, staff, sqlite
const cookie = (res) => res.headers.get('set-cookie')?.split(';')[0]
function call(path, body, session = owner, headers = {}) {
  const raw = typeof body === 'string'
  return runtime.fetch(
    new Request(origin + '/api/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        origin,
        'content-type': raw ? 'message/rfc822' : 'application/json',
        cookie: session,
        ...headers,
      },
      body: raw ? body : JSON.stringify(body),
    }),
    env,
    {},
  )
}
async function ok(...args) {
  const res = await call(...args)
  const data = await res.json()
  expect(res.ok, JSON.stringify(data.error)).toBe(true)
  return data
}
async function seed(DB) {
  env.DB = DB
  const now = new Date().toISOString()
  await DB.prepare('INSERT INTO workspace_state VALUES(1,?,1,?,?)')
    .bind(JSON.stringify({ ...emptyWorkspace(), members: [admin, employee] }), 'init', now)
    .run()
  owner = cookie(await call('login', { token: env.ADMIN_TOKEN }, ''))
  expect(owner).toBeTruthy()
  const invite = await ok('invites', { memberId: 'a' })
  staff = cookie(await call('login', { token: invite.token, passphrase: 'original phrase for testing' }, ''))
  expect(staff).toBeTruthy()
}
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'mail-release-'))
  env = {
    FILES: localFiles(dir),
    ADMIN_TOKEN: crypto.randomUUID(),
    PUBLIC_URL: origin,
    INBOX_SEND_DOMAIN: 'example.org',
    RECOVERY_FROM: 'login@example.org',
    EMAIL: { send: vi.fn(async () => ({ messageId: 'sent' })) },
  }
  sqlite = openDatabase(dir)
  await seed(sqlite)
})
afterEach(() => {
  sqlite.close()
  rmSync(dir, { recursive: true, force: true })
  vi.unstubAllGlobals()
})
async function groups() {
  expect((await call('mail/routes', config, staff)).status).toBe(403)
  await ok('mail/routes', config)
  for (const target of [meta.recipient, 'unknown@example.org']) {
    const msg = target === meta.recipient ? bytes : new TextEncoder().encode(eml + '2').buffer
    await storeInboundEmail(env, { ...meta, recipient: target }, msg)
    await storeInboundEmail(env, { ...meta, recipient: target }, msg)
  }
  await expect(
    storeInboundEmail(env, { ...meta, recipient: 'outside@else.test' }, bytes),
  ).rejects.toMatchObject({ status: 404 })
  for (const session of [owner, staff]) {
    const page = await ok('mail?channel=email', undefined, session)
    expect(page.messages).toHaveLength(2)
    expect(page.unread).toBe(2)
  }
  const draft = {
    to: 'third@third.test',
    from: 'info@example.com',
    requestId: crypto.randomUUID(),
    subject: 'Test',
    body: '**hello** <script>',
    formatted: true,
  }
  expect((await call('mail/send', draft)).status).toBe(403)
  await ok('mail/send', draft, staff)
  expect(env.EMAIL.send.mock.calls.at(-1)[0]).toMatchObject({
    from: draft.from,
    html: '<div><strong>hello</strong> &lt;script&gt;</div>',
  })
  const restricted = await ok('mail/routes')
  restricted.routes[0].send = []
  await ok('mail/routes', restricted)
  expect((await call('mail/send', { ...draft, requestId: crypto.randomUUID() }, staff)).status).toBe(403)
}
it('delivers group, mirrored and catch-all addresses, prevents spoofing and deduplicates on VM', groups)
it('runs delivery, send grants and recovery against local D1', async () => {
  const mf = new Miniflare({
    enableDevRegistry: false,
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          name: 'mail',
          compatibilityDate: '2026-12-01',
          manifest: {
            mainModule: 'worker.js',
            modules: {
              'worker.js': { type: 'esm', contents: 'export default {fetch(){return new Response()}}' },
            },
          },
          env: { DB: { type: 'd1', id: 'mail' } },
        },
      },
    ],
  })
  try {
    const db = await mf.getD1Database('DB')
    for (const name of readdirSync('migrations')
      .filter((x) => x.endsWith('.sql'))
      .sort()) {
      const sql = readFileSync(join('migrations', name), 'utf8')
        .split(';')
        .filter((s) => s.trim())
      await db.batch(sql.map((s) => db.prepare(s)))
    }
    await seed(db)
    await groups()
    await magic()
  } finally {
    await mf.dispose()
  }
}, 30000)
async function magic() {
  const personal = 'personal@outside.test'
  expect((await call('mail/recovery', { action: 'address', id: 'a', personal }, staff)).status).toBe(403)
  expect(
    (await call('mail/recovery', { action: 'address', id: 'a', personal: 'copy@example.org' })).status,
  ).toBe(400)
  await ok('mail/recovery', { action: 'address', id: 'a', personal })
  for (const kind of ['signin', 'reset']) {
    await ok('recovery', { kind, action: 'request', email: employee.email }, '')
    const message = env.EMAIL.send.mock.calls.at(-1)[0]
    expect(message.to).toBe(personal)
    const code = message.text.match(/#access=\w+\.([\w-]{43})/)[1]
    const body = { kind, action: 'use', code, passphrase: 'the updated password' }
    const results = await Promise.all([call('recovery', body, ''), call('recovery', body, '')])
    expect(results.map((r) => r.status).sort()).toEqual([200, 400])
    expect((await call('workspace', undefined, staff)).status).toBe(kind === 'signin' ? 200 : 401)
  }
  expect(
    (await call('login', { email: employee.email, passphrase: 'the updated password' }, '')).status,
  ).toBe(200)
}
it('delivers single-use links to personal mail only and revokes sessions on reset', magic)
it('requires a new password before starter access, no reuse or replacement of an existing password', async () => {
  const issue = { action: 'temporary', id: 'a' }
  expect((await call('mail/recovery', issue)).status).toBe(409)
  await sqlite.prepare('DELETE FROM member_credentials WHERE member_id=?').bind('a').run()
  const { code } = await ok('mail/recovery', issue)
  expect(code).toHaveLength(8)
  const body = { kind: 'temporary', action: 'use', email: employee.email, code }
  expect((await call('recovery', body, '')).status).toBe(400)
  body.passphrase = 'new employee phrase'
  await ok('recovery', body, '')
  expect((await call('recovery', body, '')).status).toBe(400)
})
it('preserves sent dates and original bytes, suppresses import side effects and keeps folders private', async () => {
  const headers = { 'X-Mail-Member': 'a', 'X-Mail-Direction': 'sent' }
  expect((await call('mail/import', eml, staff, headers)).status).toBe(403)
  expect((await ok('mail/import', eml, owner, headers)).imported).toBe(true)
  expect((await ok('mail/import', eml, owner, headers)).imported).toBe(false)
  const [record] = (await ok('mail?channel=email&folder=sent', undefined, staff)).messages
  expect(record.createdAt).toBe('2024-05-01T10:30:00.000Z')
  expect(await (await call('files/' + record.id, undefined, staff)).text()).toBe(eml)
  expect((await call('files/' + record.id)).status).toBe(404)
  for (const move of ['archive', 'trash', 'inbox']) {
    await ok('mail', { id: record.id, move }, staff)
    const page = await ok(
      'mail?channel=email&folder=' + (move === 'inbox' ? 'messages' : move),
      undefined,
      staff,
    )
    expect(page.messages[0].id).toBe(record.id)
  }
  const action = (move) => call('mail', { id: record.id, move }, staff)
  expect((await action('purge')).status).toBe(404)
  expect((await action('trash')).status).toBe(200)
  expect((await call('mail', { id: record.id, move: 'purge' })).status).toBe(404)
  expect((await action('purge')).status).toBe(200)
  expect((await call('files/' + record.id, undefined, staff)).status).toBe(404)
  const id = crypto.randomUUID()
  await ok('mail/drafts', { id, subject: 'saved' }, staff)
  expect((await ok('mail/drafts')).drafts).toEqual([])
  expect((await ok('mail/drafts', undefined, staff)).drafts[0].subject).toBe('saved')
  expect(env.EMAIL.send).not.toHaveBeenCalled()
})
it('invalidates a pending recovery link after changing personal address and rejects expired links', async () => {
  const request = { kind: 'reset', action: 'request', email: employee.email }
  const email = async (personal) => ok('mail/recovery', { action: 'address', id: 'a', personal })
  await email('first@external.test')
  await ok('recovery', request, '')
  const use = () =>
    call(
      'recovery',
      {
        ...request,
        action: 'use',
        code: env.EMAIL.send.mock.calls.at(-1)[0].text.match(/reset\.([\w-]{43})/)[1],
        passphrase: 'expired link must fail',
      },
      '',
    )
  await email('second@external.test')
  expect((await use()).status).toBe(400)
  await ok('recovery', request, '')
  await sqlite.prepare('UPDATE recovery_grants SET expires=0').run()
  expect((await use()).status).toBe(400)
})
it('sends encrypted alerts only for the intended active device and retires gone endpoints', async () => {
  function key() {
    const { x, y, d } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({
      format: 'jwk',
    })
    return {
      pub: Buffer.concat([Buffer.of(4), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')]).toString(
        'base64url',
      ),
      d,
    }
  }
  const vapid = key()
  Object.assign(env, {
    VAPID_SUBJECT: 'mailto:admin@example.org',
    VAPID_PUBLIC_KEY: vapid.pub,
    VAPID_PRIVATE_KEY: vapid.d,
  })
  const device = {
    action: 'on',
    endpoint: 'https://web.push.apple.com/fixture',
    keys: { auth: randomBytes(16).toString('base64url'), p256dh: key().pub },
  }
  const send = vi.fn(async () => new Response(null, { status: 410 }))
  vi.stubGlobal('fetch', send)
  expect((await call('mail/device', { ...device, endpoint: 'https://example.org/test' }, staff)).status).toBe(
    400,
  )
  await ok('mail/device', device, staff)
  await storeInboundEmail(env, { ...meta, recipient: admin.email }, bytes)
  expect(send).not.toHaveBeenCalled()
  await storeInboundEmail(env, { ...meta, recipient: employee.email }, bytes)
  expect(send).toHaveBeenCalledTimes(1)
  expect(send.mock.calls[0][0]).toBe(device.endpoint)
  expect((await ok('mail/device', { action: 'status', endpoint: device.endpoint }, staff)).enabled).toBe(
    false,
  )
})
