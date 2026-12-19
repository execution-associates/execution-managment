import * as Fx from './effects'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  baseSubject,
  checkRecipients,
  cleanSignature,
  conversations,
  maxMailRecipients,
  replyAllRecipients,
  signatureBlock,
  threadKey,
  type MailMessage,
} from '../src/mail-compose'
import { emptyWorkspace, type Member, type Workspace } from '../src/model'
import { sendMail } from './mail'
import { mailboxRoute } from './mailbox'
import { mailMigrations, testDatabase } from './mail-fixture'
import { parseHeaderBlock, replyHeaders } from './mail-thread'
import type { AuthContext, Env } from './platform'

const origin = 'https://crm.example.com'
const member: Member = {
  id: 'ada',
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  role: 'member',
  access: ['Inbox'],
  quotaGB: 1,
  active: true,
}
const other: Member = { ...member, id: 'grace', name: 'Grace', email: 'grace@example.com' }

function mail(fields: Partial<MailMessage>): MailMessage {
  return {
    id: crypto.randomUUID(),
    memberId: member.id,
    from: 'pat@example.net',
    to: member.email,
    subject: 'Proposal',
    body: 'Hello',
    createdAt: '2026-12-01T10:00:00.000Z',
    read: true,
    fileIds: [],
    ...fields,
  }
}

describe('recipient rules', () => {
  it('accepts Cc and Bcc, normalizes domains and keeps every address', () => {
    expect(checkRecipients('Pat@Example.NET', ['lee@Example.org'], ['boss@example.com'])).toEqual({
      ok: true,
      to: 'Pat@example.net',
      cc: ['lee@example.org'],
      bcc: ['boss@example.com'],
    })
  })

  it('fails the whole draft rather than dropping an invalid, repeated or excess address', () => {
    expect(checkRecipients('pat@example.net', ['not an address'])).toMatchObject({ ok: false })
    expect(checkRecipients('pat@example.net, lee@example.org')).toMatchObject({ ok: false })
    expect(checkRecipients('pat@example.net', [], ['PAT@example.net'])).toMatchObject({
      ok: false,
      error: 'Each address can appear only once across To, Cc and Bcc.',
    })
    const many = Array.from({ length: maxMailRecipients }, (_, i) => `p${i}@example.org`)
    expect(checkRecipients('pat@example.net', many.slice(0, 10), many.slice(10))).toMatchObject({ ok: false })
    expect(checkRecipients('pat@example.net', many.slice(0, 9), many.slice(10))).toMatchObject({ ok: true })
  })

  it('never copies Bcc into a reply-all and leaves out the member', () => {
    const sentCopy = mail({
      direction: 'sent',
      from: member.email,
      to: 'pat@example.net',
      cc: ['lee@example.org'],
      bcc: ['secret@example.org'],
    })
    expect(replyAllRecipients(sentCopy, member.email)).toEqual({
      to: 'pat@example.net',
      cc: ['lee@example.org'],
    })
    const received = mail({ replyTo: 'Pat <desk@example.net>' })
    expect(
      replyAllRecipients(received, 'ADA@example.com', [
        'Ada <ada@example.com>',
        'kim@example.org',
        'desk@example.net',
      ]),
    ).toEqual({ to: 'desk@example.net', cc: ['kim@example.org'] })
  })
})

describe('signatures', () => {
  it('stores trimmed plain text and appends it with the standard delimiter', () => {
    expect(cleanSignature('  Ada\r\nExample Co  \n')).toBe('Ada\nExample Co')
    expect(cleanSignature('x'.repeat(1001))).toBeNull()
    expect(cleanSignature('bad\u0007')).toBeNull()
    expect(cleanSignature(3)).toBeNull()
    expect(signatureBlock('Ada')).toBe('\n\n-- \nAda')
    expect(signatureBlock('')).toBe('')
  })
})

