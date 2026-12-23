import { beforeEach, afterEach, it, expect, vi } from 'vitest'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { run as importMail } from '../scripts/import-mail.mjs'
import { mkdirSync, writeFileSync, mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Miniflare } from 'miniflare'
import runtime from './runtime'
import { seal } from './credentials'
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
  const invite = await ok('invites', { memberId: 'a', manual: true })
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
const metaRow = {
  memberId: 'a',
  sourceId: 'mail-1',
  role: 'archive',
  folder: 'Archiv/東京',
  folders: ['Clients'],
  date: '2009-06-01T00:30:00+03:00',
  direction: 'received',
  read: false,
  flagged: true,
}
const historical =
  'Message-ID: <root@fixture.test>\r\nContent-Type: multipart/mixed; boundary=fixture\r\n' +
  eml +
  '\r\n--fixture\r\nContent-Type: text/plain\r\nContent-Disposition: attachment; filename="test.txt"\r\nContent-Transfer-Encoding: base64\r\n\r\naGVsbG8=\r\n--fixture--\r\n'
async function archiveTest() {
  const headers = (m) => ({ 'X-Mail-Metadata': encodeURIComponent(JSON.stringify(m)) })
  const path = 'mail/import/archive'
  const push = (m = metaRow, raw = historical, session = owner) => call(path, raw, session, headers(m))
  expect((await push(metaRow, historical, staff)).status).toBe(403)
  expect((await push({ ...metaRow, flagged: 0 })).status).toBe(400)
  expect(await (await push()).json()).toEqual({ imported: true })
  expect(await (await push()).json()).toEqual({ imported: false })
  expect((await push(metaRow, historical + '!')).status).toBe(409)
  const list = async (s) => (await ok('mail?channel=email&folder=' + s, undefined, staff)).messages
  expect((await ok('mail?folders')).folders).toEqual([])
  expect((await ok('mail?folders', undefined, staff)).folders).toContain(metaRow.folder)
  const [record] = await list('source&label=Clients')
  expect(record).toMatchObject({
    mailFolder: 'archive',
    createdAt: '2009-05-31T21:30:00.000Z',
    flagged: true,
    read: false,
  })
  expect(await (await call('files/' + record.id, undefined, staff)).text()).toBe(historical)
  expect((await list('flagged'))[0].id).toBe(record.id)
  await ok('mail', { id: record.id, flagged: false }, staff)
  expect(await list('flagged')).toEqual([])
  await ok(
    path,
    'References: <root@fixture.test>\r\nSubject: Different\r\n\r\nBody',
    owner,
    headers({ ...metaRow, sourceId: 'mail-2', role: 'drafts', direction: 'sent' }),
  )
  expect((await list('drafts'))[0].sourceRole).toBe('drafts')
  expect((await ok('mail?thread=' + record.id, undefined, staff)).messages).toHaveLength(2)
  expect((await call('mail?thread=' + record.id)).status).toBe(404)
  for (const move of ['trash', 'purge']) await ok('mail', { id: record.id, move }, staff)
  expect((await (await push()).json()).imported).toBe(false)
  expect((await call('files/' + record.id, undefined, staff)).status).toBe(404)
}
it('preserves archived labels, flags, headers and dates with private idempotent receipts', archiveTest)
it('checks available quota before staging and counts concurrent replays only once', async () => {
  const path = 'mail/import/archive'
  const headers = { 'X-Mail-Metadata': encodeURIComponent(JSON.stringify(metaRow)) }
  const push = () => call(path, historical, owner, headers)
  await sqlite
    .prepare(
      "INSERT INTO workspace_files(id,owner_id,name,media_type,size,created_at,drive_shared) VALUES('fixture','a','report','text/plain',?, ?,0)",
    )
    .bind(1024 ** 3, new Date().toISOString())
    .run()
  expect((await push()).status).toBe(413)
  await sqlite.prepare("DELETE FROM workspace_files WHERE id='fixture'").run()
  // Force both requests past the receipt check before either commits.
  const staged = []
  const ready = Promise.withResolvers()
  const put = env.FILES.put.bind(env.FILES)
  env.FILES.put = async (key, value) => {
    staged.push(key)
    if (staged.length === 2) ready.resolve()
    await ready.promise
    await put(key, value)
  }
  const results = await Promise.all([push(), push()])
  expect(new Set(staged).size).toBe(2)
  expect((await sqlite.prepare('SELECT id FROM file_cleanup').all()).results).toHaveLength(1)
  const replies = await Promise.all(results.map((r) => r.json()))
  expect(replies.map((r) => r.imported).sort()).toEqual([false, true])
  const check = await ok(path + '/check', { memberId: 'a', keys: [] })
  expect(check.used).toBe(Buffer.byteLength(historical))
  expect((await call(path + '/check', { memberId: 'a', keys: [] }, staff)).status).toBe(403)
  expect((await ok('mail?folder=archive', undefined, staff)).messages).toHaveLength(1)
  expect(env.EMAIL.send).not.toHaveBeenCalled()
})
it('rehearses a CLI dry run, interrupted transfer and replay against the VM', async () => {
  mkdirSync(join(dir, 'messages'))
  const rows = [1, 2, 3].map((n) => ({ ...metaRow, sourceId: 'uid-' + n, file: 'messages/' + n + '.eml' }))
  for (const row of rows) writeFileSync(join(dir, row.file), historical)
  const manifest = join(dir, 'manifest.jsonl')
  const save = () => writeFileSync(manifest, rows.map((r) => JSON.stringify(r)).join('\n'))
  save()
  let stop = true,
    transfers = 0
  vi.stubGlobal('fetch', async (address, options) => {
    if (address.endsWith('/archive') && ++transfers === 2 && stop) return new Response(null, { status: 503 })
    return runtime.fetch(new Request(address, options), env, {})
  })
  const run = (apply = true) =>
    importMail([origin, dir, ...(apply ? ['--apply'] : [])], { CRM_ADMIN_TOKEN: env.ADMIN_TOKEN })
  expect(await run(false)).toMatchObject({
    newMessages: 3,
    added: 0,
    newBytes: Buffer.byteLength(historical) * 3,
  })
  expect(transfers).toBe(0)
  await expect(run()).rejects.toThrow('Line 2')
  stop = false
  expect(await run()).toMatchObject({ previous: 1, added: 2 })
  expect(await run()).toMatchObject({ previous: 3, added: 0 })
  expect(transfers).toBe(4)
  expect(env.EMAIL.send).not.toHaveBeenCalled()
  rows[0].read = true
  save()
  await expect(run()).rejects.toThrow('changed after import')
  rows[0].file = 'messages/../outside.eml'
  save()
  await expect(run()).rejects.toThrow('Line 1')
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
    await archiveTest()
    await invitations()
    await magic()
  } finally {
    await mf.dispose()
  }
}, 30000)
async function invitations() {
  env.EMAIL.send.mockClear()
  const personal = 'external@outside.test'
  const invite = { memberId: 'a' }
  const address = { action: 'address', id: 'a', personal }
  expect((await call('invites', invite, staff)).status).toBe(403)
  expect((await call('invites', { memberId: admin.id })).status).toBe(404)
  expect((await call('invites', { ...invite, destination: personal })).status).toBe(409)
  expect(env.EMAIL.send).not.toHaveBeenCalled()
  const first = await ok('invites', invite)
  expect(first).toMatchObject({ delivery: 'accepted', destination: employee.email })
  expect(first.token).toBeUndefined()
  const mail = env.EMAIL.send.mock.calls[0][0]
  expect(mail).toMatchObject({ to: employee.email, from: env.RECOVERY_FROM })
  expect(mail.text).toContain(origin + '/#invite=')
  const tokenAt = (i) => env.EMAIL.send.mock.calls[i][0].text.match(/#invite=([\w-]{43})/)[1]
  const passphrase = 'another test phrase'
  await ok('mail/recovery', address)
  expect((await call('login', { token: tokenAt(0), passphrase }, '')).status).toBe(401)
  expect((await call('invites', { ...invite, destination: employee.email })).status).toBe(409)
  const second = await ok('invites', invite)
  expect(second).toMatchObject({ delivery: 'accepted', destination: personal })
  const next = await ok('invites', { ...invite, work: employee.email, destination: personal })
  expect(env.EMAIL.send).toHaveBeenCalledTimes(3)
  expect(env.EMAIL.send.mock.calls.slice(1).map(([v]) => v.to)).toEqual([personal, personal])
  expect((await call('login', { token: tokenAt(1), passphrase }, '')).status).toBe(401)
  const activity = await ok('invites')
  expect(activity.invites.find((r) => r.id === next.id).delivery).toBe('accepted')
  expect(JSON.stringify(activity)).not.toContain(tokenAt(2))
  expect((await call('login', { token: tokenAt(2), passphrase }, '')).status).toBe(200)
  expect((await call('login', { token: tokenAt(2), passphrase }, '')).status).toBe(401)
  staff = cookie(await call('login', { email: employee.email, passphrase }, ''))
}
it('emails one-time Team invitations, respects personal addresses and revokes old links', invitations)
it('uses encrypted Cloudflare settings for VM invitations independently of campaign delivery', async () => {
  env.CREDENTIALS_KEY = crypto.randomUUID()
  delete env.EMAIL
  delete env.RECOVERY_FROM
  env.AUTOMATION_SEND_ENABLED = 'false'
  const fields = {
    EMAIL_FROM: 'invites@example.org',
    CLOUDFLARE_ACCOUNT_ID: 'fixture',
    CLOUDFLARE_EMAIL_API_TOKEN: 'fixture-token',
  }
  for (const [name, value] of Object.entries(fields)) await (await seal(env, name, value)).run()
  const send = vi.fn(async () => Response.json({ success: true, result: { message_id: 'test-id' } }))
  vi.stubGlobal('fetch', send)
  const result = await ok('invites', { memberId: 'a' })
  expect(result.delivery).toBe('accepted')
  expect(result.token).toBeUndefined()
  expect(send).toHaveBeenCalledTimes(1)
  const [url, options] = send.mock.calls[0]
  expect(url).toBe('https://api.cloudflare.com/client/v4/accounts/fixture/email/sending/send')
  expect(JSON.parse(options.body)).toMatchObject({ from: fields.EMAIL_FROM, to: employee.email })
})
it('returns an admin-only fallback with a distinct outcome and never retries or switches addresses', async () => {
  const personal = 'external@outside.test'
  await ok('mail/recovery', { action: 'address', id: 'a', personal })
  const issue = () => ok('invites', { memberId: 'a' })
  env.PUBLIC_URL = 'http://crm.example.org'
  expect(await issue()).toMatchObject({ delivery: 'origin', token: expect.any(String) })
  env.PUBLIC_URL = origin
  env.RECOVERY_FROM = ''
  expect(await issue()).toMatchObject({ delivery: 'configuration', token: expect.any(String) })
  env.EMAIL_FROM = 'staff@example.org'
  expect(env.EMAIL.send).not.toHaveBeenCalled()
  env.EMAIL.send.mockRejectedValueOnce({ code: 'E_INVALID_ADDRESS', message: 'sensitive detail' })
  const failed = await issue()
  expect(failed).toMatchObject({ delivery: 'failed', destination: personal, token: expect.any(String) })
  expect(JSON.stringify(failed)).not.toContain('sensitive detail')
  env.EMAIL.send.mockResolvedValueOnce({})
  const uncertain = await issue()
  expect(uncertain.delivery).toBe('unknown')
  expect(env.EMAIL.send.mock.calls.map(([v]) => [v.from, v.to])).toEqual([
    [env.EMAIL_FROM, personal],
    [env.EMAIL_FROM, personal],
  ])
  expect(
    (await call('login', { token: uncertain.token, passphrase: 'testing fallback link' }, '')).status,
  ).toBe(200)
})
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
