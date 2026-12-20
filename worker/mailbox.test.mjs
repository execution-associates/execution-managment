import * as Fx from './effects'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { openDatabase } from '../vm/storage.mjs'
import { mailboxRoute } from './mailbox'

let directory, DB
const admin = { id: 'admin', role: 'admin', active: true }
const manager = { id: 'manager', role: 'manager', active: true, access: ['Inbox', 'Workflows'] }
const base = Date.parse('2026-12-15T14:30:22Z')

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'em-mailbox-'))
  DB = openDatabase(directory)
})
afterEach(() => {
  DB.close()
  rmSync(directory, { recursive: true, force: true })
})

async function page(query = {}, member = admin) {
  const url = new URL('https://example.org/api/mail')
  url.search = new URLSearchParams(query)
  return (await Fx.run(mailboxRoute(new Request(url), { DB }, { member }))).json()
}

function mail(id, time, member = admin, sent = false, channel) {
  const message = {
    id,
    memberId: member.id,
    channel,
    createdAt: new Date(base + time).toISOString(),
    from: 'team@example.org',
    to: 'customer@example.org',
    subject: 'Confirmation',
    body: 'The room is reserved.',
    ...(sent ? { direction: 'sent' } : {}),
    fileIds: [],
  }
  return DB.prepare('INSERT INTO mailbox (id,member_id,sent,is_read,message) VALUES (?,?,?,?,?)')
    .bind(id, member.id, Number(sent), Number(sent), JSON.stringify(message))
    .run()
}

function workflow(id, time, channel = 'sms', status = 'accepted') {
  return DB.prepare(
    `
    INSERT INTO automation_outbox (
      id,event_id,rule_id,rule_name,contact_id,channel,provider,recipient,subject,body,
      status,due_at,created_at,updated_at
    ) VALUES (?,?,'rule','Reminders','contact',?,?,?,'','Your appointment is tomorrow.',?,0,0,?)
  `,
  )
    .bind(
      id,
      id,
      channel,
      { sms: 'twilio', email: 'resend', chat: 'slack' }[channel],
      { sms: '+15550001234', email: 'customer@example.org', chat: 'Configured channel' }[channel],
      status,
      base + time,
    )
    .run()
}

const all = { channel: 'all', folder: 'messages' }
const ids = (result) => result.messages.map(({ id }) => id)

it('combines accepted sends with private mail for admins only and preserves legacy mail views', async () => {
  await mail('admin-in', 3)
  await mail('admin-out', 1, admin, true)
  await mail('manager-in', 1, manager)
  await workflow('one', 2)
  await workflow('two', 4, 'email')
  await workflow('chat-alert', 5, 'chat')
  for (const status of ['queued', 'failed', 'uncertain', 'sending', 'skipped'])
    await workflow(status, 5, 'sms', status)

  const inbox = await page(all)
  expect(ids(inbox)).toEqual(['workflow:two', 'admin-in', 'workflow:one', 'admin-out'])
  expect(inbox.unread).toBe(1)
  expect(inbox.messages[2]).toMatchObject({
    from: 'Reminders',
    workflow: 'Reminders',
    direction: 'sent',
    memberId: admin.id,
    read: true,
    channel: 'sms',
    provider: 'twilio',
    fileIds: [],
    to: '+15550001234',
    createdAt: new Date(base + 2).toISOString(),
  })
  expect(ids(await page(all, manager))).toEqual(['manager-in'])
  expect(ids(await page())).toEqual(['admin-in'])
  expect(ids(await page({ folder: 'sent' }))).toEqual(['admin-out'])
  expect(ids(await page({ ...all, folder: 'all' }))).toEqual(['admin-in'])
  expect(ids(await page({ ...all, folder: 'unread' }))).toEqual(['admin-in'])
  expect(ids(await page({ ...all, folder: 'sent' }))).toEqual(['workflow:two', 'workflow:one', 'admin-out'])
  expect(ids(await page({ ...all, channel: 'email', search: 'ToMoRRow' }))).toEqual(['workflow:two'])
  expect(ids(await page({ ...all, search: 'room' }))).toEqual(['admin-in', 'admin-out'])
  expect(await page({ ...all, channel: 'sms', search: '555' })).toMatchObject({
    messages: [{ id: 'workflow:one' }],
    unread: 0,
  })
})

it('reads expanded workflow emails alongside ordinary mail without exposing them to managers', async () => {
  const body = 'expanded field '.repeat(4000)
  await mail('ordinary', 1)
  await workflow('large', 2, 'email')
  await DB.prepare('UPDATE automation_outbox SET body=? WHERE id=?').bind(body, 'large').run()
  const inbox = await page(all)
  expect(ids(inbox)).toEqual(['workflow:large', 'ordinary'])
  expect(inbox.messages[0].body).toBe(body)
  expect(ids(await page(all, manager))).toEqual([])
})

it('counts received texts per channel and keeps them private to the assigned member', async () => {
  await mail('text', 1, manager, false, 'sms')
  await mail('legacy-email', 2, manager)
  expect(await page(all, manager)).toMatchObject({ unread: 2 })
  expect(await page({ ...all, channel: 'sms' }, manager)).toMatchObject({
    unread: 1,
    messages: [{ id: 'text' }],
  })
  expect(await page({ ...all, channel: 'email' }, manager)).toMatchObject({
    unread: 1,
    messages: [{ id: 'legacy-email' }],
  })
  expect(await page(all)).toMatchObject({ unread: 0, messages: [] })
})

it('paginates both sources at equal timestamps without losing or repeating messages', async () => {
  for (let i = 0; i < 32; i++) {
    await mail('mail-' + i, 0)
    await workflow('flow-' + i, 0)
  }
  const first = await page(all)
  expect(first.messages).toHaveLength(30)
  await workflow('newer', 1)
  const second = await page({ ...all, before: first.next })
  const third = await page({ ...all, before: second.next })
  const found = [...ids(first), ...ids(second), ...ids(third)]
  expect(found).toHaveLength(64)
  expect(new Set(found).size).toBe(64)
  expect(found).not.toContain('workflow:newer')
  expect(third.next).toBeNull()
  const legacy = await page()
  expect(typeof legacy.next).toBe('number')
  expect(ids(await page({ before: legacy.next }))).toEqual(['mail-1', 'mail-0'])
})

it('rejects invalid channels, cursors, and unauthorized access', async () => {
  for (const query of [
    { channel: 'invalid' },
    { ...all, before: 'bad' },
    { before: '-2' },
    { ...all, folder: 'unknown' },
  ])
    await expect(page(query)).rejects.toMatchObject({ status: 400 })
  await expect(page(all, { ...manager, access: [] })).rejects.toMatchObject({ status: 403 })
})