describe('conversations', () => {
  it('groups replies and forwards of a subject with the same person, newest conversation first', () => {
    expect(baseSubject('RE: Fwd: AW:  Proposal ')).toBe('proposal')
    const first = mail({ id: 'a', createdAt: '2026-12-01T10:00:00.000Z', read: false })
    const reply = mail({
      id: 'b',
      direction: 'sent',
      from: member.email,
      to: 'pat@example.net',
      subject: 'Re: Proposal',
      createdAt: '2026-12-01T11:00:00.000Z',
    })
    const elsewhere = mail({ id: 'c', from: 'lee@example.org', createdAt: '2026-12-02T09:00:00.000Z' })
    expect(threadKey(first)).toBe(threadKey(reply))
    expect(threadKey(first)).not.toBe(threadKey(elsewhere))
    const grouped = conversations([reply, elsewhere, first])
    expect(grouped.map((item) => item.messages.map((m) => m.id))).toEqual([['c'], ['a', 'b']])
    expect(grouped[1]).toMatchObject({ unread: 1, latest: { id: 'b' } })
  })

  it('derives reply headers only from the original message headers', () => {
    const head = [
      'Subject: Proposal',
      'Message-ID: <abc@mail.example.net>',
      'References: <root@mail.example.net>',
      '  <mid@mail.example.net> <bad id>',
      '',
      'Message-ID: <body@example.net>',
    ].join('\r\n')
    expect(replyHeaders(parseHeaderBlock(head))).toEqual({
      'In-Reply-To': '<abc@mail.example.net>',
      References: '<root@mail.example.net> <mid@mail.example.net> <abc@mail.example.net>',
    })
    expect(replyHeaders(parseHeaderBlock('Subject: none\r\n\r\n'))).toBeUndefined()
    const long = Array.from({ length: 40 }, (_, i) => `<r${i}@x.example>`).join(' ')
    const chain = replyHeaders(parseHeaderBlock(`Message-ID: <z@x.example>\nReferences: ${long}\n\n`))!
    expect(chain.References.split(' ')).toHaveLength(20)
    expect(chain.References.startsWith('<r0@x.example>')).toBe(true)
  })
})

