import { readFileSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyWorkspace, type Member, type Workspace } from '../src/model'
import { sendMail } from './mail'
import type { AuthContext, Env } from './platform'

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

function testDatabase(sqlite: DatabaseSync): D1Database {
  return {
    prepare(sql: string) {
      const statement = sqlite.prepare(sql)
      const bind = (...values: SQLInputValue[]) => ({
        first: async () => statement.get(...values) ?? null,
        run: async () => ({ meta: { changes: Number(statement.run(...values).changes) } }),
      })
      return { ...bind(), bind }
    },
  } as unknown as D1Database
}

function draft(): { to: string; subject: string; body: string; requestId: string } {
  return {
    to: 'customer@example.net',
    subject: 'Meeting follow-up',
    body: 'Hi, thanks for meeting today.',
    requestId: crypto.randomUUID(),
  }
}

function post(data: ReturnType<typeof draft>) {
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
    for (const migration of ['0001_core.sql', '0004_mail.sql', '0005_mailbox.sql']) {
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

  it('uses the authorized member address, records a read Sent copy, and deduplicates replays', async () => {
    const data = draft()
    env.EMAIL_FROM = 'other-sender@example.com'
    expect(await (await sendMail(post(data), env, auth)).json()).toEqual({ ok: true })
    expect(await (await sendMail(post(data), env, auth)).json()).toEqual({ ok: true })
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
    await expect(sendMail(post({ ...data, body: 'Different payload' }), env, auth)).rejects.toMatchObject({
      status: 409,
    })
  })

  it('enforces the exact sender domain, Inbox permission, and the live session before sending', async () => {
    await expect(
      sendMail(post(draft()), { ...env, INBOX_SEND_DOMAIN: 'sub.example.com' }, auth),
    ).rejects.toMatchObject({ status: 403 })
    await expect(
      sendMail(post(draft()), env, { ...auth, member: { ...member, access: [] } }),
    ).rejects.toMatchObject({ status: 403 })
    sqlite.prepare('UPDATE member_sessions SET revoked_at = ?').run(new Date().toISOString())
    await expect(sendMail(post(draft()), env, auth)).rejects.toMatchObject({ status: 401 })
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
      await expect(sendMail(post({ ...draft(), ...invalid }), env, auth)).rejects.toMatchObject({
        status: 400,
      })
    }
    expect(provider).not.toHaveBeenCalled()
  })

  it('never resends a request with an unknown provider outcome', async () => {
    const data = draft()
    provider.mockRejectedValueOnce(new Error('Connection lost'))
    await expect(sendMail(post(data), env, auth)).rejects.toMatchObject({ status: 409 })
    vi.setSystemTime(Date.now() + 15 * 60_000)
    await expect(sendMail(post(data), env, auth)).rejects.toMatchObject({ status: 409 })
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
    const first = sendMail(post(data), env, auth)
    await started
    await expect(sendMail(post(data), env, auth)).rejects.toMatchObject({ status: 409 })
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
    await expect(sendMail(post(data), env, auth)).rejects.toMatchObject({ status: 503 })
    sqlite.exec('DROP TRIGGER block_workspace_write')
    expect(await (await sendMail(post(data), env, auth)).json()).toEqual({ ok: true })
    expect(provider).toHaveBeenCalledTimes(1)
    expect(savedMessages()).toHaveLength(1)
  })

  it('allows only 20 unique attempts per rolling hour even when requests overlap', async () => {
    for (let index = 0; index < 19; index++) await sendMail(post(draft()), env, auth)
    const outcomes = await Promise.allSettled([
      sendMail(post(draft()), env, auth),
      sendMail(post(draft()), env, auth),
    ])
    expect(outcomes.filter(({ status }) => status === 'fulfilled')).toHaveLength(1)
    expect(outcomes.find(({ status }) => status === 'rejected')).toMatchObject({ reason: { status: 429 } })
    expect(provider).toHaveBeenCalledTimes(20)
    vi.setSystemTime(Date.now() + 60 * 60_000)
    expect((await sendMail(post(draft()), env, auth)).status).toBe(200)
    expect(provider).toHaveBeenCalledTimes(21)
  })
})
