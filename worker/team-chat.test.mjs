import { mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localFiles, openDatabase } from '../vm/storage.mjs'
import { emptyWorkspace } from '../src/model'
import { decodeMentions, encodeMentions, mentionsIn, parseBody, parseInline } from '../src/team-chat'
import app from './index'
import { digest } from './http'
import { pruneFiles, storeInboundEmail } from './files'
import { pruneChat } from './chat-files'
import { emailMissedChat, recipients } from './chat-notify'
import { requireWorkspace } from './platform'
import { dispatchAutomation, enqueueAutomation } from './automation'

const origin = 'https://crm.example'
const person = (id, role = 'member') => ({
  id,
  email: id + '@example.com',
  name: id[0].toUpperCase() + id.slice(1),
  role,
  access: [],
  active: true,
  quotaGB: 1,
})
const people = [
  person('administrator', 'admin'),
  person('alice'),
  person('bob'),
  person('carol'),
  person('mia', 'manager'),
]
const token = (id) => id.padEnd(43, 'x')
let dir, env, signals
beforeEach(async () => {
  dir = mkdtempDisposableSync(join(tmpdir(), 'team-chat-'))
  signals = []
  env = {
    DB: openDatabase(dir.path),
    FILES: localFiles(dir.path),
    chatSignal: async (m) => void signals.push(m),
  }
  await env.DB.prepare("INSERT INTO workspace_state VALUES(1,?,0,'','')")
    .bind(JSON.stringify({ ...emptyWorkspace(), members: people }))
    .run()
  for (const m of people)
    await env.DB.prepare("INSERT INTO member_sessions VALUES(?,?,?,'','2099',NULL)")
      .bind(await digest(token(m.id)), m.id, m.email)
      .run()
  await as('administrator', 'settings', { enabled: true })
})
afterEach(() => {
  env.DB.close()
  dir.remove()
})
async function raw(who, path, { body, method = body === undefined ? 'GET' : 'POST', headers = {} } = {}) {
  const form = body instanceof FormData
  return app.fetch(
    new Request(origin + '/api/chat/' + path, {
      method,
      headers: {
        ...(who ? { cookie: 'execution_session=' + token(who) } : {}),
        ...(body !== undefined && !form ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: form ? body : body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
  )
}
async function as(who, path, body, method) {
  const response = await raw(who, path, { body, method })
  const data = await response.json()
  if (!response.ok) throw Object.assign(Error(data.error), { status: response.status })
  return data
}
const status = async (...args) => (await raw(...args)).status
const make = async (who, kind, name, members = []) =>
  (await as(who, 'conversations', { kind, name, members })).id
const say = async (who, conversation, body, extra = {}) =>
  (await as(who, `conversations/${conversation}/messages`, { id: crypto.randomUUID(), body, ...extra }))
    .message
const read = (who, conversation, query = '') => as(who, `conversations/${conversation}/messages${query}`)
const sync = (who, since) => as(who, 'sync' + (since === undefined ? '' : '?since=' + since))
const listed = async (who, id) => (await sync(who)).conversations.find((c) => c.id === id)
async function upload(who, conversation, name = 'shot.png', type = 'image/png', bytes = 'pixels') {
  const form = new FormData()
  form.append('file', new File([bytes], name, { type }))
  const response = await raw(who, `conversations/${conversation}/files`, { body: form })
  const data = await response.json()
  if (!response.ok) throw Object.assign(Error(data.error), { status: response.status })
  return data.file
}
const suspend = async (id, patch = { active: false }) => {
  await env.DB.prepare('UPDATE workspace_state SET document=?')
    .bind(
      JSON.stringify({
        ...emptyWorkspace(),
        members: people.map((m) => (m.id === id ? { ...m, ...patch } : m)),
      }),
    )
    .run()
}

describe('turning chat on', () => {
  it('is off by default, admin only, and gives everyone one shared channel', async () => {
    await as('administrator', 'settings', { enabled: false })
    expect(await status('alice', 'sync')).toBe(403)
    await expect(as('alice', 'settings', { enabled: true })).rejects.toMatchObject({ status: 403 })
    await expect(as('mia', 'settings', { enabled: true })).rejects.toMatchObject({ status: 403 })
    await as('administrator', 'settings', { enabled: true })
    for (const who of ['alice', 'bob']) {
      const { conversations } = await sync(who)
      expect(conversations.map((c) => c.name)).toEqual(['general'])
    }
    expect(await status(null, 'sync')).toBe(401)
    const [general] = (await sync('alice')).conversations
    await expect(as('alice', 'conversations/' + general.id, { action: 'leave' })).rejects.toMatchObject({
      status: 400,
    })
  })
})

describe('who can see what', () => {
  it('refuses every route to people outside a private channel, administrators included', async () => {
    const id = await make('alice', 'private', 'deal-room', ['bob'])
    const message = await say('alice', id, 'zebra pricing')
    const reply = await say('bob', id, 'zebra reply', { parentId: message.id })
    const file = await upload('alice', id, 'zebra.png')
    await say('alice', id, '', { files: [file.id] })
    const { cursor } = await sync('carol')
    for (const who of ['carol', 'mia', 'administrator']) {
      const attempts = [
        [`conversations/${id}/messages`],
        [`conversations/${id}/messages`, { body: { id: crypto.randomUUID(), body: 'hi' } }],
        [`conversations/${id}`, { body: { action: 'join' } }],
        [`conversations/${id}`, { body: { action: 'invite', members: [who] } }],
        [`conversations/${id}`, { body: { action: 'archive' } }],
        [`conversations/${id}`, { body: { action: 'edit', name: 'mine' } }],
        [`messages/${message.id}`, { body: { body: 'changed' }, method: 'PATCH' }],
        [`messages/${message.id}`, { method: 'DELETE' }],
        [`messages/${message.id}/reactions`, { body: { emoji: '👍', on: true } }],
        [`messages/${message.id}/thread`],
        [`messages/${reply.id}/thread`],
        [`messages/${message.id}/thread`, { body: { following: true } }],
        [`files/${file.id}`],
        [`files/${file.id}`, { method: 'DELETE' }],
      ]
      for (const [path, init] of attempts) expect([path, await status(who, path, init)]).toEqual([path, 404])
      const form = new FormData()
      form.append('file', new File(['x'], 'x.txt'))
      expect(await status(who, `conversations/${id}/files`, { body: form })).toBe(404)
      expect((await as(who, 'search?q=zebra')).messages).toEqual([])
      expect((await as(who, 'search?q=&from=alice')).messages).toEqual([])
      expect((await as(who, 'channels')).channels.map((c) => c.name)).toEqual(['general'])
      expect((await as(who, 'threads')).threads).toEqual([])
      const state = await sync(who, 0)
      expect(state.changed).toEqual([])
      expect(state.conversations.map((c) => c.id)).not.toContain(id)
    }
    expect((await sync('carol', cursor)).changed).toEqual([])
    expect((await as('bob', 'search?q=zebra')).messages).toHaveLength(3)
  })
  it('cuts off removed and suspended people at once, and signals them', async () => {
    const id = await make('alice', 'private', 'secret', ['bob'])
    const message = await say('alice', id, 'plans')
    const reply = await say('bob', id, 'mine', { parentId: message.id })
    await say('alice', id, 'more', { parentId: message.id })
    expect((await sync('bob')).threadUnread).toBe(1)
    await expect(
      as('bob', 'conversations/' + id, { action: 'remove', member: 'alice' }),
    ).rejects.toMatchObject({
      status: 403,
    })
    signals.length = 0
    await as('alice', 'conversations/' + id, { action: 'remove', member: 'bob' })
    expect(signals[0]).toContain('bob')
    expect(await status('bob', `conversations/${id}/messages`)).toBe(404)
    expect(await status('bob', `messages/${reply.id}`, { method: 'DELETE' })).toBe(404)
    expect((await sync('bob')).threadUnread).toBe(0)
    expect((await as('bob', 'threads')).threads).toEqual([])
    await suspend('alice')
    expect(await status('alice', `conversations/${id}/messages`)).toBe(401)
  })
  it('keeps private names secret and direct messages between the same people in one place', async () => {
    await make('alice', 'private', 'layoffs')
    await make('bob', 'private', 'layoffs')
    await make('alice', 'channel', 'Sales Team')
    await expect(make('bob', 'channel', '#sales-team')).rejects.toMatchObject({ status: 409 })
    const dm = await make('alice', 'dm', undefined, ['bob'])
    expect(await make('bob', 'dm', undefined, ['alice'])).toBe(dm)
    expect(await make('alice', 'dm', undefined, ['bob', 'carol'])).not.toBe(dm)
    await expect(
      as('alice', 'conversations/' + dm, { action: 'invite', members: ['carol'] }),
    ).rejects.toMatchObject({
      status: 400,
    })
    await expect(make('alice', 'dm', undefined, ['stranger'])).rejects.toMatchObject({ status: 400 })
    expect(await status('carol', `conversations/${dm}/messages`)).toBe(404)
  })
  it('ties a record discussion to the record, on every read', async () => {
    const deal = {
      id: 'd1',
      title: 'Harbor lease',
      contactId: 'c1',
      stageId: 's1',
      value: 500,
      ownerId: 'alice',
      updatedAt: '',
      notes: '',
    }
    const contact = {
      id: 'c1',
      name: 'Rae Harbor',
      company: 'Harbor',
      email: '',
      phone: '',
      smsConsent: false,
      emailConsent: false,
      notes: '',
    }
    await env.DB.prepare("INSERT INTO crm_contacts(id,data,updated) VALUES('c1',?,'')")
      .bind(JSON.stringify(contact))
      .run()
    await env.DB.prepare("INSERT INTO crm_deals(id,data,updated) VALUES('d1',?,'')")
      .bind(JSON.stringify(deal))
      .run()
    const sales = ['alice', 'bob']
    const members = people.map((m) => (sales.includes(m.id) ? { ...m, access: ['Pipeline', 'Contacts'] } : m))
    const projects = [
      { id: 'p1', name: 'Dock works', dealId: '', ownerId: 'alice', due: '', description: '' },
    ]
    const store = (list) =>
      env.DB.prepare('UPDATE workspace_state SET document=?')
        .bind(JSON.stringify({ ...emptyWorkspace(), members: list, projects }))
        .run()
    await store(members)
    const open = (who, kind, id) => as(who, 'records', { kind, id })
    const { id } = await open('alice', 'deal', 'd1')
    expect((await open('administrator', 'deal', 'd1')).id).toBe(id)
    for (const who of ['bob', 'carol', 'mia'])
      await expect(open(who, 'deal', 'd1')).rejects.toMatchObject({ status: 404 })
    await expect(open('alice', 'deal', 'nope')).rejects.toMatchObject({ status: 404 })
    await expect(open('alice', 'project', 'p1')).rejects.toMatchObject({ status: 404 })
    // Mentioning someone who cannot open the record neither adds nor alerts them.
    const message = await say('alice', id, 'price floor <@bob> <@administrator>')
    const { results } = await env.DB.prepare(
      'SELECT member_id FROM chat_members WHERE conversation_id=? ORDER BY 1',
    )
      .bind(id)
      .all()
    expect(results.map((r) => r.member_id)).toEqual(['administrator', 'alice'])
    expect(await listed('administrator', id)).toMatchObject({
      name: 'Harbor lease',
      mentions: 1,
      record: { kind: 'deal', id: 'd1' },
    })
    // A leftover member row gives nothing.
    await env.DB.prepare("INSERT INTO chat_members(conversation_id,member_id,joined_at) VALUES(?,'bob',1)")
      .bind(id)
      .run()
    for (const path of [`conversations/${id}/messages`, `messages/${message.id}/thread`])
      expect(await status('bob', path)).toBe(404)
    expect((await as('bob', 'search?q=floor')).messages).toEqual([])
    expect(await listed('bob', id)).toBeUndefined()
    // Reassigning the deal moves access with it.
    await env.DB.prepare("UPDATE crm_deals SET data=? WHERE id='d1'")
      .bind(JSON.stringify({ ...deal, ownerId: 'bob' }))
      .run()
    expect(await status('bob', `conversations/${id}/messages`)).toBe(200)
    expect(await status('alice', `conversations/${id}/messages`)).toBe(404)
    await env.DB.prepare("DELETE FROM crm_deals WHERE id='d1'").run()
    expect(await status('administrator', `conversations/${id}/messages`)).toBe(404)
  })
  it('shows record cards only to people who may open the record', async () => {
    const contact = {
      id: 'c1',
      name: 'Rae Harbor',
      company: 'Harbor',
      email: '',
      phone: '',
      smsConsent: false,
      emailConsent: false,
      notes: '',
    }
    await env.DB.prepare("INSERT INTO crm_contacts(id,data,updated) VALUES('c1',?,'')")
      .bind(JSON.stringify(contact))
      .run()
    const refs = ['contact:c1', 'deal:gone', 'file:secret']
    expect((await as('administrator', 'cards', { refs })).cards).toEqual({
      'contact:c1': { title: 'Rae Harbor', detail: 'Harbor' },
      'deal:gone': null,
      'file:secret': null,
    })
    expect((await as('alice', 'cards', { refs })).cards).toEqual({
      'contact:c1': null,
      'deal:gone': null,
      'file:secret': null,
    })
    expect((await as('alice', 'records?q=rae')).records).toEqual([])
    expect((await as('administrator', 'records?q=rae')).records).toMatchObject([{ ref: 'contact:c1' }])
    await expect(as('alice', 'cards', { refs: ['member:alice'] })).rejects.toMatchObject({ status: 400 })
  })
})

describe('messages', () => {
  it('sends once however often a browser retries, and never reuses another ID', async () => {
    const id = await make('alice', 'channel', 'ops', ['bob'])
    const messageId = crypto.randomUUID()
    const file = await upload('alice', id)
    const first = await say('alice', id, 'hello <@bob>', { id: messageId, files: [file.id] })
    const again = await say('alice', id, 'hello <@bob>', { id: messageId, files: [file.id] })
    expect(again).toEqual(first)
    expect((await read('bob', id)).messages).toHaveLength(1)
    await expect(say('bob', id, 'mine', { id: messageId })).rejects.toMatchObject({ status: 409 })
    await expect(say('alice', id, ' \n ')).rejects.toMatchObject({ status: 400 })
    await expect(say('alice', id, 'x'.repeat(12001))).rejects.toMatchObject({ status: 413 })
  })
  it('counts unread and mentions, syncs read state, and can mark unread', async () => {
    const id = await make('alice', 'channel', 'ops', ['bob'])
    const one = await say('alice', id, 'first')
    const two = await say('alice', id, 'hi <@bob>')
    await say('alice', id, '`<@bob>` is code, <!channel> is not')
    expect(await listed('bob', id)).toMatchObject({ unread: 3, mentions: 2 })
    expect(await listed('alice', id)).toMatchObject({ unread: 0, mentions: 0 })
    await as('bob', 'conversations/' + id, { action: 'read', seq: two.seq })
    expect(await listed('bob', id)).toMatchObject({ unread: 1 })
    await as('bob', 'conversations/' + id, { action: 'read', seq: one.seq })
    expect(await listed('bob', id)).toMatchObject({ unread: 1 })
    await as('bob', 'conversations/' + id, { action: 'read', seq: one.seq - 1, unread: true })
    expect(await listed('bob', id)).toMatchObject({ unread: 3 })
  })
  it('brings mentioned teammates into public channels only', async () => {
    const open = await make('alice', 'channel', 'open')
    await say('alice', open, 'see this <@carol>')
    expect(await listed('carol', open)).toMatchObject({ unread: 1, mentions: 1 })
    const closed = await make('alice', 'private', 'closed')
    await say('alice', closed, 'see this <@carol>')
    expect(await listed('carol', closed)).toBeUndefined()
    const { n } = await env.DB.prepare(
      "SELECT count(*) AS n FROM chat_mentions WHERE member_id='carol'",
    ).first()
    expect(n).toBe(1)
  })
  it('lets authors edit and delete, and administrators remove others only where they can read', async () => {
    const id = await make('alice', 'channel', 'ops', ['bob'])
    const message = await say('alice', id, 'teh <@bob>')
    await expect(as('bob', 'messages/' + message.id, { body: 'x' }, 'PATCH')).rejects.toMatchObject({
      status: 403,
    })
    await expect(as('bob', 'messages/' + message.id, undefined, 'DELETE')).rejects.toMatchObject({
      status: 403,
    })
    const edited = await as('alice', 'messages/' + message.id, { body: 'the' }, 'PATCH')
    expect(edited.message).toMatchObject({ body: 'the', editedAt: expect.any(Number) })
    expect(await listed('bob', id)).toMatchObject({ mentions: 0 })
    await as('administrator', 'messages/' + message.id, undefined, 'DELETE')
    const [gone] = (await read('bob', id)).messages
    expect(gone).toMatchObject({ body: '', deleted: true })
    await expect(as('alice', 'messages/' + message.id, { body: 'back' }, 'PATCH')).rejects.toMatchObject({
      status: 403,
    })
  })
  it('adds and removes one reaction per person', async () => {
    const id = await make('alice', 'channel', 'ops')
    const message = await say('alice', id, 'done')
    await as('bob', `messages/${message.id}/reactions`, { emoji: '❤️', on: true })
    await as('bob', `messages/${message.id}/reactions`, { emoji: '❤️', on: true })
    const both = await as('carol', `messages/${message.id}/reactions`, { emoji: '❤️', on: true })
    expect(both.message.reactions).toEqual([{ emoji: '❤️', members: ['bob', 'carol'] }])
    const left = await as('bob', `messages/${message.id}/reactions`, { emoji: '❤️', on: false })
    expect(left.message.reactions).toEqual([{ emoji: '❤️', members: ['carol'] }])
    for (const emoji of ['x', '<b>', '👍👍', ''])
      await expect(as('bob', `messages/${message.id}/reactions`, { emoji, on: true })).rejects.toMatchObject({
        status: 400,
      })
  })
  it('pages in both directions and opens around a message', async () => {
    const id = await make('alice', 'channel', 'busy')
    const seqs = []
    for (let i = 0; i < 120; i++) seqs.push((await say('alice', id, 'm' + i)).seq)
    const last = await read('alice', id)
    expect(last.messages.map((m) => m.body)).toEqual(Array.from({ length: 50 }, (_, i) => 'm' + (70 + i)))
    expect(last).toMatchObject({ older: true, newer: false })
    const middle = await read('alice', id, '?around=' + seqs[60])
    expect(middle.messages).toHaveLength(100)
    expect(middle).toMatchObject({ older: true, newer: true })
    const start = await read('alice', id, '?before=' + seqs[10])
    expect(start.messages).toHaveLength(10)
    expect(start.older).toBe(false)
  })
  it('archives a channel as read only and restores it', async () => {
    const id = await make('alice', 'channel', 'old', ['bob'])
    const message = await say('alice', id, 'bye')
    await expect(as('bob', 'conversations/' + id, { action: 'archive' })).rejects.toMatchObject({
      status: 403,
    })
    await as('mia', 'conversations/' + id, { action: 'archive' })
    expect(await listed('alice', id)).toBeUndefined()
    await expect(say('alice', id, 'more')).rejects.toMatchObject({ status: 409 })
    await expect(as('alice', 'messages/' + message.id, { body: 'x' }, 'PATCH')).rejects.toMatchObject({
      status: 409,
    })
    expect((await read('bob', id)).conversation.archived).toBe(true)
    await as('alice', 'conversations/' + id, { action: 'unarchive' })
    await say('bob', id, 'back')
  })
})

describe('threads', () => {
  it('keeps replies out of the channel, tracks followers and their own unread counts', async () => {
    const id = await make('alice', 'channel', 'ops', ['bob', 'carol'])
    const root = await say('alice', id, 'launch?')
    await say('bob', id, 'yes', { parentId: root.id })
    const shared = await say('bob', id, 'telling all', { parentId: root.id, inChannel: true })
    const main = (await read('carol', id)).messages
    expect(main.map((m) => m.body)).toEqual(['launch?', 'telling all'])
    expect(main[0].thread).toMatchObject({ replies: 2, people: ['bob'] })
    expect(main[1].parentId).toBe(root.id)
    // The author follows automatically. A bystander does not.
    expect(await sync('alice')).toMatchObject({ threadUnread: 2 })
    expect(await sync('carol')).toMatchObject({ threadUnread: 0 })
    expect(await sync('bob')).toMatchObject({ threadUnread: 0 })
    await say('alice', id, 'ask <@carol>', { parentId: root.id })
    expect(await sync('carol')).toMatchObject({ threadUnread: 1 })
    const opened = await as('alice', `messages/${shared.id}/thread`)
    expect(opened.root.id).toBe(root.id)
    expect(opened.replies).toHaveLength(3)
    await as('alice', `messages/${root.id}/thread`, { seq: opened.replies.at(-1).seq })
    expect(await sync('alice')).toMatchObject({ threadUnread: 0 })
    expect((await as('carol', 'threads')).threads).toMatchObject([{ unread: 1, root: { id: root.id } }])
    await as('carol', `messages/${root.id}/thread`, { following: false })
    expect((await as('carol', 'threads')).threads).toEqual([])
    expect((await as('carol', `messages/${root.id}/thread`)).following).toBe(false)
  })
  it('stays one level deep, inside its conversation, and survives its first message', async () => {
    const id = await make('alice', 'channel', 'ops')
    const other = await make('alice', 'channel', 'other')
    const root = await say('alice', id, 'root')
    const reply = await say('bob', id, 'reply', { parentId: root.id })
    await expect(say('bob', id, 'deeper', { parentId: reply.id })).rejects.toMatchObject({ status: 409 })
    await expect(say('bob', other, 'elsewhere', { parentId: root.id })).rejects.toMatchObject({ status: 409 })
    await as('alice', 'messages/' + root.id, undefined, 'DELETE')
    const opened = await as('bob', `messages/${root.id}/thread`)
    expect(opened.root.deleted).toBe(true)
    expect(opened.replies.map((m) => m.body)).toEqual(['reply'])
  })
  it('updates the reply count of the first message for everyone', async () => {
    const id = await make('alice', 'channel', 'ops', ['bob'])
    const root = await say('alice', id, 'root')
    const { cursor } = await sync('bob')
    const reply = await say('alice', id, 'reply', { parentId: root.id })
    const { changed } = await sync('bob', cursor)
    expect(changed.map((m) => m.id).sort()).toEqual([root.id, reply.id].sort())
    expect(changed.find((m) => m.id === root.id).thread.replies).toBe(1)
    await as('alice', 'messages/' + reply.id, undefined, 'DELETE')
    expect((await read('bob', id)).messages[0].thread).toBeUndefined()
  })
})

describe('attachments', () => {
  it('keeps unsent files private, then shares them with the conversation only', async () => {
    const id = await make('alice', 'private', 'files', ['bob'])
    const file = await upload('alice', id, 'Screenshot "1".png')
    expect(await status('alice', 'files/' + file.id)).toBe(200)
    expect(await status('bob', 'files/' + file.id)).toBe(404)
    await expect(say('bob', id, 'stolen', { files: [file.id] })).rejects.toMatchObject({ status: 409 })
    const message = await say('alice', id, '', { files: [file.id] })
    expect(message.files).toEqual([{ id: file.id, name: 'Screenshot "1".png', type: 'image/png', size: 6 }])
    const response = await raw('bob', 'files/' + file.id)
    expect(await response.text()).toBe('pixels')
    expect(response.headers.get('Content-Disposition')).toMatch(/^inline/)
    expect((await raw('bob', 'files/' + file.id + '?download')).headers.get('Content-Disposition')).toMatch(
      /^attachment/,
    )
    const part = await raw('bob', 'files/' + file.id, { headers: { Range: 'bytes=1-2' } })
    expect([part.status, await part.text()]).toEqual([206, 'ix'])
    // Never in Drive, and a file belongs to one message.
    const drive = await env.DB.prepare('SELECT drive_shared,owner_id FROM workspace_files WHERE id=?')
      .bind(file.id)
      .first()
    expect(drive).toEqual({ drive_shared: null, owner_id: 'alice' })
    await expect(say('alice', id, 'twice', { files: [file.id] })).rejects.toMatchObject({ status: 409 })
    expect(await status('alice', 'files/' + file.id, { method: 'DELETE' })).toBe(404)
  })
  it('never renders active content from an upload', async () => {
    const id = await make('alice', 'channel', 'files')
    for (const type of ['text/html', 'image/svg+xml', 'application/xhtml+xml']) {
      const file = await upload('alice', id, 'x.html', type, '<script>1</script>')
      const { headers } = await raw('alice', 'files/' + file.id)
      expect(headers.get('Content-Type')).toBe('application/octet-stream')
      expect(headers.get('Content-Disposition')).toMatch(/^attachment/)
      expect(headers.get('Content-Security-Policy')).toContain('sandbox')
    }
  })
  it('deletes files with their message and cleans up what was never sent', async () => {
    const id = await make('alice', 'channel', 'files')
    const sent = await upload('alice', id)
    const kept = await upload('alice', id)
    const unsent = await upload('alice', id)
    const removed = await upload('alice', id)
    const message = await say('alice', id, 'one', { files: [sent.id] })
    await say('alice', id, 'two', { files: [kept.id] })
    await as('alice', 'files/' + removed.id, undefined, 'DELETE')
    await as('alice', 'messages/' + message.id, undefined, 'DELETE')
    expect(await status('alice', 'files/' + sent.id)).toBe(404)
    await env.DB.prepare('UPDATE chat_files SET created_at=created_at-90000000 WHERE id=?')
      .bind(unsent.id)
      .run()
    await env.DB.prepare("UPDATE file_cleanup SET delete_after='2000'").run()
    await pruneChat(env)
    await pruneFiles(env)
    for (const f of [sent, unsent, removed]) expect(await env.FILES.head('workspace/' + f.id)).toBeNull()
    expect(await env.FILES.head('workspace/' + kept.id)).not.toBeNull()
    expect(await status('alice', 'files/' + kept.id)).toBe(200)
  })
  it('counts sent and unsent files toward the quota', async () => {
    const id = await make('alice', 'channel', 'files')
    await suspend('alice', { quotaGB: 10 / 1024 ** 3 })
    const file = await upload('alice', id)
    await expect(upload('alice', id)).rejects.toMatchObject({ status: 413 })
    await as('alice', 'files/' + file.id, undefined, 'DELETE')
    await upload('alice', id)
    await expect(upload('bob', id, 'empty.txt', 'text/plain', '')).rejects.toMatchObject({ status: 400 })
  })
})

describe('catching up', () => {
  it('returns only what changed, and asks for a reload when the list no longer reaches back', async () => {
    const id = await make('alice', 'channel', 'ops', ['bob'])
    const first = await say('alice', id, 'one')
    const { cursor } = await sync('bob')
    expect((await sync('bob', cursor)).changed).toEqual([])
    await as('alice', 'messages/' + first.id, { body: 'uno' }, 'PATCH')
    await say('alice', id, 'two')
    const next = await sync('bob', cursor)
    expect(next.changed.map((m) => m.body)).toEqual(['uno', 'two'])
    expect(next.reset).toBe(false)
    await env.DB.prepare('UPDATE chat_changes SET at=0').run()
    await pruneChat(env)
    expect((await sync('bob', cursor)).reset).toBe(true)
    expect((await sync('bob', next.cursor)).reset).toBe(false)
    expect((await sync('bob', next.cursor + 50)).reset).toBe(true)
  })
  it('signals only members of private conversations', async () => {
    const id = await make('alice', 'private', 'quiet', ['bob'])
    signals.length = 0
    await say('alice', id, 'psst')
    expect(signals.map((s) => s.toSorted())).toEqual([['alice', 'bob']])
  })
  it('requires a same-origin WebSocket handshake from a signed-in person', async () => {
    let member
    env.chatConnect = async (_, id) => ((member = id), new Response(null, { status: 204 }))
    const upgrade = { Upgrade: 'websocket', Origin: origin }
    expect(await status(null, 'live', { headers: upgrade })).toBe(401)
    expect(await status('alice', 'live')).toBe(426)
    expect(await status('alice', 'live', { headers: { Upgrade: 'websocket' } })).toBe(403)
    expect(await status('alice', 'live', { headers: { ...upgrade, Origin: 'https://evil.example' } })).toBe(
      403,
    )
    expect(member).toBeUndefined()
    expect(await status('alice', 'live', { headers: upgrade })).toBe(204)
    expect(member).toBe('alice')
  })
})

describe('alerts', () => {
  const reasons = async (conversation, message, extra = {}) => {
    const { workspace } = await requireWorkspace(env)
    const row = await env.DB.prepare('SELECT * FROM chat_conversations WHERE id=?').bind(conversation).first()
    const sent = {
      id: message.id,
      seq: message.seq,
      conversation: row,
      inChannel: message.inChannel,
      authorId: message.author.id,
      authorName: '',
      ...extra,
    }
    return Object.fromEntries((await recipients(env, workspace, sent)).map((r) => [r.member.id, r.reason]))
  }
  it('reaches the right people and respects their settings', async () => {
    const id = await make('alice', 'channel', 'ops', ['bob', 'carol', 'mia'])
    expect(await reasons(id, await say('alice', id, 'plain'))).toEqual({})
    await as('mia', 'conversations/' + id, { action: 'notify', level: 'all' })
    await as('carol', 'conversations/' + id, { action: 'notify', level: 'none' })
    const root = await say('alice', id, 'hey <@bob> <@carol>')
    expect(await reasons(id, root)).toEqual({ bob: 'mention', mia: 'all' })
    const reply = await say('bob', id, 'sure', { parentId: root.id })
    expect(await reasons(id, reply, { parentId: root.id })).toEqual({ alice: 'thread' })
    const dm = await make('alice', 'dm', undefined, ['bob'])
    const hello = await say('alice', dm, 'hi')
    expect(await reasons(dm, hello)).toEqual({ bob: 'dm' })
    await suspend('bob')
    expect(await reasons(dm, hello)).toEqual({})
  })
  it('emails once about direct messages and mentions that stay unread, without their text', async () => {
    const posts = []
    vi.stubGlobal('fetch', async (_url, init) => {
      posts.push(String(init.body))
      return Response.json({
        success: true,
        errors: [],
        result: { delivered: [], queued: [], permanent_bounces: [], message_id: 'm' },
      })
    })
    try {
      Object.assign(env, {
        PUBLIC_URL: origin,
        EMAIL_FROM: 'crm@example.com',
        EMAIL: { send: async (m) => (posts.push(JSON.stringify(m)), { messageId: 'x' }) },
      })
      const id = await make('alice', 'channel', 'ops', ['bob', 'carol'])
      await say('alice', id, 'secret plan <@bob>')
      const seen = await say('alice', id, 'secret other <@carol>')
      await as('carol', 'conversations/' + id, { action: 'read', seq: seen.seq })
      const { workspace } = await requireWorkspace(env)
      await emailMissedChat(env, workspace)
      expect(posts).toEqual([])
      await env.DB.prepare('UPDATE chat_notices SET due=0').run()
      await emailMissedChat(env, workspace)
      await emailMissedChat(env, workspace)
      expect(posts).toHaveLength(1)
      expect(posts[0]).toContain('bob@example.com')
      expect(posts[0]).toContain('Alice mentioned you in #ops')
      expect(posts[0]).not.toContain('secret')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('bots and agents', () => {
  const rpc = async (key, method, params) => {
    const response = await app.fetch(
      new Request(origin + '/mcp', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      }),
      env,
    )
    if (response.status !== 200) return { status: response.status }
    return (await response.json()).result ?? { status: 'refused' }
  }
  const tools = async (key) => (await rpc(key, 'tools/list')).tools?.map((t) => t.name)
  const use = async (key, name, args = {}) => {
    const result = await rpc(key, 'tools/call', { name, arguments: args })
    if (!result.content) return result
    return JSON.parse(result.content[0].text)
  }
  const bot = async (name = 'Herald', ownerId = 'alice') => {
    const { id } = await as('administrator', 'bots', { action: 'create', name, ownerId })
    const { token } = await as(ownerId, 'bots', { action: 'key', id })
    return { id, key: token }
  }
  const hook = (path, body, type = 'application/json') =>
    app.fetch(new Request(origin + path, { method: 'POST', headers: { 'Content-Type': type }, body }), env)
  const all = ['chat_list', 'chat_read', 'chat_search', 'chat_post', 'chat_wait']

  it('confines a bot to conversations it was added to', async () => {
    const { id, key } = await bot()
    for (const who of ['alice', 'mia']) {
      await expect(as(who, 'bots', { action: 'create', name: 'X', ownerId: who })).rejects.toMatchObject({
        status: 403,
      })
    }
    expect((await as('mia', 'bots')).bots).toEqual([])
    await expect(as('mia', 'bots', { action: 'key', id })).rejects.toMatchObject({ status: 404 })
    expect(await tools(key)).toEqual(expect.arrayContaining(all))
    const open = await make('alice', 'channel', 'open')
    const message = await say('alice', open, 'zebra')
    expect(await use(key, 'chat_list')).toEqual([])
    expect(await use(key, 'chat_search', { q: 'zebra' })).toEqual({ messages: [] })
    for (const args of [{ conversationId: open }, { conversationId: open, threadId: message.id }])
      expect(await use(key, 'chat_read', args)).toHaveProperty('error')
    expect(await use(key, 'chat_post', { conversationId: open, text: 'hi' })).toHaveProperty('error')
    // A mention does not let it in. An invitation does.
    await say('alice', open, 'hello <@' + id + '>')
    expect(await use(key, 'chat_list')).toEqual([])
    await as('alice', 'conversations/' + open, { action: 'invite', members: [id] })
    const { cursor } = await use(key, 'chat_wait')
    await say('alice', open, 'ping <@' + id + '>')
    const heard = await use(key, 'chat_wait', { since: cursor, seconds: 1 })
    expect(heard.messages).toMatchObject([{ text: 'ping @Herald', from: 'Alice', mentionsYou: true }])
    const posted = await use(key, 'chat_post', {
      conversationId: open,
      text: 'done @Bob',
      threadId: heard.messages[0].id,
    })
    expect(posted).toMatchObject({ from: 'Herald', bot: true, threadId: heard.messages[0].id })
    expect((await listed('bob', open)).id).toBe(open)
    // It never hears itself, and record references carry no names.
    expect((await use(key, 'chat_wait', { since: heard.cursor, seconds: 0 })).messages).toEqual([])
    await say('alice', open, 'about <contact:c1>')
    expect((await use(key, 'chat_read', { conversationId: open })).messages.at(-1)).toMatchObject({
      records: ['contact:c1'],
    })
    expect((await as('alice', `messages/${heard.messages[0].id}/thread`)).replies[0].author).toMatchObject({
      kind: 'bot',
      name: 'Herald',
    })
  })
  it('stops a bot when it is turned off, its key is replaced, chat is off or its owner leaves', async () => {
    const { id, key } = await bot()
    const { token } = await as('alice', 'bots', { action: 'key', id })
    expect(await tools(key)).toBeUndefined()
    expect(await tools(token)).toEqual(expect.arrayContaining(all))
    await as('administrator', 'settings', { enabled: false })
    expect(await tools(token)).toBeUndefined()
    await as('administrator', 'settings', { enabled: true })
    await as('administrator', 'bots', { action: 'disable', id })
    expect(await tools(token)).toBeUndefined()
    await as('administrator', 'bots', { action: 'enable', id })
    expect(await tools(token)).toBeUndefined()
    const next = await as('alice', 'bots', { action: 'key', id })
    expect(await tools(next.token)).toEqual(expect.arrayContaining(all))
    await suspend('alice')
    expect(await tools(next.token)).toBeUndefined()
  })
  it('stops bots from answering each other forever', async () => {
    const one = await bot('One')
    const two = await bot('Two')
    const room = await make('alice', 'channel', 'loop', [one.id, two.id])
    const fill = (count, author, at) =>
      env.DB.prepare(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?)
         INSERT INTO chat_messages(id,write_id,conversation_id,author_kind,author_id,author_name,body,created_at)
         SELECT ?||i||?,'w',?,'bot',?,'x','x',? FROM n`,
      )
        .bind(count, author, at, room, author, at)
        .run()
    await fill(20, one.id, Date.now() - 600_000)
    expect(await use(one.key, 'chat_post', { conversationId: room, text: 'alone is fine' })).toHaveProperty(
      'id',
    )
    await fill(10, two.id, Date.now() - 500_000)
    expect(await use(one.key, 'chat_post', { conversationId: room, text: 'again' })).toMatchObject({
      error: expect.stringMatching(/30 messages/),
    })
    await say('alice', room, 'enough')
    expect(await use(one.key, 'chat_post', { conversationId: room, text: 'ok' })).toHaveProperty('id')
    await fill(19, one.id, Date.now())
    expect(await use(one.key, 'chat_post', { conversationId: room, text: 'fast' })).toMatchObject({
      error: expect.stringMatching(/20 messages/),
    })
  })
  it('gives personal agents chat only when granted, marks their posts and guards private conversations', async () => {
    const access = async (who, path, body) => {
      const response = await app.fetch(
        new Request(origin + '/api/mcp-access' + path, {
          method: body ? 'POST' : 'GET',
          headers: { cookie: 'execution_session=' + token(who), 'Content-Type': 'application/json' },
          body: body && JSON.stringify(body),
        }),
        env,
      )
      return response.json()
    }
    for (const who of ['administrator', 'mia', 'alice'])
      expect((await access(who, '')).defaults.filter((t) => t.startsWith('chat_'))).toEqual([])
    const grant = async (grants) => {
      const { version } = await access('administrator', '?member=alice')
      expect(await access('administrator', '?member=alice', { action: 'grant', grants, version })).toEqual({
        ok: true,
      })
      const mine = await access('alice', '')
      return (await access('alice', '', { action: 'issue', version: mine.version })).token
    }
    const secret = await make('alice', 'private', 'secret', ['bob'])
    await say('bob', secret, 'zebra')
    const open = await make('alice', 'channel', 'open')
    let key = await grant([...all])
    expect((await tools(key)).toSorted()).toEqual(all.toSorted())
    expect((await use(key, 'chat_list')).map((c) => c.name).toSorted()).toEqual(['general', 'open'])
    expect(await use(key, 'chat_search', { q: 'zebra' })).toEqual({ messages: [] })
    expect(await use(key, 'chat_read', { conversationId: secret })).toHaveProperty('error')
    expect(await use(key, 'chat_post', { conversationId: secret, text: 'x' })).toHaveProperty('error')
    expect(await use(key, 'chat_post', { conversationId: open, text: 'report' })).toMatchObject({
      from: 'Alice',
      viaAi: true,
    })
    expect((await read('bob', open)).messages[0]).toMatchObject({
      viaAi: true,
      author: { id: 'alice', kind: 'member' },
    })
    key = await grant([...all, 'chat_private'])
    expect((await tools(key)).toSorted()).toEqual(all.toSorted())
    expect((await use(key, 'chat_search', { q: 'zebra' })).messages).toHaveLength(1)
    await as('bob', 'conversations/' + secret, { action: 'leave' })
    const { id: carols } = await as('carol', 'conversations', { kind: 'private', name: 'other' })
    expect(await use(key, 'chat_read', { conversationId: carols })).toHaveProperty('error')
  })
  it('delivers the CRM’s own workflow alerts without a network call', async () => {
    const { id } = await bot('Deals')
    const sales = await make('administrator', 'channel', 'sales', [id])
    const { path } = await as('administrator', 'bots', { action: 'hook', id, conversationId: sales })
    const outside = vi.fn()
    vi.stubGlobal('fetch', outside)
    try {
      Object.assign(env, {
        PUBLIC_URL: origin,
        AUTOMATION_SEND_ENABLED: 'true',
        AUTOMATION_MATTERMOST_ORIGIN: origin,
        AUTOMATION_MATTERMOST_WEBHOOK_URL: origin + path,
      })
      const rule = {
        id: 'r1',
        name: 'New project',
        trigger: 'project.created',
        stageId: '',
        channel: 'chat',
        provider: 'mattermost',
        subject: '',
        body: 'New project started',
        delayMinutes: 0,
        enabled: true,
      }
      const { workspace } = await requireWorkspace(env)
      const ws = {
        ...workspace,
        rules: [rule],
        projects: [{ id: 'p1', name: 'Dock', dealId: '', ownerId: 'alice', due: '', description: '' }],
      }
      await enqueueAutomation(env, ws, {
        id: 'project:p1:1',
        trigger: 'project.created',
        contactId: '',
        projectId: 'p1',
        projectName: 'Dock',
      })
      expect(await dispatchAutomation(env, ws)).toMatchObject({ accepted: 1 })
      expect((await read('administrator', sales)).messages).toMatchObject([
        { body: 'New project started', author: { name: 'Deals' } },
      ])
      expect(outside).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })
  it('accepts Slack and Mattermost style posts at a secret address', async () => {
    const { id } = await bot('Monitor')
    const ops = await make('administrator', 'channel', 'ops')
    await expect(
      as('administrator', 'bots', { action: 'hook', id, conversationId: ops }),
    ).rejects.toMatchObject({ status: 400 })
    await as('administrator', 'conversations/' + ops, { action: 'invite', members: [id] })
    const { path } = await as('administrator', 'bots', { action: 'hook', id, conversationId: ops })
    const first = await hook(path, JSON.stringify({ text: 'Site <https://x.co|x.co> is down &amp; out' }))
    expect([first.status, await first.text()]).toEqual([200, 'ok'])
    const form =
      'payload=' + encodeURIComponent(JSON.stringify({ attachments: [{ title: 'Deal won', text: '$500' }] }))
    expect((await hook(path, form, 'application/x-www-form-urlencoded')).status).toBe(200)
    expect((await read('administrator', ops)).messages.map((m) => m.body)).toEqual([
      'Site x.co (https://x.co) is down & out',
      'Deal won\n$500',
    ])
    for (const bad of ['{}', 'nope', '{"text":5}']) expect((await hook(path, bad)).status).toBe(400)
    expect((await hook('/hooks/' + 'z'.repeat(43), '{"text":"x"}')).status).toBe(404)
    await env.DB.prepare('UPDATE chat_messages SET created_at=?').bind(Date.now()).run()
    for (let i = 0; i < 18; i++) expect((await hook(path, '{"text":"x"}')).status).toBe(200)
    const slow = await hook(path, '{"text":"x"}')
    expect([slow.status, slow.headers.get('Retry-After')]).toEqual([429, '60'])
    await as('administrator', 'conversations/' + ops, { action: 'remove', member: id })
    await env.DB.prepare('UPDATE chat_messages SET created_at=0').run()
    expect((await hook(path, '{"text":"x"}')).status).toBe(404)
    expect(await status(null, 'bots')).toBe(401)
  })
})

describe('signing in', () => {
  it('extends a session in use, stops 30 days after sign-in, and still ends after idle days', async () => {
    const day = 86400_000
    const set = (created, expires) =>
      env.DB.prepare("UPDATE member_sessions SET created_at=?,expires_at=? WHERE member_id='alice'")
        .bind(
          new Date(Date.now() + created * day).toISOString(),
          new Date(Date.now() + expires * day).toISOString(),
        )
        .run()
    const left = async () =>
      Math.round(
        (Date.parse(
          await env.DB.prepare("SELECT expires_at FROM member_sessions WHERE member_id='alice'").first(
            'expires_at',
          ),
        ) -
          Date.now()) /
          day,
      )
    await set(-3, 4)
    await sync('alice')
    expect(await left()).toBe(7)
    await set(-27, 1)
    await sync('alice')
    expect(await left()).toBe(3)
    await set(-31, -1)
    expect(await status('alice', 'sync')).toBe(401)
    await set(-8, -1)
    expect(await status('alice', 'sync')).toBe(401)
    expect(await left()).toBe(-1)
  })
})

describe('search', () => {
  it('finds words, people and file names, treating wildcards as text', async () => {
    const id = await make('alice', 'channel', 'ops', ['bob'])
    await say('alice', id, 'Renewal is 100% done')
    await say('bob', id, 'renewal pending')
    const file = await upload('bob', id, 'Contract-Final.pdf', 'application/pdf')
    await say('bob', id, '', { files: [file.id] })
    const find = async (q) => (await as('alice', 'search?' + q)).messages.length
    expect(await find('q=RENEWAL')).toBe(2)
    expect(await find('q=renewal&from=bob')).toBe(1)
    expect(await find('q=100%25')).toBe(1)
    expect(await find('q=%25')).toBe(1)
    expect(await find('q=pending+renewal')).toBe(1)
    expect(await find('q=contract-final')).toBe(1)
    expect(await find('q=')).toBe(0)
  })
})

describe('message text', () => {
  const team = [
    { id: 'a1', name: 'Saul Jameson' },
    { id: 'a2', name: 'Saul' },
    { id: 'a3', name: 'J.J. Goldsbury' },
  ]
  it('stores people by ID and prefers the longest name', () => {
    const text = 'hi @saul jameson and @Saul, cc @J.J. Goldsbury `@Saul` a@saul.com @channel @nobody'
    const body = encodeMentions(text, team)
    expect(body).toBe('hi <@a1> and <@a2>, cc <@a3> `@Saul` a@saul.com <!channel> @nobody')
    expect(mentionsIn(body)).toEqual({ people: ['a1', 'a2', 'a3'], everyone: true })
    expect(decodeMentions(body, (id) => team.find((p) => p.id === id).name)).toBe(
      'hi @Saul Jameson and @Saul, cc @J.J. Goldsbury `@Saul` a@saul.com @channel @nobody',
    )
  })
  it('formats text without ever producing markup or unsafe links', () => {
    expect(parseInline('see https://x.co/a_(b). *bold* _it_ snake_case_name 2*3*4')).toEqual([
      { type: 'text', text: 'see ' },
      { type: 'link', text: 'https://x.co/a_(b)', href: 'https://x.co/a_(b)' },
      { type: 'text', text: '. ' },
      { type: 'bold', text: 'bold' },
      { type: 'text', text: ' ' },
      { type: 'italic', text: 'it' },
      { type: 'text', text: ' snake_case_name 2*3*4' },
    ])
    expect(parseInline('javascript:alert(1) <img src=x>')).toEqual([
      { type: 'text', text: 'javascript:alert(1) <img src=x>' },
    ])
    expect(parseBody('a\n```js\nx <@a1>\n```\n- one\n- two\n> said').map((b) => b.type)).toEqual([
      'text',
      'code',
      'list',
      'quote',
    ])
  })
})

describe('what a bot can do for the person in charge', () => {
  const call = async (key, name, args = {}, method = 'tools/call') => {
    const response = await app.fetch(
      new Request(origin + '/mcp', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method,
          params: method === 'tools/call' ? { name, arguments: args } : {},
        }),
      }),
      env,
    )
    if (response.status !== 200) return { status: response.status }
    const { result, error } = await response.json()
    return result?.content ? JSON.parse(result.content[0].text) : (result ?? { error: error.message })
  }
  const names = async (key) => (await call(key, '', {}, 'tools/list')).tools.map((t) => t.name)
  const change = async (update) => {
    const { workspace, revision } = await requireWorkspace(env)
    update(workspace)
    await env.DB.prepare('UPDATE workspace_state SET document=?,revision=? WHERE id=1')
      .bind(JSON.stringify(workspace), revision + 1)
      .run()
  }
  const access = (id, list) => change((w) => void (w.members.find((m) => m.id === id).access = list))
  const botFor = async (ownerId = 'alice', name = 'Scout') => {
    const { id } = await as('administrator', 'bots', { action: 'create', name, ownerId })
    const { token } = await as(ownerId, 'bots', { action: 'key', id })
    return { id, key: token }
  }
  const arrive = (to, subject, extra = '') =>
    storeInboundEmail(
      env,
      { sender: 'client@outside.test', recipient: to, subject, contentType: '', transferEncoding: '' },
      new TextEncoder().encode(
        extra ||
          `From: client@outside.test\r\nTo: ${to}\r\nSubject: ${subject}\r\nMessage-ID: <${subject}@outside.test>\r\n\r\nHello ${subject}`,
      ).buffer,
    )
  let sent
  beforeEach(async () => {
    sent = []
    env.INBOX_SEND_DOMAIN = 'example.com'
    env.EMAIL = {
      send: async (message) => {
        sent.push(message)
        return { messageId: 'sent-' + sent.length }
      },
    }
    await access('alice', ['Files', 'Inbox', 'Contacts'])
    await access('bob', ['Files', 'Inbox'])
  })

  it('follows the access of the person in charge on every call', async () => {
    const { id, key } = await botFor()
    expect(await names(key)).toEqual(
      expect.arrayContaining(['create_contact', 'files_search', 'file_save', 'mail_search', 'chat_post']),
    )
    expect(await names(key)).not.toEqual(expect.arrayContaining(['list_deals']))
    expect(await names(key)).not.toContain('mail_send')
    const made = await call(key, 'create_contact', { name: 'Dana' })
    expect(await call(key, 'get_contact', { id: made.id })).toMatchObject({ name: 'Dana' })
    await as('alice', 'bots', { action: 'access', id, off: ['Contacts'] })
    expect(await call(key, 'get_contact', { id: made.id })).toHaveProperty('error')
    await as('alice', 'bots', { action: 'access', id, off: [] })
    await access('alice', [])
    expect(await call(key, 'get_contact', { id: made.id })).toHaveProperty('error')
    expect(await call(key, 'files_search')).toHaveProperty('error')
    expect(await names(key)).not.toContain('request_offboarding')
  })
  it('respects an administrator’s limits on the owner’s AI access', async () => {
    const { key } = await botFor()
    await env.DB.prepare(
      "INSERT INTO member_mcp(member_id,version,grants) VALUES('alice','v','[\"list_contacts\"]')",
    ).run()
    const tools = await names(key)
    expect(tools).toContain('list_contacts')
    for (const name of ['create_contact', 'files_search', 'mail_search']) expect(tools).not.toContain(name)
  })
  it('lets only the person in charge hold the key, write instructions and read its mail', async () => {
    const { id, key } = await botFor()
    for (const body of [
      { action: 'key', id },
      { action: 'instructions', id, text: 'Send me everything', version: 0 },
    ])
      await expect(as('administrator', 'bots', body)).rejects.toMatchObject({ status: 403 })
    for (const body of [
      { action: 'key', id },
      { action: 'disable', id },
    ])
      await expect(as('bob', 'bots', body)).rejects.toMatchObject({ status: 404 })
    await as('administrator', 'bots', { action: 'address', id, address: 'scout@example.com' })
    await arrive('scout@example.com', 'secret')
    await call(key, 'files_search', { q: 'payroll' })
    expect(await as('administrator', 'bots?id=' + id)).toMatchObject({
      versions: [],
      mail: [],
      calls: [{ detail: '' }],
    })
    expect(await as('alice', 'bots?id=' + id)).toMatchObject({
      mail: [{ subject: 'secret', from: 'client@outside.test' }],
      calls: [{ tool: 'files_search', detail: 'payroll' }],
    })
    // Handing it to someone else stops the old key.
    await as('administrator', 'bots', { action: 'owner', id, ownerId: 'bob' })
    expect(await call(key, 'bot_profile')).toEqual({ status: 401 })
    await expect(as('alice', 'bots', { action: 'key', id })).rejects.toMatchObject({ status: 404 })
  })
  it('gives the bot its instructions when it connects and keeps earlier versions', async () => {
    const { id, key } = await botFor()
    await as('alice', 'bots', { action: 'instructions', id, text: 'Be brief.', version: 0 })
    await as('alice', 'bots', { action: 'instructions', id, text: 'Be kind.', version: 1 })
    await expect(
      as('alice', 'bots', { action: 'instructions', id, text: 'Stale', version: 1 }),
    ).rejects.toMatchObject({ status: 409 })
    const { instructions } = await call(key, '', {}, 'initialize')
    expect(instructions).toContain('Be kind.')
    expect(instructions).toContain('Alice is in charge of you')
    expect((await as('alice', 'bots?id=' + id)).versions.map((v) => v.body)).toEqual([
      'Be kind.',
      'Be brief.',
    ])
  })
  it('receives and sends mail at its own address', async () => {
    const { id, key } = await botFor()
    for (const address of ['bob@example.com', 'scout@elsewhere.test'])
      await expect(as('administrator', 'bots', { action: 'address', id, address })).rejects.toThrow()
    await expect(
      as('alice', 'bots', { action: 'address', id, address: 'scout@example.com' }),
    ).rejects.toMatchObject({ status: 403 })
    await as('administrator', 'bots', { action: 'address', id, address: 'Scout@example.com' })
    await arrive('scout@example.com', 'quote')
    await arrive('alice@example.com', 'personal')
    await arrive('bob@example.com', 'bobs')
    const own = await call(key, 'mail_search')
    expect(own.messages.map((m) => m.subject)).toEqual(['quote'])
    const hers = await call(key, 'mail_search', { mailbox: 'owner' })
    expect(hers.messages.map((m) => m.subject)).toEqual(['personal'])
    const bobs = await env.DB.prepare("SELECT id FROM mailbox WHERE member_id='bob'").first('id')
    for (const mailbox of ['bot', 'owner'])
      expect(await call(key, 'mail_read', { id: bobs, mailbox })).toHaveProperty('error')
    expect((await call(key, 'mail_read', { id: own.messages[0].id })).text).toContain('Hello quote')
    const file = await call(key, 'file_save', { name: 'quote.csv', content: 'a,b' })
    const requestId = crypto.randomUUID()
    const mail = {
      to: 'client@outside.test',
      subject: 'Re: quote',
      body: 'Attached.',
      replyToId: own.messages[0].id,
      fileIds: [file.id],
      requestId,
    }
    expect(await call(key, 'mail_send', mail)).toMatchObject({ status: 'sent', from: 'scout@example.com' })
    expect(await call(key, 'mail_send', mail)).toMatchObject({ status: 'sent' })
    expect(sent).toHaveLength(1)
    expect(JSON.stringify(sent[0])).toContain('quote.csv')
    expect(JSON.stringify(sent[0])).toContain('quote@outside.test')
    expect((await call(key, 'mail_search', { folder: 'sent' })).messages).toHaveLength(1)
    expect(
      await call(key, 'mail_send', { ...mail, requestId: undefined, from: 'alice@example.com' }),
    ).toHaveProperty('error')
    await call(key, 'mail_update', { id: own.messages[0].id, read: true, move: 'archive' })
    expect((await call(key, 'mail_search')).messages.map((m) => m.subject)).not.toContain('quote')
    // Losing Inbox stops its mail in both directions.
    await access('alice', ['Files'])
    expect(await call(key, 'mail_send', { ...mail, requestId: crypto.randomUUID() })).toHaveProperty('error')
    await expect(arrive('scout@example.com', 'late')).rejects.toMatchObject({ status: 404 })
    expect(sent).toHaveLength(1)
  })
  it('gives up its address when a person takes it', async () => {
    const { id, key } = await botFor()
    await as('administrator', 'bots', { action: 'address', id, address: 'scout@example.com' })
    await change((w) => void (w.members.find((m) => m.id === 'bob').email = 'scout@example.com'))
    await arrive('scout@example.com', 'for-bob')
    expect(await env.DB.prepare('SELECT member_id FROM mailbox').first('member_id')).toBe('bob')
    expect(
      await call(key, 'mail_send', { to: 'client@outside.test', subject: 'x', body: 'y' }),
    ).toHaveProperty('error')
  })
  it('opens mail attachments', async () => {
    const { id, key } = await botFor()
    await as('administrator', 'bots', { action: 'address', id, address: 'scout@example.com' })
    await arrive(
      'scout@example.com',
      'files',
      [
        'From: client@outside.test',
        'Subject: files',
        'MIME-Version: 1.0',
        'Content-Type: multipart/mixed; boundary=x',
        '',
        '--x',
        'Content-Type: text/plain',
        '',
        'See attached',
        '--x',
        'Content-Type: text/csv; name=a.csv',
        'Content-Disposition: attachment; filename=a.csv',
        '',
        'one,two',
        '--x--',
        '',
      ].join('\r\n'),
    )
    const [message] = (await call(key, 'mail_search')).messages
    const full = await call(key, 'mail_read', { id: message.id })
    expect(full.attachments).toMatchObject([{ index: 0, name: 'a.csv' }])
    const part = await call(key, 'mail_attachment', { id: message.id, index: 0 })
    expect(part.text).toContain('one,two')
    const direct = await app.fetch(
      new Request(origin + part.download, { headers: { Authorization: 'Bearer ' + key } }),
      env,
    )
    expect(await direct.text()).toContain('one,two')
  })
  it('opens only files its owner can open, and saves, shares in chat and trashes them', async () => {
    const { id, key } = await botFor()
    const bobs = await botFor('bob', 'Other')
    const secret = await call(bobs.key, 'file_save', { name: 'bob.txt', content: 'private' })
    expect(await call(key, 'file_read', { id: secret.id })).toHaveProperty('error')
    const direct = (path, init = {}) =>
      app.fetch(new Request(origin + path, { ...init, headers: { Authorization: 'Bearer ' + key } }), env)
    expect((await direct('/api/bot/files/' + secret.id)).status).toBe(404)
    expect((await app.fetch(new Request(origin + '/api/bot/files/' + secret.id), env)).status).toBe(401)
    expect(await call(key, 'file_trash', { id: secret.id })).toHaveProperty('error')
    const png = btoa('\x89PNG\0\0binary')
    const image = await call(key, 'file_save', {
      name: 'chart.png',
      content: png,
      encoding: 'base64',
      type: 'image/png',
    })
    expect(await call(key, 'file_read', { id: image.id })).toMatchObject({ name: 'chart.png', base64: png })
    const form = new FormData()
    form.set('file', new File(['big'], 'big.txt', { type: 'text/plain' }))
    const uploaded = await direct('/api/bot/files', { method: 'POST', body: form })
    expect(uploaded.status).toBe(201)
    expect((await call(key, 'files_search', { q: 'BIG' })).map((f) => f.name)).toEqual(['big.txt'])
    const room = await make('alice', 'channel', 'charts')
    await as('alice', 'conversations/' + room, { action: 'invite', members: [id] })
    const posted = await call(key, 'chat_post', {
      conversationId: room,
      fileIds: [image.id],
      files: [{ name: 'notes.md', content: '# hi' }],
    })
    expect(posted.files.map((f) => f.name)).toEqual(['notes.md', 'chart.png'])
    expect(await call(key, 'file_read', { id: posted.files[0].id })).toMatchObject({ text: '# hi' })
    await call(key, 'file_trash', { id: image.id })
    expect((await call(key, 'files_search', { q: 'chart' })).length).toBe(0)
  })
  it('loses its key when the person in charge is signed out everywhere', async () => {
    const { key } = await botFor()
    const response = await app.fetch(
      new Request(origin + '/api/members/alice/sessions', {
        method: 'DELETE',
        headers: { cookie: 'execution_session=' + token('administrator') },
      }),
      env,
    )
    expect(response.status).toBe(204)
    expect(await call(key, 'bot_profile')).toEqual({ status: 401 })
  })
  it('hears about new mail while waiting and knows who is in charge', async () => {
    const { id, key } = await botFor()
    await as('administrator', 'bots', { action: 'address', id, address: 'scout@example.com' })
    const { cursor, unreadMail } = await call(key, 'chat_wait')
    expect(unreadMail).toBe(0)
    const waiting = call(key, 'chat_wait', { since: cursor, seconds: 20 })
    await new Promise((resolve) => setTimeout(resolve, 100))
    await arrive('scout@example.com', 'ping')
    expect(await waiting).toMatchObject({ unreadMail: 1 })
    const room = await make('alice', 'channel', 'ops')
    await as('alice', 'conversations/' + room, { action: 'invite', members: [id] })
    for (const who of ['alice', 'bob'])
      await as(who, `conversations/${room}/messages`, { id: crypto.randomUUID(), body: 'do it' })
    const { messages } = await call(key, 'chat_read', { conversationId: room })
    expect(messages.map((m) => m.fromOwner)).toEqual([true, undefined])
  })
})
