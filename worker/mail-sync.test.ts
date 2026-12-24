import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyWorkspace, type Member } from '../src/model'
import { digest, HttpError, newToken } from './http'
import { mailMigrations, testDatabase } from './mail-fixture'
import { mailSyncCallback, mailSyncRoute, syncMailAccounts, type MailSyncEnv } from './mail-sync'
import { mailboxRoute } from './mailbox'
import type { AuthContext } from './platform'

// Fixtures only. Every provider response is invented here and fetch never leaves the process.
const origin = 'https://crm.example.org'
const path = origin + '/api/mail-sync'
const minute = 60_000
const members: Member[] = ['ana', 'ben', 'cy'].map((id) => ({
  id,
  name: id,
  email: id + '@example.org',
  active: true,
  quotaGB: 1,
  access: id === 'cy' ? [] : ['Inbox'],
  role: 'member',
}))
const sessions = members.map(() => newToken())
const googleScope = 'https://www.googleapis.com/auth/gmail.modify'

type Mail = { raw: string; labels: string[]; at: number }
const schema = mailMigrations
  .map((file) => readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'))
  .join('\n;\n')
let db: DatabaseSync
let env: MailSyncEnv
let blobs: Map<string, Uint8Array>
let auths: AuthContext[]
let requests: { url: URL; method: string; body: string }[]
let gmail: Map<string, Mail>
let history: Record<string, unknown>[]
let historyId: number
let outlook: Map<string, Mail & { folder: 'inbox' | 'sentitems'; read: boolean; flag: string }>
let deltas: Record<string, unknown>[]
let override: ((url: URL, method: string) => Response | undefined) | undefined

const eml = (id: string, extra = '', from = 'Pat <pat@client.example>', to = 'ana.personal@gmail.com') =>
  `From: ${from}\r\nTo: ${to}\r\nSubject: Subject ${id}\r\nMessage-ID: <${id}@client.example>\r\n${extra}Content-Type: text/plain\r\n\r\nBody ${id}\r\n`
const count = (table: string) => Number(db.prepare('SELECT count(*) AS n FROM ' + table).get()!.n)
const mailbox = (member = 'ana') =>
  db
    .prepare('SELECT id,sent,is_read,folder,message FROM mailbox WHERE member_id=? ORDER BY position')
    .all(member)
    .map((row) => ({ ...row, message: JSON.parse(String(row.message)) })) as {
    id: string
    sent: number
    is_read: number
    folder: string
    message: Record<string, unknown>
  }[]
const writes = () => requests.filter((r) => r.url.pathname.endsWith('/modify') || r.method === 'PATCH')

function provider(url: URL, method: string, body: string): Response {
  const { pathname } = url
  if (url.href === 'https://oauth2.googleapis.com/token')
    return Response.json({
      access_token: 'google-access',
      expires_in: 3600,
      scope: googleScope,
      ...(body.includes('authorization_code') ? { refresh_token: 'google-refresh' } : {}),
    })
  if (url.hostname === 'login.microsoftonline.com')
    return Response.json({
      access_token: 'ms-access',
      refresh_token: 'ms-refresh',
      expires_in: 3600,
      scope: 'User.Read Mail.ReadWrite',
    })
  if (url.href === 'https://oauth2.googleapis.com/revoke') return new Response('{}')
  if (url.hostname === 'gmail.googleapis.com') {
    const rest = pathname.replace('/gmail/v1/users/me/', '')
    if (rest === 'profile')
      return Response.json({ emailAddress: 'ana.personal@gmail.com', historyId: String(historyId) })
    if (rest === 'messages')
      return Response.json({ messages: [...gmail.keys()].map((id) => ({ id, threadId: id })) })
    if (rest === 'history') {
      const start = Number(url.searchParams.get('startHistoryId'))
      return Response.json({
        history: history.filter((h) => Number(h.id) > start),
        historyId: String(historyId),
      })
    }
    const [, id, action] = rest.split('/')
    const mail = gmail.get(id)
    if (!mail) return new Response('{}', { status: 404 })
    if (action === 'modify') {
      const { addLabelIds, removeLabelIds } = JSON.parse(body)
      mail.labels = [...mail.labels.filter((l) => !removeLabelIds.includes(l)), ...addLabelIds]
      // Gmail reports our own change back in history.
      for (const [key, labelIds] of [
        ['labelsAdded', addLabelIds],
        ['labelsRemoved', removeLabelIds],
      ])
        if (labelIds.length) history.push({ id: String(++historyId), [key]: [{ message: { id }, labelIds }] })
      return Response.json({ id })
    }
    return Response.json({
      id,
      labelIds: mail.labels,
      internalDate: String(mail.at),
      ...(url.searchParams.get('format') === 'raw'
        ? { raw: Buffer.from(mail.raw).toString('base64url') }
        : {}),
    })
  }
  if (url.hostname === 'graph.microsoft.com') {
    const rest = pathname.replace('/v1.0/me', '')
    if (rest === '') return Response.json({ mail: 'Ana@Outlook.example' })
    if (rest === '/mailFolders/sentitems') return Response.json({ id: 'folder-sentitems' })
    const delta = rest.match(/^\/mailFolders\/(\w+)\/messages\/delta$/)
    if (delta) {
      const link = `https://graph.microsoft.com/v1.0/me/mailFolders/${delta[1]}/messages/delta?$deltatoken=next`
      const value = url.searchParams.has('$deltatoken')
        ? delta[1] === 'inbox'
          ? deltas.splice(0)
          : []
        : [...outlook]
            .filter(([, m]) => m.folder === delta[1])
            .map(([id, m]) => ({
              id,
              receivedDateTime: new Date(m.at).toISOString(),
              isRead: m.read,
              isDraft: false,
              flag: { flagStatus: m.flag },
            }))
      return Response.json({ value, '@odata.deltaLink': link })
    }
    const id = decodeURIComponent(rest.split('/')[2])
    const mail = outlook.get(id)
    if (!mail) return new Response('{}', { status: 404 })
    if (method === 'PATCH') {
      const change = JSON.parse(body)
      if ('isRead' in change) mail.read = change.isRead
      if (change.flag) mail.flag = change.flag.flagStatus
      return Response.json({ id })
    }
    if (rest.endsWith('/$value')) return new Response(mail.raw)
    return Response.json({
      id,
      receivedDateTime: new Date(mail.at).toISOString(),
      isRead: mail.read,
      isDraft: false,
      flag: { flagStatus: mail.flag },
      parentFolderId: 'folder-' + mail.folder,
    })
  }
  throw new Error('Unexpected request to ' + url.origin + url.pathname)
}

const post = (
  who: number,
  body: unknown,
  handler: typeof mailSyncRoute | typeof mailboxRoute = mailSyncRoute,
) =>
  handler(
    new Request(handler === mailSyncRoute ? path : origin + '/api/mail', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    env,
    auths[who],
  )
const get = async (who = 0) =>
  (await mailSyncRoute(new Request(path), env, auths[who])).json() as Promise<{
    configured: Record<string, boolean>
    accounts: Record<string, unknown>[]
  }>
async function begin(name: 'google' | 'microsoft' = 'google', who = 0) {
  const response = await post(who, { action: 'connect', provider: name })
  const url = new URL(((await response.json()) as { url: string }).url)
  const cookie = response.headers.get('set-cookie')!.split(';')[0]
  return {
    url,
    finish: (options: { cookie?: string; query?: string } = {}) =>
      mailSyncCallback(
        new Request(`${path}/callback?state=${url.searchParams.get('state')}&${options.query ?? 'code=ok'}`, {
          headers: { Cookie: options.cookie ?? cookie },
        }),
        env,
      ),
  }
}
async function connect(name: 'google' | 'microsoft' = 'google', who = 0) {
  const response = await (await begin(name, who)).finish()
  expect(response.headers.get('location')).toBe(origin + '/?mailsync=connected#Inbox')
}
async function tick() {
  // Everything is due, in the order it would have come up.
  db.exec('UPDATE mail_sync_accounts SET next_sync=next_sync-1000000000')
  await syncMailAccounts(env)
}
function setMembers(change: (rows: Member[]) => Member[]) {
  db.prepare('UPDATE workspace_state SET document=?,revision=revision+1').run(
    JSON.stringify({ ...emptyWorkspace(), members: change(structuredClone(members)) }),
  )
}

describe('mail sync', () => {
  beforeEach(async () => {
    db = new DatabaseSync(':memory:')
    db.exec(schema)
    const workspace = { ...emptyWorkspace(), members }
    const now = new Date().toISOString()
    db.prepare('INSERT INTO workspace_state VALUES(1,?,1,?,?)').run(JSON.stringify(workspace), 'fixture', now)
    auths = []
    for (const [i, member] of members.entries()) {
      const sessionHash = await digest(sessions[i])
      db.prepare(
        'INSERT INTO member_sessions(token_hash,member_id,member_email,created_at,expires_at) VALUES(?,?,?,?,?)',
      ).run(sessionHash, member.id, member.email, now, new Date(Date.now() + 60 * minute).toISOString())
      auths.push({ member, sessionHash, state: { workspace, revision: 1 } })
    }
    blobs = new Map()
    env = {
      DB: testDatabase(db),
      FILES: {
        put: async (key: string, value: ArrayBuffer) => void blobs.set(key, new Uint8Array(value.slice(0))),
        get: async (key: string) => {
          const value = blobs.get(key)
          return value ? new Response(value.slice()) : null
        },
        delete: async (key: string) => void blobs.delete(key),
      },
      PUBLIC_URL: origin,
      CREDENTIALS_KEY: newToken(),
      MAIL_GOOGLE_CLIENT_ID: 'google-client',
      MAIL_GOOGLE_CLIENT_SECRET: 'google-secret',
      MAIL_MICROSOFT_CLIENT_ID: 'ms-client',
      MAIL_MICROSOFT_CLIENT_SECRET: 'ms-secret',
    } as unknown as MailSyncEnv
    const at = Date.now() - 60 * minute
    gmail = new Map([
      ['in1', { raw: eml('in1'), labels: ['INBOX', 'UNREAD'], at }],
      ['in2', { raw: eml('in2'), labels: ['INBOX', 'STARRED'], at: at + 1000 }],
      [
        'out1',
        {
          raw: eml(
            'out1',
            'Cc: lee@client.example\r\nBcc: quiet@client.example\r\n',
            'ana.personal@gmail.com',
            'Pat <pat@client.example>',
          ),
          labels: ['SENT'],
          at: at + 2000,
        },
      ],
    ])
    history = []
    historyId = 100
    outlook = new Map([
      ['o1', { raw: eml('o1'), labels: [], at, folder: 'inbox', read: false, flag: 'notFlagged' }],
      ['o2', { raw: eml('o2'), labels: [], at, folder: 'sentitems', read: true, flag: 'flagged' }],
    ])
    deltas = []
    requests = []
    override = undefined
    vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
      const url = new URL(input)
      const method = init.method ?? 'GET'
      const body = String(init.body ?? '')
      requests.push({ url, method, body })
      return override?.(url, method) ?? provider(url, method, body)
    })
  })
  afterEach(() => {
    // Sync may only read mail and change flags.
    for (const { url } of requests)
      expect(url.pathname).not.toMatch(/send|draft|trash|delete|move|reply|forward/i)
    db.close()
    vi.unstubAllGlobals()
  })

  it('binds OAuth to the browser, member, session and PKCE, and seals the grant', async () => {
    const attempt = await begin()
    expect(attempt.url.searchParams.get('redirect_uri')).toBe(path + '/callback')
    expect(attempt.url.searchParams.get('scope')).toBe(googleScope)
    expect(attempt.url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(attempt.url.href).not.toContain('google-secret')
    expect(
      (await attempt.finish({ cookie: 'em_mail_sync=' + newToken() })).headers.get('location'),
    ).toContain('failed')
    expect((await attempt.finish()).headers.get('location')).toContain('connected')
    expect((await attempt.finish()).headers.get('location')).toContain('failed')
    expect(count('mail_sync_accounts')).toBe(1)
    expect(JSON.stringify(db.prepare('SELECT * FROM mail_sync_accounts').all())).not.toMatch(
      /google-(refresh|access)/,
    )
    expect(JSON.stringify(await get())).not.toMatch(/ciphertext|google-/)
    expect((await get(1)).accounts).toEqual([])
    await expect(get(2)).rejects.toMatchObject({ status: 403 })
    await expect(post(1, { action: 'disconnect', provider: 'google' })).rejects.toMatchObject({ status: 404 })
  })

  it('rejects a revoked session, a denied consent and missing mail permission', async () => {
    const denied = await begin()
    expect((await denied.finish({ query: 'error=access_denied' })).headers.get('location')).toContain(
      'failed',
    )
    const partial = await begin()
    override = (url) =>
      url.pathname === '/token'
        ? Response.json({ access_token: 'a', refresh_token: 'b', expires_in: 3600, scope: 'openid' })
        : undefined
    expect((await partial.finish()).headers.get('location')).toContain('failed')
    override = undefined
    const revoked = await begin()
    db.exec("UPDATE member_sessions SET revoked_at='now'")
    expect((await revoked.finish()).headers.get('location')).toContain('failed')
    expect(count('mail_sync_accounts')).toBe(0)
  })

  it('imports Gmail Inbox and Sent once, privately, with no workflow or workspace activity', async () => {
    const before = db.prepare('SELECT revision,last_write FROM workspace_state').get()
    await connect()
    await tick()
    await tick()
    const rows = mailbox()
    expect(rows).toHaveLength(3)
    expect(rows.find((r) => r.message.subject === 'Subject in1')).toMatchObject({
      sent: 0,
      is_read: 0,
      folder: 'inbox',
    })
    expect(rows.find((r) => r.message.subject === 'Subject in2')!.message).toMatchObject({
      flagged: true,
      from: 'pat@client.example',
      provider: 'google',
      sourceFolders: ['Gmail · ana.personal@gmail.com'],
    })
    expect(rows.find((r) => r.sent)!.message).toMatchObject({
      direction: 'sent',
      from: 'ana.personal@gmail.com',
      to: 'pat@client.example',
      cc: ['lee@client.example'],
      bcc: ['quiet@client.example'],
    })
    expect(mailbox('ben')).toEqual([])
    expect(db.prepare('SELECT revision,last_write FROM workspace_state').get()).toEqual(before)
    for (const table of ['automation_outbox', 'inbox_mail_deliveries', 'file_cleanup'])
      expect(count(table)).toBe(0)
    expect(db.prepare('SELECT DISTINCT owner_id,drive_shared FROM workspace_files').all()).toEqual([
      { owner_id: 'ana', drive_shared: null },
    ])
    expect(blobs.size).toBe(3)
    expect(writes()).toEqual([])
    expect((await get()).accounts[0]).toMatchObject({ status: 'active', error: null, waiting: 0, skipped: 0 })
    const list = await mailboxRoute(new Request(origin + '/api/mail?folder=all&channel=all'), env, auths[1])
    expect(await list.json()).toMatchObject({ messages: [], unread: 0 })
  })

  it('syncs read and star both ways without echoing', async () => {
    await connect()
    await tick()
    const row = mailbox().find((r) => r.message.subject === 'Subject in1')!
    await post(0, { id: row.id, read: true }, mailboxRoute)
    await post(0, { id: row.id, flagged: true }, mailboxRoute)
    await tick()
    expect(gmail.get('in1')!.labels.sort()).toEqual(['INBOX', 'STARRED'])
    expect(writes()).toHaveLength(1)
    // Gmail echoes the change through history. Nothing is pushed or flipped again.
    await tick()
    await tick()
    expect(writes()).toHaveLength(1)
    expect(mailbox().find((r) => r.id === row.id)).toMatchObject({ is_read: 1, message: { flagged: true } })
    history.push(
      { id: String(++historyId), labelsAdded: [{ message: { id: 'in1' }, labelIds: ['UNREAD'] }] },
      { id: String(++historyId), labelsRemoved: [{ message: { id: 'in1' }, labelIds: ['STARRED'] }] },
    )
    await tick()
    expect(mailbox().find((r) => r.id === row.id)).toMatchObject({ is_read: 0, message: { flagged: false } })
    expect(writes()).toHaveLength(1)
  })

  it('syncs Outlook folders, flags and changes with immutable IDs', async () => {
    await connect('microsoft')
    await tick()
    expect(mailbox()).toHaveLength(2)
    expect(mailbox().find((r) => r.sent)!.message).toMatchObject({ subject: 'Subject o2', flagged: true })
    const row = mailbox().find((r) => !r.sent)!
    expect(row.is_read).toBe(0)
    deltas.push(
      { id: 'o1', isRead: true },
      { id: 'unknown', isRead: true },
      { id: 'o2', '@removed': { reason: 'deleted' } },
    )
    await tick()
    expect(mailbox()).toHaveLength(2)
    expect(mailbox().find((r) => r.id === row.id)!.is_read).toBe(1)
    await post(0, { id: row.id, flagged: true }, mailboxRoute)
    await tick()
    expect(outlook.get('o1')!.flag).toBe('flagged')
    expect(writes().map((r) => JSON.parse(r.body))).toEqual([{ flag: { flagStatus: 'flagged' } }])
  })

  it('links mail that normal routing already delivered instead of adding a copy', async () => {
    const native = 'native-message'
    const at = new Date(Date.now() - 59 * minute).toISOString()
    db.prepare(
      'INSERT INTO workspace_files(id,owner_id,name,media_type,size,created_at) VALUES(?,?,?,?,?,?)',
    ).run(native, 'ana', 'original-message.eml', 'message/rfc822', 10, at)
    blobs.set('workspace/' + native, new TextEncoder().encode('Received: by relay\r\n' + eml('in2')))
    db.prepare('INSERT INTO mailbox(id,member_id,sent,is_read,message) VALUES(?,?,0,0,?)').run(
      native,
      'ana',
      JSON.stringify({ id: native, subject: 'Subject in2', createdAt: at, fileIds: [native] }),
    )
    await connect()
    await tick()
    expect(mailbox()).toHaveLength(3)
    // Read and starred in Gmail carries over to the delivered copy.
    expect(mailbox().find((r) => r.id === native)).toMatchObject({ is_read: 1, message: { flagged: true } })
    expect(writes()).toEqual([])
  })

  it('does not repeat mail the CRM sent through the same Gmail account', async () => {
    db.prepare(
      "INSERT INTO inbox_mail_deliveries(member_id,request_id,message_id,payload_hash,status,created_at,provider_id) VALUES('ana','r','sent-here','h','accepted',1,'out1')",
    ).run()
    db.prepare("INSERT INTO mailbox(id,member_id,sent,is_read,message) VALUES('sent-here','ana',1,1,?)").run(
      JSON.stringify({ id: 'sent-here', subject: 'Subject out1', fileIds: [] }),
    )
    await connect()
    await tick()
    expect(
      mailbox()
        .filter((r) => r.sent)
        .map((r) => r.id),
    ).toEqual(['sent-here'])
  })

  it('keeps one copy across two connected accounts but separates members', async () => {
    outlook.set('dup', {
      raw: eml('in1'),
      labels: [],
      at: Date.now() - 50 * minute,
      folder: 'inbox',
      read: false,
      flag: 'notFlagged',
    })
    await connect()
    await connect('microsoft')
    await connect('google', 1)
    await tick()
    await tick()
    expect(mailbox().filter((r) => r.message.subject === 'Subject in1')).toHaveLength(1)
    expect(mailbox('ben')).toHaveLength(3)
    const ids = new Set(mailbox().map((r) => r.id))
    expect(mailbox('ben').some((r) => ids.has(r.id))).toBe(false)
  })

  it('recovers from an expired Gmail position without duplicates or resurrecting deleted mail', async () => {
    await connect()
    await tick()
    const gone = mailbox().find((r) => r.message.subject === 'Subject in1')!
    await post(0, { id: gone.id, move: 'trash' }, mailboxRoute)
    // Same effect as Delete forever, which reads batch metadata this fixture does not provide.
    db.prepare('DELETE FROM workspace_files WHERE id=?').run(gone.id)
    db.prepare('DELETE FROM mailbox WHERE id=?').run(gone.id)
    gmail.get('in2')!.labels = ['INBOX', 'UNREAD']
    override = (url) => (url.pathname.endsWith('/history') ? new Response('{}', { status: 404 }) : undefined)
    await tick()
    expect((await get()).accounts[0]).toMatchObject({
      status: 'active',
      error: expect.stringContaining('position'),
    })
    override = undefined
    await tick()
    await tick()
    expect(mailbox()).toHaveLength(2)
    expect(mailbox().find((r) => r.message.subject === 'Subject in2')).toMatchObject({
      is_read: 0,
      message: { flagged: false },
    })
    expect(gmail.get('in1')!.labels).toEqual(['INBOX', 'UNREAD'])
  })

  it('bounds a run and leaves drafts, spam, new arrivals and oversized mail out', async () => {
    const at = Date.now() - 30 * minute
    gmail = new Map(
      Array.from({ length: 20 }, (_, i) => ['m' + i, { raw: eml('m' + i), labels: ['INBOX'], at }]),
    )
    gmail.set('spam', { raw: eml('spam'), labels: ['SPAM'], at })
    gmail.set('unsent', { raw: eml('draft'), labels: ['DRAFT', 'SENT'], at })
    gmail.set('new', { raw: eml('new'), labels: ['INBOX'], at: Date.now() })
    await connect()
    await tick()
    expect(mailbox()).toHaveLength(12)
    override = (url) =>
      url.pathname.endsWith('/m19')
        ? new Response('{}', { headers: { 'Content-Length': '99999999' } })
        : undefined
    await tick()
    await tick()
    expect(mailbox()).toHaveLength(19)
    expect((await get()).accounts[0]).toMatchObject({ waiting: 1, skipped: 1 })
  })

  it('stops at the storage quota and keeps the mail waiting', async () => {
    setMembers((rows) => rows.map((m) => ({ ...m, quotaGB: 0.0000001 })))
    await connect()
    await tick()
    expect(mailbox()).toEqual([])
    expect(blobs.size).toBe(0)
    expect((await get()).accounts[0]).toMatchObject({
      waiting: 3,
      error: expect.stringContaining('storage is full'),
    })
  })

  it('renews access, backs off when limited and asks to reconnect after revocation', async () => {
    await connect()
    let limited = true
    override = (url) =>
      limited && url.pathname.endsWith('/profile')
        ? new Response('{}', { status: 429, headers: { 'Retry-After': '900' } })
        : undefined
    await tick()
    const { next_sync: next } = db.prepare('SELECT next_sync FROM mail_sync_accounts').get()!
    expect(Number(next)).toBeGreaterThan(Date.now() + 14 * minute)
    await syncMailAccounts(env)
    expect(mailbox()).toEqual([])
    limited = false
    await tick()
    expect(mailbox()).toHaveLength(3)
    // Any 401 forces a renewal. A dead refresh token ends in a reconnect request.
    override = (url) =>
      url.pathname === '/token'
        ? Response.json({ error: 'invalid_grant' }, { status: 400 })
        : url.hostname === 'gmail.googleapis.com'
          ? new Response('{}', { status: 401 })
          : undefined
    await tick()
    expect((await get()).accounts[0]).toMatchObject({ status: 'reconnect' })
    requests = []
    await tick()
    expect(requests).toEqual([])
    override = undefined
    await connect()
    await tick()
    expect(mailbox()).toHaveLength(3)
  })

  it('drops the grant when a member loses Inbox, is suspended or changes address', async () => {
    const changes: ((m: Member) => Member)[] = [
      (m) => ({ ...m, access: [] }),
      (m) => ({ ...m, active: false }),
      (m) => ({ ...m, email: 'renamed@example.org' }),
    ]
    for (const change of changes) {
      setMembers((rows) => rows)
      await connect()
      requests = []
      setMembers((rows) => rows.map((m) => (m.id === 'ana' ? change(m) : m)))
      await tick()
      expect(count('mail_sync_accounts WHERE ciphertext IS NOT NULL')).toBe(0)
      expect(requests.map((r) => r.url.pathname)).toEqual(['/revoke'])
    }
    expect(mailbox()).toEqual([])
  })

  it('stores nothing when access or the connection ends while mail downloads', async () => {
    await connect()
    override = (url) => {
      if (url.searchParams.get('format') === 'raw')
        setMembers((rows) => rows.map((m) => ({ ...m, access: [] })))
      return undefined
    }
    await tick()
    expect(mailbox()).toEqual([])
    setMembers((rows) => rows)
    override = (url) => {
      if (url.searchParams.get('format') === 'raw')
        db.exec('UPDATE mail_sync_accounts SET ciphertext=NULL,lease=NULL')
      return undefined
    }
    await tick()
    expect(mailbox()).toEqual([])
    expect(count('workspace_files')).toBe(0)
  })

  it('disconnects locally, revokes Google and does not import again after reconnecting', async () => {
    await connect()
    await tick()
    expect(await (await post(0, { action: 'disconnect', provider: 'google' })).json()).toEqual({
      revoked: true,
    })
    expect(requests.at(-1)!.url.pathname).toBe('/revoke')
    expect((await get()).accounts).toEqual([])
    expect(mailbox()).toHaveLength(3)
    await connect()
    await tick()
    await tick()
    expect(mailbox()).toHaveLength(3)
  })

  it('stays off without configuration, HTTPS or the migration', async () => {
    delete env.MAIL_GOOGLE_CLIENT_ID
    expect((await get()).configured).toEqual({ google: false, microsoft: true })
    await expect(begin()).rejects.toBeInstanceOf(HttpError)
    env.PUBLIC_URL = 'https://other.example.org'
    expect((await get()).configured).toEqual({ google: false, microsoft: false })
    await expect(mailSyncCallback(new Request(path + '/callback'), env)).rejects.toMatchObject({
      status: 404,
    })
    for (const table of ['accounts', 'requests', 'messages']) db.exec('DROP TABLE mail_sync_' + table)
    await expect(syncMailAccounts(env)).resolves.toBeUndefined()
    await expect(get()).rejects.toMatchObject({ status: 503 })
    expect(requests).toEqual([])
  })
})
