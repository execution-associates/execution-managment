import * as Fx from './effects'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MailMessage } from '../src/mail-compose'
import { emptyWorkspace, type Member, type Workspace } from '../src/model'
import { mailMigrations, testDatabase } from './mail-fixture'
import type { AuthContext, Env } from './platform'

// Captures exactly what the Inbox hands the provider layer (copies and threading
// headers), without any real delivery.
const sendMessage = vi.fn()
vi.mock('./providers', async (original) => ({
  ...(await original<typeof import('./providers')>()),
  supportsEmailCopies: (provider: string) => provider === 'cloudflare',
  sendMessage: (...args: unknown[]) => sendMessage(...args),
}))
const { sendMail } = await import('./mail')

const origin = 'https://crm.example.com'
const member: Member = {
  id: 'ada',
  name: 'Ada',
  email: 'ada@example.com',
  role: 'member',
  access: ['Inbox'],
  quotaGB: 1,
  active: true,
}

describe('Cc, Bcc and threaded replies', () => {
  let sqlite: DatabaseSync
  let env: Env
  let auth: AuthContext
  const original = [
    'From: Pat <pat@example.net>',
    'Message-ID: <orig-1@mail.example.net>',
    'References: <root@mail.example.net>',
    '',
    'Body',
  ].join('\r\n')

  const post = (body: Record<string, unknown>) =>
    new Request(origin + '/api/mail/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ to: 'pat@example.net', subject: 'Re: Proposal', body: 'Thanks', ...body }),
    })
  const sent = () =>
    sqlite
      .prepare('SELECT member_id, message FROM mailbox WHERE sent=1')
      .all()
      .map((row) => ({ owner: row.member_id, ...(JSON.parse(String(row.message)) as MailMessage) }))

  beforeEach(() => {
    sendMessage.mockReset().mockResolvedValue({ providerId: '<cf-1@example.com>' })
    sqlite = new DatabaseSync(':memory:')
    for (const migration of mailMigrations)
      sqlite.exec(readFileSync(new URL(`../migrations/${migration}`, import.meta.url), 'utf8'))
    const now = new Date().toISOString()
    const workspace: Workspace = { ...emptyWorkspace(), members: [member] }
    sqlite
      .prepare('INSERT INTO workspace_state VALUES (1, ?, 1, ?, ?)')
      .run(JSON.stringify(workspace), 'seed', now)
    sqlite
      .prepare(
        'INSERT INTO member_sessions (token_hash, member_id, member_email, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run('session-hash', member.id, member.email, now, new Date(Date.now() + 3_600_000).toISOString())
    const received: MailMessage = {
      id: 'in-1',
      memberId: member.id,
      from: 'Pat <pat@example.net>',
      to: member.email,
      subject: 'Proposal',
      body: 'Body',
      createdAt: now,
      read: true,
      fileIds: ['in-1'],
    }
    sqlite
      .prepare('INSERT INTO mailbox(id,member_id,sent,is_read,message) VALUES(?,?,0,1,?)')
      .run('in-1', member.id, JSON.stringify(received))
    sqlite
      .prepare(
        "INSERT INTO workspace_files(id,owner_id,name,media_type,size,created_at) VALUES('in-1',?,'original-message.eml','message/rfc822',?,?)",
      )
      .run(member.id, original.length, now)
    auth = { member, sessionHash: 'session-hash', state: { revision: 1, workspace } }
    const get = vi.fn(async (key: string, options?: { range?: { length: number } }) =>
      key === 'workspace/in-1'
        ? {
            arrayBuffer: async () =>
              new TextEncoder().encode(original.slice(0, options?.range?.length)).buffer,
          }
        : null,
    )
    env = {
      DB: testDatabase(sqlite),
      FILES: { get } as unknown as R2Bucket,
      INBOX_SEND_DOMAIN: 'example.com',
      EMAIL: { send: vi.fn() },
    }
  })

  afterEach(() => sqlite.close())

  it('passes every copy and the original’s thread headers to the provider', async () => {
    const requestId = crypto.randomUUID()
    const body = { requestId, cc: ['lee@example.org'], bcc: ['boss@example.com'], replyToId: 'in-1' }
    expect(await (await Fx.run(sendMail(post(body), env, auth))).json()).toEqual({ ok: true })
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'cloudflare', {
      id: expect.any(String),
      to: 'pat@example.net',
      cc: ['lee@example.org'],
      bcc: ['boss@example.com'],
      subject: 'Re: Proposal',
      body: 'Thanks',
      attachments: undefined,
      headers: {
        'In-Reply-To': '<orig-1@mail.example.net>',
        References: '<root@mail.example.net> <orig-1@mail.example.net>',
      },
    })
    // Bcc is kept only in the sender's own Sent copy.
    expect(sent()).toEqual([
      expect.objectContaining({
        owner: member.id,
        cc: ['lee@example.org'],
        bcc: ['boss@example.com'],
        replyToId: 'in-1',
      }),
    ])
    // A replay is deduplicated; changing a copy is a different message.
    await Fx.run(sendMail(post(body), env, auth))
    expect(sendMessage).toHaveBeenCalledOnce()
    await expect(Fx.run(sendMail(post({ ...body, bcc: [] }), env, auth))).rejects.toMatchObject({ status: 409 })
  })

  it('keeps plain sends and their stored shape unchanged', async () => {
    await Fx.run(sendMail(post({ requestId: crypto.randomUUID() }), env, auth))
    expect(sendMessage.mock.calls[0][2]).not.toHaveProperty('cc')
    expect(sendMessage.mock.calls[0][2]).not.toHaveProperty('headers')
    expect(sent()[0]).not.toHaveProperty('bcc')
  })

  it('sends an unthreaded reply when the original cannot be read', async () => {
    env.FILES = { get: async () => null } as unknown as R2Bucket
    await Fx.run(sendMail(post({ requestId: crypto.randomUUID(), replyToId: 'in-1' }), env, auth))
    expect(sendMessage.mock.calls[0][2]).not.toHaveProperty('headers')
  })

  it('rejects the draft before sending when any copy is invalid or repeated', async () => {
    for (const body of [
      { cc: ['lee@example.org', 'bad address'] },
      { bcc: ['PAT@example.net'] },
      { cc: Array.from({ length: 21 }, (_, i) => `p${i}@example.org`) },
    ])
      await expect(
        Fx.run(sendMail(post({ requestId: crypto.randomUUID(), ...body }), env, auth)),
      ).rejects.toMatchObject({
        status: 400,
      })
    expect(sendMessage).not.toHaveBeenCalled()
  })
})
