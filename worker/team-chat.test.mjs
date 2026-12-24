import { mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localFiles, openDatabase } from '../vm/storage.mjs'
import { emptyWorkspace } from '../src/model'
import { decodeMentions, encodeMentions, mentionsIn, parseBody, parseInline } from '../src/team-chat'
import app from './index'
import { digest } from './http'
import { pruneFiles } from './files'
import { pruneChat } from './chat-files'
import { emailMissedChat, recipients } from './chat-notify'
import { requireWorkspace } from './platform'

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