describe('mailbox conversations, signatures and copies', () => {
  let sqlite: DatabaseSync
  let env: Env
  let auth: AuthContext
  const provider = vi.fn<NonNullable<Env['EMAIL']>['send']>()

  function store(message: MailMessage, owner = member.id) {
    sqlite
      .prepare('INSERT INTO mailbox(id,member_id,sent,is_read,message) VALUES(?,?,?,?,?)')
      .run(
        message.id,
        owner,
        message.direction === 'sent' ? 1 : 0,
        message.read ? 1 : 0,
        JSON.stringify(message),
      )
  }
  const get = async (path: string, as = auth) =>
    (await Fx.run(mailboxRoute(new Request(origin + path), env, as))).json() as Promise<Record<string, unknown>>
  const post = (path: string, body: unknown) =>
    new Request(origin + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify(body),
    })

  beforeEach(() => {
    provider.mockReset().mockResolvedValue({ messageId: '<email-1@example.com>' })
    sqlite = new DatabaseSync(':memory:')
    for (const migration of mailMigrations)
      sqlite.exec(readFileSync(new URL(`../migrations/${migration}`, import.meta.url), 'utf8'))
    const now = new Date().toISOString()
    const workspace: Workspace = { ...emptyWorkspace(), members: [member, other] }
    sqlite
      .prepare('INSERT INTO workspace_state VALUES (1, ?, 1, ?, ?)')
      .run(JSON.stringify(workspace), 'seed', now)
    sqlite
      .prepare(
        'INSERT INTO member_sessions (token_hash, member_id, member_email, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run('session-hash', member.id, member.email, now, new Date(Date.now() + 3_600_000).toISOString())
    auth = { member, sessionHash: 'session-hash', state: { revision: 1, workspace } }
    env = {
      DB: testDatabase(sqlite),
      FILES: {} as R2Bucket,
      INBOX_SEND_DOMAIN: 'example.com',
      EMAIL: { send: provider },
    }
  })

  afterEach(() => sqlite.close())

  it('returns one member’s whole conversation and nothing from other mailboxes', async () => {
    store(mail({ id: 'a', createdAt: '2026-12-01T10:00:00.000Z' }))
    store(
      mail({
        id: 'b',
        direction: 'sent',
        from: member.email,
        to: 'pat@example.net',
        subject: 'Re:  Proposal',
        createdAt: '2026-12-01T11:00:00.000Z',
      }),
    )
    store(mail({ id: 'c', subject: 'Proposal v2' }))
    store(mail({ id: 'd', memberId: other.id, to: other.email }), other.id)
    expect(await get('/api/mail?thread=b')).toMatchObject({ messages: [{ id: 'a' }, { id: 'b' }] })
    await expect(get('/api/mail?thread=d')).rejects.toMatchObject({ status: 404 })
    await expect(get('/api/mail?thread=bad%20id')).rejects.toMatchObject({ status: 400 })
  })

  it('keeps one private signature per member', async () => {
    expect(await get('/api/mail?signature=1')).toEqual({ signature: '', available: true })
    await Fx.run(mailboxRoute(post('/api/mail', { signature: ' Ada\nExample ' }), env, auth))
    expect(await get('/api/mail?signature=1')).toEqual({ signature: 'Ada\nExample', available: true })
    expect(await get('/api/mail?signature=1', { ...auth, member: { ...other } })).toEqual({
      signature: '',
      available: true,
    })
    await expect(
      Fx.run(mailboxRoute(post('/api/mail', { signature: 'x'.repeat(1001) }), env, auth)),
    ).rejects.toMatchObject({
      status: 400,
    })
    await Fx.run(mailboxRoute(post('/api/mail', { signature: '' }), env, auth))
    expect(await get('/api/mail?signature=1')).toMatchObject({ signature: '' })
  })

  it('reports a missing signature table instead of failing the Inbox', async () => {
    sqlite.exec('DROP TABLE mail_signatures')
    expect(await get('/api/mail?signature=1')).toEqual({ signature: '', available: false })
    await expect(Fx.run(mailboxRoute(post('/api/mail', { signature: 'Ada' }), env, auth))).rejects.toMatchObject({
      status: 503,
    })
  })

  it('finds Cc and Bcc only in the sender’s own mailbox search', async () => {
    store(
      mail({
        id: 's',
        direction: 'sent',
        from: member.email,
        to: 'pat@example.net',
        bcc: ['hidden@example.org'],
      }),
    )
    expect(await get('/api/mail?channel=all&folder=messages&search=hidden%40')).toMatchObject({
      messages: [{ id: 's' }],
    })
    expect(
      await get('/api/mail?channel=all&folder=messages&search=hidden%40', { ...auth, member: other }),
    ).toMatchObject({ messages: [] })
  })

  it('delivers Cc and Bcc through the Cloudflare binding, never as a header', async () => {
    const send = (body: Record<string, unknown>) =>
      Fx.run(sendMail(
        post('/api/mail/send', {
          to: 'pat@example.net',
          subject: 'Hi',
          body: 'Hello',
          requestId: crypto.randomUUID(),
          ...body,
        }),
        env,
        auth,
      ))
    await expect(send({ cc: 'lee@example.org' })).rejects.toMatchObject({ status: 400 })
    await expect(send({ cc: ['nope'] })).rejects.toMatchObject({ status: 400 })
    expect(provider).not.toHaveBeenCalled()
    expect(sqlite.prepare('SELECT count(*) AS n FROM inbox_mail_deliveries').get()).toEqual({ n: 0 })
    await send({ cc: ['lee@example.org'], bcc: ['boss@example.com'] })
    expect(provider).toHaveBeenCalledExactlyOnceWith({
      from: member.email,
      to: 'pat@example.net',
      cc: ['lee@example.org'],
      bcc: ['boss@example.com'],
      subject: 'Hi',
      text: 'Hello',
    })
  })

  it('refuses a reply link to a message outside the member’s mailbox', async () => {
    store(mail({ id: 'theirs', memberId: other.id, to: other.email }), other.id)
    await expect(
      Fx.run(sendMail(
        post('/api/mail/send', {
          to: 'pat@example.net',
          subject: 'Re: Proposal',
          body: 'Hello',
          requestId: crypto.randomUUID(),
          replyToId: 'theirs',
        }),
        env,
        auth,
      )),
    ).rejects.toMatchObject({ status: 404 })
    expect(provider).not.toHaveBeenCalled()
  })
})
