import * as Fx from './effects'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyWorkspace, type Member, type Workspace } from '../src/model'
import { sendMail } from './mail'
import type { AuthContext, Env } from './platform'
import { mailMigrations, testDatabase } from './mail-fixture'

const origin = 'https://crm.example.com'

const admin: Member = {
  id: 'administrator',
  name: 'Admin',
  email: 'admin@example.com',
  role: 'admin',
  access: [],
  quotaGB: 1,
  active: true,
}
const member: Member = {
  id: 'ada',
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  role: 'member',
  access: ['Inbox'],
  quotaGB: 1,
  active: true,
}

function draft(): { to: string; subject: string; body: string; requestId: string } {
  return {
    to: 'customer@example.net',
    subject: 'Meeting follow-up',
    body: 'Hi, thanks for meeting today.',
    requestId: crypto.randomUUID(),
  }
}

function post(data: ReturnType<typeof draft> & { fileIds?: unknown }) {
  return new Request(`${origin}/api/mail/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify(data),
  })
}

describe('inbox sending', () => {
  let sqlite: DatabaseSync
  let env: Env
  let auth: AuthContext
  const provider = vi.fn<NonNullable<Env['EMAIL']>['send']>()

  function savedMessages() {
    return sqlite
      .prepare('SELECT message FROM mailbox WHERE sent=1')
      .all()
      .map((row) => JSON.parse(String(row.message)))
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-15T17:00:00Z'))
    provider.mockReset().mockResolvedValue({ messageId: '<email-1@example.com>' })
    sqlite = new DatabaseSync(':memory:')
    for (const migration of mailMigrations) {
      sqlite.exec(readFileSync(new URL(`../migrations/${migration}`, import.meta.url), 'utf8'))
    }
    const now = new Date().toISOString()
    const expiresAt = new Date(Date.now() + 2 * 60 * 60_000).toISOString()
    const workspace: Workspace = { ...emptyWorkspace(), members: [admin, member] }
    sqlite
      .prepare('INSERT INTO workspace_state VALUES (1, ?, 1, ?, ?)')
      .run(JSON.stringify(workspace), 'seed', now)
    sqlite
      .prepare(
        `
      INSERT INTO member_sessions (token_hash, member_id, member_email, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?)
    `,
      )
      .run('session-hash', member.id, member.email, now, expiresAt)
    auth = { member, sessionHash: 'session-hash', state: { revision: 1, workspace } }
    env = {
      DB: testDatabase(sqlite),
      FILES: {} as R2Bucket,
      INBOX_SEND_DOMAIN: 'example.com',
      EMAIL: { send: provider },
    }
  })

  afterEach(() => {
    sqlite.close()
    vi.useRealTimers()
  })

  it('limits manual Gmail to admins and sends only plain messages once', async () => {
    const data = { ...draft(), provider: 'gmail' }
    await expect(Fx.run(sendMail(post(data), env, auth))).rejects.toMatchObject({ status: 403 })
    auth.member = admin
    sqlite.prepare('UPDATE member_sessions SET member_id=?,member_email=?').run(admin.id, admin.email)
    Object.assign(env, {
      INBOX_SEND_DOMAIN: undefined,
      GOOGLE_CLIENT_ID: 'id',
      GOOGLE_CLIENT_SECRET: 'secret',
      GMAIL_REFRESH_TOKEN: 'refresh',
    })
    const network = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ access_token: 'stub' }))
      .mockResolvedValueOnce(Response.json({ id: 'gmail-1' }))
    vi.stubGlobal('fetch', network)
    try {
      await expect(Fx.run(sendMail(post({ ...data, fileIds: ['file'] }), env, auth))).rejects.toMatchObject({
        status: 400,
      })
      expect(network).not.toHaveBeenCalled()
      expect((await Fx.run(sendMail(post(data), env, auth))).status).toBe(200)
      expect((await Fx.run(sendMail(post(data), env, auth))).status).toBe(200)
      expect(network).toHaveBeenCalledTimes(2)
      expect(network.mock.calls[1][0]).toBe('https://gmail.googleapis.com/gmail/v1/users/me/messages/send')
      expect(savedMessages()[0]).toMatchObject({ provider: 'gmail', from: 'Connected Gmail' })
    } finally {
      vi.unstubAllGlobals()
    }
  })
  it('uses the authorized member address, records a read Sent copy, and deduplicates replays', async () => {
    const data = draft()
    env.EMAIL_FROM = 'other-sender@example.com'
    expect(await (await Fx.run(sendMail(post(data), env, auth))).json()).toEqual({ ok: true })
    expect(await (await Fx.run(sendMail(post(data), env, auth))).json()).toEqual({ ok: true })
    expect(provider).toHaveBeenCalledExactlyOnceWith({
      from: member.email,
      to: data.to,
      subject: data.subject,
      text: data.body,
    })
    expect(savedMessages()).toMatchObject([
      {
        memberId: member.id,
        from: member.email,
        to: data.to,
        subject: data.subject,
        body: data.body,
        read: true,
        fileIds: [],
        direction: 'sent',
      },
    ])
    await expect(Fx.run(sendMail(post({ ...data, body: 'Different payload' }), env, auth))).rejects.toMatchObject({
      status: 409,
    })
  })

  function withFile(content = Buffer.from('invoice'), shared = false) {
    const file = {
      id: crypto.randomUUID(),
      name: 'invoice.pdf',
      ownerId: shared ? admin.id : member.id,
      type: 'application/pdf',
      size: content.length,
      createdAt: new Date().toISOString(),
      shared,
    }
    auth.member = { ...member, access: ['Inbox', 'Files'] }
    auth.state.workspace.members = [admin, auth.member]
    auth.state.workspace.files = [file]
    sqlite.prepare('UPDATE workspace_state SET document=?').run(JSON.stringify(auth.state.workspace))
    sqlite
      .prepare(
        'INSERT INTO workspace_files(id, owner_id, name, media_type, size, created_at) VALUES(?,?,?,?,?,?)',
      )
      .run(file.id, file.ownerId, file.name, file.type, file.size, file.createdAt)
    const get = vi.fn(async (key: string) =>
      key === 'workspace/' + file.id ? { size: content.length, body: new Response(content).body } : null,
    )
    env.FILES = { get } as unknown as R2Bucket
    return { file, get, data: { ...draft(), fileIds: [file.id] } }
  }

  it('sends a member file exactly once and keeps its immutable ID in Sent', async () => {
    const bytes = Buffer.alloc(70_001, 0xf6)
    const { file, get, data } = withFile(bytes)
    await Fx.run(sendMail(post(data), env, auth))
    await Fx.run(sendMail(post(data), env, auth))
    expect(get).toHaveBeenCalledTimes(1)
    expect(provider).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        attachments: [
          {
            filename: file.name,
            type: file.type,
            disposition: 'attachment',
            content: bytes.toString('base64'),
          },
        ],
      }),
    )
    expect(savedMessages()[0].fileIds).toEqual([file.id])
    await expect(Fx.run(sendMail(post({ ...data, fileIds: [] }), env, auth))).rejects.toMatchObject({ status: 409 })
  })

  it('accepts visible shared files over the REST transport', async () => {
    const { file, data } = withFile(Buffer.from('abc'), true)
    const send = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ success: true, result: { message_id: 'id' } }),
    )
    vi.stubGlobal('fetch', send)
    try {
      await Fx.run(sendMail(
        post(data),
        { ...env, EMAIL: undefined, CLOUDFLARE_ACCOUNT_ID: 'test', CLOUDFLARE_EMAIL_API_TOKEN: 'fixture' },
        auth,
      ))
      expect(JSON.parse(String(send.mock.calls[0][1].body)).attachments).toEqual([
        { filename: file.name, type: file.type, disposition: 'attachment', content: 'YWJj' },
      ])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('rejects private, duplicate, invalid, unscoped and oversized attachments before touching storage', async () => {
    const { file, get, data } = withFile()
    await expect(Fx.run(sendMail(post(data), env, { ...auth, member }))).rejects.toMatchObject({ status: 403 })
    for (const ids of [
      [file.id, file.id],
      ['/etc'],
      [1],
      'file',
      Array.from({ length: 9 }, () => crypto.randomUUID()),
    ]) {
      const invalid = { ...data, fileIds: ids }
      await expect(Fx.run(sendMail(post(invalid), env, auth))).rejects.toMatchObject({ status: 400 })
    }
    file.ownerId = admin.id
    await expect(Fx.run(sendMail(post(data), env, auth))).rejects.toMatchObject({ status: 404 })
    file.ownerId = member.id
    file.size = 10 * 1024 ** 2 + 1
    await expect(Fx.run(sendMail(post(data), env, auth))).rejects.toMatchObject({ status: 413 })
    expect(get).not.toHaveBeenCalled()
    expect(provider).not.toHaveBeenCalled()
  })

  it('refuses missing blobs and workspace changes during the upload without claiming a send', async () => {
    const { data, get } = withFile()
    get.mockResolvedValueOnce(null)
    await expect(Fx.run(sendMail(post(data), env, auth))).rejects.toMatchObject({ status: 404 })
    sqlite.exec('UPDATE workspace_state SET revision=revision+1')
    await expect(Fx.run(sendMail(post(data), env, auth))).rejects.toMatchObject({ status: 409 })
    expect(sqlite.prepare('SELECT * FROM inbox_mail_deliveries').all()).toEqual([])
    expect(provider).not.toHaveBeenCalled()
  })

  it('enforces the exact sender domain, Inbox permission, and the live session before sending', async () => {
    await expect(
      Fx.run(sendMail(post(draft()), { ...env, INBOX_SEND_DOMAIN: 'sub.example.com' }, auth)),
    ).rejects.toMatchObject({ status: 403 })
    await expect(
      Fx.run(sendMail(post(draft()), env, { ...auth, member: { ...member, access: [] } })),
    ).rejects.toMatchObject({ status: 403 })
    sqlite.prepare('UPDATE member_sessions SET revoked_at = ?').run(new Date().toISOString())
    await expect(Fx.run(sendMail(post(draft()), env, auth))).rejects.toMatchObject({ status: 401 })
    expect(provider).not.toHaveBeenCalled()
  })

  it('rejects mailing lists, header newlines, invalid UUIDs and oversized body text', async () => {
    for (const invalid of [
      { to: 'one@example.net,two@example.net' },
      { to: 'recipient@example.net\r\nBCC: third@example.net' },
      { subject: 'Hello\nBcc: hidden@example.net' },
      { requestId: 'request-1' },
      { body: 'a'.repeat(10_001) },
    ]) {
      await expect(Fx.run(sendMail(post({ ...draft(), ...invalid }), env, auth))).rejects.toMatchObject({
        status: 400,
      })
    }
    expect(provider).not.toHaveBeenCalled()
  })

  it('never resends a request with an unknown provider outcome', async () => {
    const data = draft()
    provider.mockRejectedValueOnce(new Error('Connection lost'))
    await expect(Fx.run(sendMail(post(data), env, auth))).rejects.toMatchObject({ status: 409 })
    vi.setSystemTime(Date.now() + 15 * 60_000)
    await expect(Fx.run(sendMail(post(data), env, auth))).rejects.toMatchObject({ status: 409 })
    expect(provider).toHaveBeenCalledTimes(1)
    expect(savedMessages()).toEqual([])
  })

  it('rejects a simultaneous duplicate while the first send is still pending', async () => {
    const data = draft()
    let start!: () => void
    let accept!: (result: { messageId: string }) => void
    const started = new Promise<void>((resolve) => {
      start = resolve
    })
    const completion = new Promise<{ messageId: string }>((resolve) => {
      accept = resolve
    })
    provider.mockImplementationOnce(() => {
      start()
      return completion
    })
    const first = Fx.run(sendMail(post(data), env, auth))
    await started
    await expect(Fx.run(sendMail(post(data), env, auth))).rejects.toMatchObject({ status: 409 })
    accept({ messageId: '<email-1@example.com>' })
    expect((await first).status).toBe(200)
    expect(provider).toHaveBeenCalledTimes(1)
    expect(savedMessages()).toHaveLength(1)
  })

  it('saves a deferred Sent copy by retrying the same request without another provider call', async () => {
    const data = draft()
    sqlite.exec(
      "CREATE TRIGGER block_workspace_write BEFORE INSERT ON mailbox BEGIN SELECT RAISE(ABORT, 'temporary error'); END",
    )
    await expect(Fx.run(sendMail(post(data), env, auth))).rejects.toMatchObject({ status: 503 })
    sqlite.exec('DROP TRIGGER block_workspace_write')
    expect(await (await Fx.run(sendMail(post(data), env, auth))).json()).toEqual({ ok: true })
    expect(provider).toHaveBeenCalledTimes(1)
    expect(savedMessages()).toHaveLength(1)
  })

  it('allows only 20 unique attempts per rolling hour even when requests overlap', async () => {
    for (let index = 0; index < 19; index++) await Fx.run(sendMail(post(draft()), env, auth))
    const outcomes = await Promise.allSettled([
      Fx.run(sendMail(post(draft()), env, auth)),
      Fx.run(sendMail(post(draft()), env, auth)),
    ])
    expect(outcomes.filter(({ status }) => status === 'fulfilled')).toHaveLength(1)
    expect(outcomes.find(({ status }) => status === 'rejected')).toMatchObject({ reason: { status: 429 } })
    expect(provider).toHaveBeenCalledTimes(20)
    vi.setSystemTime(Date.now() + 60 * 60_000)
    expect((await Fx.run(sendMail(post(draft()), env, auth))).status).toBe(200)
    expect(provider).toHaveBeenCalledTimes(21)
  })
})
