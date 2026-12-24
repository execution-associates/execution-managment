import {
  channelName,
  limits,
  mentionsIn,
  type ChatMessage,
  type ChatSync,
  type Conversation,
  type NotifyLevel,
  type RecordKind,
} from '../src/team-chat'
import { requireAdmin } from './auth'
import { HttpError, json, readJsonObject, requiredText } from './http'
import type { AuthContext, Env } from './platform'
import {
  active,
  activeArgs,
  chatEnabled,
  conversationFor,
  guardOf,
  missing,
  scopeOf,
  signal,
  visible,
  visibleTo,
  type ChatAuth,
} from './chat-access'
import { activeBots, botsRoute, checkBotPace, hookBot, hookText, TooManyPosts } from './chat-bots'
import { attachFiles, chatFile, readyFiles, removeFiles, uploadChatFile } from './chat-files'
import { liveRoute } from './chat-live'
import { announce } from './chat-notify'
import { cards, openDiscussion, pickRecords } from './chat-records'
import { deviceRoute } from './mail-push'

interface MessageRow {
  seq: number
  id: string
  conversation_id: string
  parent_id: string | null
  in_channel: number
  author_kind: 'member' | 'bot'
  author_id: string
  author_name: string
  via_ai: number
  body: string
  created_at: number
  edited_at: number | null
  deleted_at: number | null
}
const messageFields = `m.seq,m.id,m.conversation_id,m.parent_id,m.in_channel,m.author_kind,m.author_id,m.author_name,
  m.via_ai,m.body,m.created_at,m.edited_at,m.deleted_at`
const from = 'FROM chat_messages m JOIN chat_conversations c ON c.id=m.conversation_id'
const oneEmoji = new RegExp('^\\p{RGI_Emoji}$', 'v')
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[\w.-]{1,100}$/.test(value)
const uuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(value)
const whole = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

// Callers must pass rows that already passed the visible rule.
async function hydrate(env: Env, rows: MessageRow[]): Promise<ChatMessage[]> {
  if (!rows.length) return []
  const ids = JSON.stringify(rows.map((r) => r.id))
  const wanted = 'IN (SELECT value FROM json_each(?))'
  const [reactions, files, threads] = await env.DB.batch<Record<string, string & number>>([
    env.DB.prepare(
      `SELECT message_id,emoji,member_id FROM chat_reactions WHERE message_id ${wanted} ORDER BY created_at,member_id`,
    ).bind(ids),
    env.DB.prepare(
      `SELECT message_id,id,name,media_type,size FROM chat_files WHERE message_id ${wanted} ORDER BY position`,
    ).bind(ids),
    env.DB.prepare(
      `SELECT parent_id,author_id,count(*) AS replies,max(created_at) AS last FROM chat_messages
       WHERE parent_id ${wanted} AND deleted_at IS NULL GROUP BY parent_id,author_id ORDER BY last DESC`,
    ).bind(ids),
  ])
  const messages = new Map<string, ChatMessage>()
  for (const r of rows)
    messages.set(r.id, {
      id: r.id,
      seq: r.seq,
      conversationId: r.conversation_id,
      ...(r.parent_id ? { parentId: r.parent_id } : {}),
      inChannel: !!r.in_channel,
      author: { kind: r.author_kind, id: r.author_id, name: r.author_name },
      ...(r.via_ai ? { viaAi: true as const } : {}),
      body: r.body,
      createdAt: r.created_at,
      ...(r.edited_at ? { editedAt: r.edited_at } : {}),
      ...(r.deleted_at ? { deleted: true as const } : {}),
      reactions: [],
      files: [],
    })
  for (const row of reactions.results) {
    const list = messages.get(row.message_id)!.reactions
    const found = list.find((x) => x.emoji === row.emoji)
    if (found) found.members.push(row.member_id)
    else list.push({ emoji: row.emoji, members: [row.member_id] })
  }
  for (const row of files.results)
    messages
      .get(row.message_id)!
      .files.push({ id: row.id, name: row.name, type: row.media_type, size: row.size })
  for (const row of threads.results) {
    const message = messages.get(row.parent_id)!
    const thread = (message.thread ??= { replies: 0, lastAt: 0, people: [] })
    thread.replies += row.replies
    thread.lastAt = Math.max(thread.lastAt, row.last)
    if (thread.people.length < 5) thread.people.push(row.author_id)
  }
  return [...messages.values()]
}

const recordTitle = `CASE c.record_kind WHEN 'contact' THEN (SELECT name FROM crm_contacts WHERE id=c.record_id)
  WHEN 'deal' THEN (SELECT json_extract(data,'$.title') FROM crm_deals WHERE id=c.record_id) END`
const projectName = (auth: AuthContext, id: string) =>
  auth.state.workspace.projects.find((p) => p.id === id)?.name ?? 'Record'
const joinEveryone = (env: Env, memberId: string) =>
  env.DB.prepare(
    `INSERT INTO chat_members(conversation_id,member_id,joined_at,read_seq)
     SELECT id,?,?,coalesce((SELECT max(seq) FROM chat_messages),0)
     FROM chat_conversations WHERE everyone=1 AND archived_at IS NULL
     AND NOT EXISTS(SELECT 1 FROM chat_members WHERE conversation_id=chat_conversations.id AND member_id=?)`,
  ).bind(memberId, Date.now(), memberId)

const threadUnread = `(SELECT count(*) FROM chat_messages r WHERE r.parent_id=t.root_id AND r.seq>t.read_seq
  AND r.author_id<>t.member_id AND r.deleted_at IS NULL)`

async function sync(env: Env, auth: AuthContext, since: number | null) {
  const me = auth.member.id
  const batch = await env.DB.batch<Record<string, number & string>>([
    joinEveryone(env, me),
    env.DB.prepare(
      `SELECT c.*,j.read_seq,j.notify,${recordTitle} AS record_title,
        (SELECT json_group_array(member_id) FROM chat_members WHERE conversation_id=c.id) AS people,
        coalesce((SELECT max(seq) FROM chat_messages WHERE conversation_id=c.id AND in_channel=1),0) AS last_seq,
        (SELECT count(*) FROM (SELECT 1 FROM chat_messages m WHERE m.conversation_id=c.id AND m.in_channel=1
          AND m.seq>j.read_seq AND m.author_id<>j.member_id AND m.deleted_at IS NULL LIMIT 100)) AS unread,
        (SELECT count(DISTINCT n.message_id) FROM chat_mentions n JOIN chat_messages m ON m.id=n.message_id
          WHERE n.conversation_id=c.id AND n.member_id IN (j.member_id,'*') AND n.seq>j.read_seq
          AND m.in_channel=1 AND m.author_id<>j.member_id) AS mentions
       FROM chat_members j JOIN chat_conversations c ON c.id=j.conversation_id
       WHERE j.member_id=? AND c.archived_at IS NULL AND ${visible} ORDER BY c.name COLLATE NOCASE,c.id`,
    ).bind(me, scopeOf(auth)),
    env.DB.prepare(
      `SELECT coalesce(sum(${threadUnread}),0) AS n FROM chat_threads t JOIN chat_messages m ON m.id=t.root_id
       JOIN chat_conversations c ON c.id=m.conversation_id WHERE t.member_id=? AND t.following=1 AND ${visible}`,
    ).bind(me, scopeOf(auth)),
    env.DB.prepare('SELECT coalesce(max(seq),0) AS cursor,coalesce(min(seq),0) AS oldest FROM chat_changes'),
    env.DB.prepare(
      `SELECT DISTINCT ${messageFields} FROM chat_changes h JOIN chat_messages m ON m.id=h.message_id
       JOIN chat_conversations c ON c.id=m.conversation_id WHERE h.seq>? AND ${visible} ORDER BY m.seq LIMIT 201`,
    ).bind(since ?? Number.MAX_SAFE_INTEGER, scopeOf(auth)),
  ])
  const [, list, threads, range, changed] = batch.map((b) => b.results)
  const { cursor, oldest } = range[0] as unknown as { cursor: number; oldest: number }
  const reset =
    since !== null && (changed.length > 200 || since > cursor || (oldest > 0 && since + 1 < oldest))
  const result: ChatSync = {
    revision: auth.state.revision,
    bots: await activeBots(env),
    cursor,
    conversations: list.map((row): Conversation => ({
      id: row.id,
      kind: row.kind as Conversation['kind'],
      name: row.kind === 'record' ? row.record_title || projectName(auth, row.record_id) : row.name,
      ...(row.record_kind ? { record: { kind: row.record_kind as RecordKind, id: row.record_id } } : {}),
      topic: row.topic,
      everyone: !!row.everyone,
      archived: false,
      joined: true,
      notify: row.notify as NotifyLevel,
      createdBy: row.created_by,
      members: JSON.parse(row.people),
      unread: row.unread,
      mentions: row.mentions,
      readSeq: row.read_seq,
      lastSeq: row.last_seq,
    })),
    threadUnread: threads[0].n,
    changed: reset ? [] : await hydrate(env, changed as unknown as MessageRow[]),
    reset,
  }
  return json(result)
}

async function browse(env: Env, auth: AuthContext) {
  const { results } = await env.DB.prepare(
    `SELECT c.id,c.name,c.topic,c.archived_at,(SELECT count(*) FROM chat_members WHERE conversation_id=c.id) AS people,
      EXISTS(SELECT 1 FROM chat_members WHERE conversation_id=c.id AND member_id=?) AS joined
     FROM chat_conversations c WHERE c.kind='channel' ORDER BY c.archived_at IS NOT NULL,c.name COLLATE NOCASE LIMIT 500`,
  )
    .bind(auth.member.id)
    .all<{
      id: string
      name: string
      topic: string
      archived_at: number | null
      people: number
      joined: number
    }>()
  return json({
    channels: results.map(({ archived_at, joined, ...row }) => ({
      ...row,
      archived: archived_at !== null,
      joined: !!joined,
    })),
  })
}

async function invited(env: Env, auth: AuthContext, ids: unknown, max: number = limits.people) {
  const active = new Set([
    ...auth.state.workspace.members.filter((m) => m.active).map((m) => m.id),
    ...(await activeBots(env)).map((b) => b.id),
  ])
  if (!Array.isArray(ids) || ids.length > max || ids.some((id) => !active.has(id)))
    throw new HttpError(400, 'Choose up to ' + max + ' active teammates.')
  return [...new Set(ids as string[])]
}
function cleanName(value: unknown) {
  const name = channelName(typeof value === 'string' ? value : '')
  if (!name || name.length > limits.name)
    throw new HttpError(400, 'Use a channel name of up to 60 letters, numbers or dashes.')
  return name
}
function cleanTopic(value: unknown) {
  if (value === undefined) return ''
  if (typeof value !== 'string' || value.length > limits.topic)
    throw new HttpError(400, 'Keep the description under 250 characters.')
  return value.trim()
}
async function createConversation(request: Request, env: Env, auth: AuthContext) {
  const body = await readJsonObject(request)
  const { member } = auth
  const kind = body.kind
  const id = crypto.randomUUID()
  let name = '',
    topic = '',
    key: string | null = null
  let people: string[]
  if (kind === 'dm') {
    people = [...new Set([member.id, ...(await invited(env, auth, body.members))])].sort()
    key = 'dm:' + people.join(',')
  } else if (kind === 'channel' || kind === 'private') {
    name = cleanName(body.name)
    topic = cleanTopic(body.topic)
    people = [...new Set([member.id, ...(await invited(env, auth, body.members ?? []))])]
    if (kind === 'channel') key = 'name:' + name
  } else throw new HttpError(400, 'Choose a channel, private channel or direct message.')
  const now = Date.now()
  const [created] = await env.DB.batch([
    env.DB.prepare(
      `INSERT OR IGNORE INTO chat_conversations(id,kind,name,topic,unique_key,created_by,created_at)
       SELECT ?,?,?,?,?,?,? WHERE ${active}`,
    ).bind(id, kind, name, topic, key, member.id, now, ...activeArgs(auth)),
    env.DB.prepare(
      `INSERT INTO chat_members(conversation_id,member_id,joined_at) SELECT ?,value,? FROM json_each(?)
       WHERE EXISTS(SELECT 1 FROM chat_conversations WHERE id=?)`,
    ).bind(id, now, JSON.stringify(people), id),
  ])
  if (created.meta.changes === 1) {
    await signal(env, { id, kind })
    return json({ id }, 201)
  }
  if (kind === 'dm') {
    const existing = await env.DB.prepare('SELECT id FROM chat_conversations WHERE unique_key=?')
      .bind(key)
      .first<string>('id')
    if (existing) return json({ id: existing })
  }
  throw new HttpError(409, 'A channel with this name already exists. It may be archived.')
}

async function changeConversation(request: Request, env: Env, auth: AuthContext, id: string) {
  const body = await readJsonObject(request)
  const c = await conversationFor(env, auth, id)
  const me = auth.member.id
  const args = activeArgs(auth)
  const channel = c.kind === 'channel' || c.kind === 'private'
  const refuse = () => new HttpError(400, 'This action is unavailable for this conversation.')
  const manager = c.created_by === me || auth.member.role !== 'member'
  const join = (people: string[]) =>
    env.DB.prepare(
      `INSERT OR IGNORE INTO chat_members(conversation_id,member_id,joined_at,read_seq)
       SELECT ?,value,?,coalesce((SELECT max(seq) FROM chat_messages),0) FROM json_each(?)
       WHERE ${active} AND EXISTS(SELECT 1 FROM chat_conversations c WHERE c.id=? AND c.archived_at IS NULL AND ${visible})`,
    ).bind(id, Date.now(), JSON.stringify(people), ...args, id, scopeOf(auth))
  switch (body.action) {
    case 'join':
      if (c.kind !== 'channel' && c.kind !== 'record') throw refuse()
      await join([me]).run()
      break
    case 'invite':
      if (!channel) throw refuse()
      await join(await invited(env, auth, body.members, 100)).run()
      break
    case 'leave':
    case 'remove': {
      const target = body.action === 'leave' ? me : body.member
      if ((!channel && (c.kind !== 'record' || target !== me)) || c.everyone || !identifier(target))
        throw refuse()
      if (target !== me && !manager)
        throw new HttpError(403, 'Only the channel creator, managers and administrators can remove people.')
      // A private channel that nobody can open could never be reached again.
      if (c.kind === 'private') {
        const left = await env.DB.prepare(
          'SELECT count(*) AS n FROM chat_members WHERE conversation_id=? AND member_id<>?',
        )
          .bind(id, target)
          .first<number>('n')
        if (!left) throw new HttpError(409, 'You are the last person here. Archive the channel instead.')
      }
      await env.DB.prepare(`DELETE FROM chat_members WHERE conversation_id=? AND member_id=? AND ${active}`)
        .bind(id, target, ...args)
        .run()
      await signal(env, c, [target])
      return json({ ok: true })
    }
    case 'edit': {
      if (!channel || (c.kind === 'private' && !c.joined)) throw refuse()
      const name = body.name === undefined ? c.name : cleanName(body.name)
      const topic = body.topic === undefined ? c.topic : cleanTopic(body.topic)
      if (name !== c.name && !manager)
        throw new HttpError(
          403,
          'Only the channel creator, managers and administrators can rename a channel.',
        )
      const saved = await env.DB.prepare(
        `UPDATE OR IGNORE chat_conversations SET name=?,topic=?,unique_key=? WHERE id=? AND ${active}`,
      )
        .bind(name, topic, c.kind === 'channel' ? 'name:' + name : null, id, ...args)
        .run()
      if (!saved.meta.changes) throw new HttpError(409, 'A channel with this name already exists.')
      break
    }
    case 'archive':
    case 'unarchive':
      if (!channel || c.everyone) throw refuse()
      if (!manager)
        throw new HttpError(
          403,
          'Only the channel creator, managers and administrators can archive a channel.',
        )
      await env.DB.prepare(`UPDATE chat_conversations SET archived_at=? WHERE id=? AND ${active}`)
        .bind(body.action === 'archive' ? Date.now() : null, id, ...args)
        .run()
      break
    case 'notify':
      if (!['default', 'all', 'mentions', 'none'].includes(body.level as string)) throw refuse()
      await env.DB.prepare(
        `UPDATE chat_members SET notify=? WHERE conversation_id=? AND member_id=? AND ${active}`,
      )
        .bind(body.level as string, id, me, ...args)
        .run()
      await env.chatSignal?.([me]).catch(() => {})
      return json({ ok: true })
    case 'read':
      if (!whole(body.seq)) throw new HttpError(400, 'Choose a message.')
      // Marking as unread moves the marker back. Ordinary reading only moves it forward.
      await env.DB.prepare(
        `UPDATE chat_members SET read_seq=${body.unread === true ? '?' : 'max(read_seq,?)'}
         WHERE conversation_id=? AND member_id=? AND ${active}`,
      )
        .bind(
          Math.min(
            body.seq,
            (await env.DB.prepare('SELECT coalesce(max(seq),0) AS n FROM chat_messages').first<number>('n'))!,
          ),
          id,
          me,
          ...args,
        )
        .run()
      await env.chatSignal?.([me]).catch(() => {})
      return json({ ok: true })
    default:
      throw refuse()
  }
  await signal(env, c)
  return json({ ok: true })
}

export async function listMessages(env: Env, auth: ChatAuth, id: string, query: URLSearchParams) {
  const c = await conversationFor(env, auth, id)
  const number = (key: string) => {
    const value = query.get(key)
    if (value === null) return null
    if (!/^\d{1,15}$/.test(value)) throw new HttpError(400, 'Invalid message position.')
    return Number(value)
  }
  const page = async (condition: string, args: number[], order: 'ASC' | 'DESC') => {
    const { results } = await env.DB.prepare(
      `SELECT ${messageFields} ${from} WHERE m.conversation_id=? AND m.in_channel=1 AND ${visible} ${condition}
       ORDER BY m.seq ${order} LIMIT ${limits.page + 1}`,
    )
      .bind(id, scopeOf(auth), ...args)
      .all<MessageRow>()
    const more = results.length > limits.page
    const rows = results.slice(0, limits.page)
    return { rows: order === 'DESC' ? rows.reverse() : rows, more }
  }
  const before = number('before'),
    after = number('after'),
    around = number('around')
  let rows: MessageRow[],
    older = false,
    newer = false
  if (around !== null) {
    const [past, next] = await Promise.all([
      page('AND m.seq<=?', [around], 'DESC'),
      page('AND m.seq>?', [around], 'ASC'),
    ])
    rows = [...past.rows, ...next.rows]
    older = past.more
    newer = next.more
  } else if (after !== null) {
    const next = await page('AND m.seq>?', [after], 'ASC')
    rows = next.rows
    newer = next.more
  } else {
    const past = await page(before === null ? '' : 'AND m.seq<?', before === null ? [] : [before], 'DESC')
    rows = past.rows
    older = past.more
  }
  const title =
    c.kind === 'record'
      ? await env.DB.prepare(`SELECT ${recordTitle} AS title FROM chat_conversations c WHERE c.id=?`)
          .bind(c.id)
          .first<string>('title')
      : ''
  return {
    conversation: {
      id: c.id,
      kind: c.kind,
      name: c.kind === 'record' ? title || projectName(auth, c.record_id!) : c.name,
      ...(c.record_kind ? { record: { kind: c.record_kind, id: c.record_id } } : {}),
      topic: c.topic,
      joined: !!c.joined,
      archived: c.archived_at !== null,
    },
    messages: await hydrate(env, rows),
    older,
    newer,
  }
}

async function messageRow(env: Env, auth: ChatAuth, id: string) {
  const row = await env.DB.prepare(
    `SELECT ${messageFields},c.kind,c.archived_at ${from} WHERE m.id=? AND ${visible}`,
  )
    .bind(id, scopeOf(auth))
    .first<MessageRow & { kind: string; archived_at: number | null }>()
  if (!row) throw new HttpError(404, 'This message is unavailable.')
  return row
}

export async function post(
  env: Env,
  auth: ChatAuth,
  conversationId: string,
  input: Record<string, unknown>,
  later?: (work: Promise<unknown>) => void,
): Promise<ChatMessage> {
  const { member } = auth
  const body = typeof input.body === 'string' ? input.body.replace(/\r\n?/g, '\n').trim() : ''
  const files = input.files ?? []
  if (!uuid(input.id)) throw new HttpError(400, 'A message ID is required.')
  if (body.length > limits.body) throw new HttpError(413, 'Messages can have up to 12,000 characters.')
  if (
    !Array.isArray(files) ||
    files.length > limits.files ||
    !files.every(uuid) ||
    new Set(files).size !== files.length
  )
    throw new HttpError(400, 'Attach up to ' + limits.files + ' files.')
  if (!body && !files.length) throw new HttpError(400, 'Write a message or attach a file.')
  if (input.parentId !== undefined && !uuid(input.parentId))
    throw new HttpError(400, 'Choose a message to reply to.')
  const parent = input.parentId as string | undefined
  const id = input.id
  const c = await conversationFor(env, auth, conversationId)
  if (auth.chat?.bot) await checkBotPace(env, member.id, c.id)
  const gate = guardOf(auth)
  const inChannel = !parent || input.inChannel === true
  const writeId = crypto.randomUUID()
  const now = Date.now()
  const ready = readyFiles(files, conversationId, member.id)
  const written = 'EXISTS(SELECT 1 FROM chat_messages WHERE id=? AND write_id=?)'
  const mark = [id, writeId]
  const mentioned = mentionsIn(body)
  const named = auth.state.workspace.members.filter((m) => m.active && mentioned.people.includes(m.id))
  // A record discussion only ever reaches people who can open the record.
  const people = (c.kind === 'record' ? await visibleTo(env, auth.state.workspace, c.id, named) : named).map(
    (m) => m.id,
  )
  const [saved] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO chat_messages(id,write_id,conversation_id,parent_id,in_channel,author_kind,via_ai,author_id,author_name,body,created_at)
       SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE ${gate.sql}
       AND EXISTS(SELECT 1 FROM chat_conversations c WHERE c.id=? AND c.archived_at IS NULL AND ${visible})
       AND (? IS NULL OR EXISTS(SELECT 1 FROM chat_messages WHERE id=? AND conversation_id=? AND parent_id IS NULL))
       AND ${ready.sql} ON CONFLICT(id) DO NOTHING`,
    ).bind(
      id,
      writeId,
      conversationId,
      parent ?? null,
      +inChannel,
      auth.chat?.bot ? 'bot' : 'member',
      +!!auth.chat?.viaAi,
      member.id,
      member.name,
      body,
      now,
      ...gate.params,
      conversationId,
      scopeOf(auth),
      parent ?? null,
      parent ?? null,
      conversationId,
      ...ready.params,
    ),
    ...attachFiles(env, files, id, writeId),
    // Posting in a public channel joins it. Mentioning a teammate there brings them in too.
    env.DB.prepare(
      `INSERT OR IGNORE INTO chat_members(conversation_id,member_id,joined_at,read_seq)
       SELECT ?,value,?,(SELECT seq-1 FROM chat_messages WHERE id=?) FROM json_each(?)
       WHERE ${written} AND EXISTS(SELECT 1 FROM chat_conversations WHERE id=? AND kind IN ('channel','record'))`,
    ).bind(conversationId, now, id, JSON.stringify([member.id, ...people]), ...mark, conversationId),
    // Only people who can read the conversation are mentioned.
    env.DB.prepare(
      `INSERT INTO chat_mentions(message_id,member_id,conversation_id,seq)
       SELECT m.id,p.value,m.conversation_id,m.seq FROM chat_messages m,json_each(?) p WHERE m.id=? AND m.write_id=?
       AND (p.value='*' OR EXISTS(SELECT 1 FROM chat_members WHERE conversation_id=m.conversation_id AND member_id=p.value))`,
    ).bind(
      JSON.stringify([
        ...people,
        // A mention never adds a bot. Someone inside has to invite it.
        ...mentioned.people.filter((p) => p.startsWith('bot-')),
        ...(mentioned.everyone ? ['*'] : []),
      ]),
      ...mark,
    ),
    ...(parent
      ? [
          env.DB.prepare(
            `INSERT INTO chat_threads(root_id,member_id,read_seq) SELECT ?,author_id,seq FROM chat_messages
             WHERE id=? AND author_kind='member' AND author_id<>? AND ${written} ON CONFLICT DO NOTHING`,
          ).bind(parent, parent, member.id, ...mark),
          env.DB.prepare(
            `INSERT INTO chat_threads(root_id,member_id,read_seq)
             SELECT ?,n.member_id,(SELECT seq-1 FROM chat_messages WHERE id=?) FROM chat_mentions n
             WHERE n.message_id=? AND n.member_id NOT IN ('*',?) AND ${written}
             ON CONFLICT(root_id,member_id) DO UPDATE SET following=1`,
          ).bind(parent, id, id, member.id, ...mark),
          env.DB.prepare(
            `INSERT INTO chat_threads(root_id,member_id,read_seq) SELECT ?,?,seq FROM chat_messages WHERE id=? AND write_id=?
             ON CONFLICT(root_id,member_id) DO UPDATE SET following=1`,
          ).bind(parent, member.id, ...mark),
        ]
      : []),
    changes(env, [id, ...(parent ? [parent] : [])], conversationId, written, mark),
  ])
  if (saved.meta.changes !== 1) {
    // A retry after a lost reply finds its own message and must not post twice.
    const existing = await env.DB.prepare('SELECT author_id,conversation_id FROM chat_messages WHERE id=?')
      .bind(id)
      .first<{ author_id: string; conversation_id: string }>()
    if (existing?.author_id !== member.id || existing.conversation_id !== conversationId) {
      if (existing) throw new HttpError(409, 'This message ID is already used.')
      if (c.archived_at) throw new HttpError(409, 'This channel is archived.')
      if (parent) await messageRow(env, auth, parent)
      throw new HttpError(
        409,
        files.length ? 'An attachment expired. Remove it and add it again.' : 'Try sending again.',
      )
    }
  }
  const [message] = await hydrate(env, [await messageRow(env, auth, id)])
  if (saved.meta.changes === 1) {
    await signal(env, c)
    // The message is saved. A failed alert must not make the sender think otherwise.
    await announce(
      env,
      auth.state.workspace,
      {
        id,
        seq: message.seq,
        conversation: c,
        ...(parent ? { parentId: parent } : {}),
        inChannel,
        authorId: member.id,
        authorName: member.name,
      },
      later,
    ).catch(() => console.error('Chat alert failed.'))
  }
  return message
}
function changes(
  env: Env,
  ids: string[],
  conversationId: string,
  condition: string,
  args: (string | number)[],
) {
  return env.DB.prepare(
    `INSERT INTO chat_changes(conversation_id,message_id,at) SELECT ?,value,? FROM json_each(?) WHERE ${condition}`,
  ).bind(conversationId, Date.now(), JSON.stringify(ids), ...args)
}

async function editMessage(request: Request, env: Env, auth: AuthContext, id: string) {
  const row = await messageRow(env, auth, id)
  if (row.author_kind !== 'member' || row.author_id !== auth.member.id || row.deleted_at)
    throw new HttpError(403, 'You can only edit your own messages.')
  if (row.archived_at) throw new HttpError(409, 'This channel is archived.')
  const input = await readJsonObject(request, 64_000)
  const body = requiredText(input.body, 'message', limits.body).replace(/\r\n?/g, '\n')
  const mentioned = mentionsIn(body)
  const people = JSON.stringify([...mentioned.people, ...(mentioned.everyone ? ['*'] : [])])
  const writeId = crypto.randomUUID()
  const written = 'EXISTS(SELECT 1 FROM chat_messages WHERE id=? AND write_id=?)'
  const [saved] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE chat_messages SET body=?,edited_at=?,write_id=? WHERE id=? AND author_id=? AND deleted_at IS NULL AND ${active}`,
    ).bind(body, Date.now(), writeId, id, auth.member.id, ...activeArgs(auth)),
    env.DB.prepare(
      `DELETE FROM chat_mentions WHERE message_id=? AND member_id NOT IN (SELECT value FROM json_each(?)) AND ${written}`,
    ).bind(id, people, id, writeId),
    env.DB.prepare(
      `INSERT OR IGNORE INTO chat_mentions(message_id,member_id,conversation_id,seq)
       SELECT m.id,p.value,m.conversation_id,m.seq FROM chat_messages m,json_each(?) p WHERE m.id=? AND m.write_id=?
       AND (p.value='*' OR EXISTS(SELECT 1 FROM chat_members WHERE conversation_id=m.conversation_id AND member_id=p.value))`,
    ).bind(people, id, writeId),
    changes(env, [id], row.conversation_id, written, [id, writeId]),
  ])
  if (saved.meta.changes !== 1) throw new HttpError(409, 'This message changed. Try again.')
  await signal(env, { id: row.conversation_id, kind: row.kind })
  const [message] = await hydrate(env, [await messageRow(env, auth, id)])
  return json({ message })
}
async function deleteMessage(env: Env, auth: AuthContext, id: string) {
  const row = await messageRow(env, auth, id)
  const own = row.author_kind === 'member' && row.author_id === auth.member.id
  if (!own && auth.member.role !== 'admin') throw new HttpError(403, 'You can only delete your own messages.')
  const writeId = crypto.randomUUID()
  const written = 'EXISTS(SELECT 1 FROM chat_messages WHERE id=? AND write_id=?)'
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE chat_messages SET body='',deleted_at=?,write_id=? WHERE id=? AND deleted_at IS NULL AND ${active}`,
    ).bind(Date.now(), writeId, id, ...activeArgs(auth)),
    ...removeFiles(env, id),
    env.DB.prepare(`DELETE FROM chat_mentions WHERE message_id=? AND ${written}`).bind(id, id, writeId),
    env.DB.prepare(`DELETE FROM chat_reactions WHERE message_id=? AND ${written}`).bind(id, id, writeId),
    changes(env, [id, ...(row.parent_id ? [row.parent_id] : [])], row.conversation_id, written, [
      id,
      writeId,
    ]),
  ])
  await signal(env, { id: row.conversation_id, kind: row.kind })
  return json({ ok: true })
}
async function react(request: Request, env: Env, auth: AuthContext, id: string) {
  const row = await messageRow(env, auth, id)
  const { emoji, on } = await readJsonObject(request)
  if (typeof emoji !== 'string' || emoji.length > 32 || !oneEmoji.test(emoji) || typeof on !== 'boolean')
    throw new HttpError(400, 'Choose an emoji.')
  if (row.deleted_at || row.archived_at) throw new HttpError(409, 'This message can no longer be changed.')
  const me = auth.member.id
  await env.DB.batch([
    on
      ? env.DB.prepare(
          `INSERT OR IGNORE INTO chat_reactions(message_id,member_id,emoji,created_at) SELECT ?,?,?,? WHERE ${active}
           AND (SELECT count(DISTINCT emoji) FROM chat_reactions WHERE message_id=? AND emoji<>?)<30`,
        ).bind(id, me, emoji, Date.now(), ...activeArgs(auth), id, emoji)
      : env.DB.prepare(
          `DELETE FROM chat_reactions WHERE message_id=? AND member_id=? AND emoji=? AND ${active}`,
        ).bind(id, me, emoji, ...activeArgs(auth)),
    changes(env, [id], row.conversation_id, active, activeArgs(auth)),
  ])
  await signal(env, { id: row.conversation_id, kind: row.kind })
  const [message] = await hydrate(env, [await messageRow(env, auth, id)])
  return json({ message })
}

export async function threadMessages(env: Env, auth: ChatAuth, id: string) {
  let root = await messageRow(env, auth, id)
  // A link to a reply opens its thread.
  if (root.parent_id) root = await messageRow(env, auth, root.parent_id)
  const [replies, state] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare(
      `SELECT ${messageFields} ${from} WHERE m.parent_id=? AND ${visible} ORDER BY m.seq DESC LIMIT 1000`,
    ).bind(root.id, scopeOf(auth)),
    env.DB.prepare('SELECT following,read_seq FROM chat_threads WHERE root_id=? AND member_id=?').bind(
      root.id,
      auth.member.id,
    ),
  ])
  const [first, ...rest] = await hydrate(env, [
    root,
    ...(replies.results as unknown as MessageRow[]).reverse(),
  ])
  const mine = state.results[0]
  return { root: first, replies: rest, following: !!mine?.following, readSeq: mine?.read_seq ?? 0 }
}
async function listThreads(env: Env, auth: AuthContext) {
  const me = auth.member.id
  const { results } = await env.DB.prepare(
    `SELECT ${messageFields},${threadUnread} AS unread,
      (SELECT max(seq) FROM chat_messages r WHERE r.parent_id=t.root_id) AS latest
     FROM chat_threads t JOIN chat_messages m ON m.id=t.root_id JOIN chat_conversations c ON c.id=m.conversation_id
     WHERE t.member_id=? AND t.following=1 AND ${visible} AND latest IS NOT NULL
     ORDER BY unread>0 DESC,latest DESC LIMIT 100`,
  )
    .bind(me, scopeOf(auth))
    .all<MessageRow & { unread: number }>()
  const roots = await hydrate(env, results)
  return json({ threads: roots.map((root, i) => ({ root, unread: results[i].unread })) })
}
async function threadState(request: Request, env: Env, auth: AuthContext, id: string) {
  const root = await messageRow(env, auth, id)
  if (root.parent_id) throw new HttpError(400, 'Choose the first message of the thread.')
  const input = await readJsonObject(request)
  const me = auth.member.id
  if (typeof input.following === 'boolean')
    await env.DB.prepare(
      `INSERT INTO chat_threads(root_id,member_id,following,read_seq)
       SELECT ?,?,?,coalesce((SELECT max(seq) FROM chat_messages WHERE parent_id=?),0) WHERE ${active}
       ON CONFLICT(root_id,member_id) DO UPDATE SET following=excluded.following`,
    )
      .bind(id, me, +input.following, id, ...activeArgs(auth))
      .run()
  else if (whole(input.seq))
    await env.DB.prepare(
      `UPDATE chat_threads SET read_seq=max(read_seq,min(?,coalesce((SELECT max(seq) FROM chat_messages WHERE parent_id=?),0)))
       WHERE root_id=? AND member_id=? AND ${active}`,
    )
      .bind(input.seq, id, id, me, ...activeArgs(auth))
      .run()
  else throw new HttpError(400, 'Choose a thread action.')
  await env.chatSignal?.([me]).catch(() => {})
  return json({ ok: true })
}

export async function searchMessages(env: Env, auth: ChatAuth, query: URLSearchParams) {
  // SQLite lower() only folds ASCII, so fold the same letters here.
  const terms = (query.get('q') ?? '')
    .replace(/[A-Z]/g, (letter) => letter.toLowerCase())
    .split(/\s+/)
    .filter(Boolean)
  const author = query.get('from'),
    inside = query.get('in'),
    before = query.get('before')
  if (terms.length > 8 || terms.join(' ').length > 200) throw new HttpError(400, 'Use a shorter search.')
  if ((author && !identifier(author)) || (inside && !uuid(inside)) || (before && !/^\d{1,15}$/.test(before)))
    throw new HttpError(400, 'Invalid search filter.')
  if (!terms.length && !author) return { messages: [], more: false }
  const { results } = await env.DB.prepare(
    `SELECT ${messageFields},c.kind AS conversation_kind ${from} WHERE ${visible} AND m.deleted_at IS NULL
     ${terms
       .map(
         () =>
           '\n AND (instr(lower(m.body),?)>0 OR EXISTS(SELECT 1 FROM chat_files f WHERE f.message_id=m.id AND instr(lower(f.name),?)>0))',
       )
       .join('')}
     ${author ? 'AND m.author_id=?' : ''} ${inside ? 'AND m.conversation_id=?' : ''} ${before ? 'AND m.seq<?' : ''}
     ORDER BY m.seq DESC LIMIT 31`,
  )
    .bind(
      scopeOf(auth),
      ...terms.flatMap((t) => [t, t]),
      ...(author ? [author] : []),
      ...(inside ? [inside] : []),
      ...(before ? [Number(before)] : []),
    )
    .all<MessageRow>()
  return { messages: await hydrate(env, results.slice(0, 30)), more: results.length > 30 }
}

async function settings(request: Request, env: Env, auth: AuthContext) {
  if (request.method === 'GET') return json({ enabled: await chatEnabled(env) })
  if (request.method !== 'POST') throw new HttpError(405, 'Use GET or POST.')
  requireAdmin(auth)
  const { enabled } = await readJsonObject(request)
  if (typeof enabled !== 'boolean') throw new HttpError(400, 'Choose on or off.')
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE chat_settings SET enabled=? WHERE id=1 AND EXISTS(SELECT 1 FROM member_sessions
       WHERE token_hash=? AND revoked_at IS NULL AND expires_at>?)`,
    ).bind(+enabled, auth.sessionHash, new Date().toISOString()),
    env.DB.prepare(
      `INSERT OR IGNORE INTO chat_conversations(id,kind,name,topic,everyone,unique_key,created_by,created_at)
       SELECT ?,'channel','general','Company-wide news and questions',1,'name:general',?,?
       WHERE NOT EXISTS(SELECT 1 FROM chat_conversations WHERE everyone=1) AND EXISTS(SELECT 1 FROM chat_settings WHERE enabled=1)`,
    ).bind(crypto.randomUUID(), auth.member.id, Date.now()),
  ])
  await signal(env, null)
  return json({ enabled: await chatEnabled(env) })
}

export async function chatRoute(
  request: Request,
  env: Env,
  auth: AuthContext,
  pathname: string,
  ctx?: ExecutionContext,
) {
  const path = pathname.slice('/api/chat/'.length)
  const query = new URL(request.url).searchParams
  if (path === 'settings') return settings(request, env, auth)
  if (!(await chatEnabled(env))) throw new HttpError(403, 'Chat is off for this workspace.')
  const { method } = request
  const later = ctx && ((work: Promise<unknown>) => ctx.waitUntil(work))
  const only = (...allowed: string[]) => {
    if (!allowed.includes(method)) throw new HttpError(405, 'Use ' + allowed.join(' or ') + '.')
  }
  if (path === 'live') return liveRoute(request, env, auth)
  if (path === 'sync') {
    only('GET')
    const since = query.get('since')
    if (since !== null && !/^\d{1,15}$/.test(since)) throw new HttpError(400, 'Invalid position.')
    return sync(env, auth, since === null ? null : Number(since))
  }
  if (path === 'channels') {
    only('GET')
    return browse(env, auth)
  }
  if (path === 'threads') {
    only('GET')
    return listThreads(env, auth)
  }
  if (path === 'search') {
    only('GET')
    return json(await searchMessages(env, auth, query))
  }
  if (path === 'bots') return botsRoute(request, env, auth)
  if (path === 'device') return deviceRoute(request, env, auth, 'chat_devices')
  if (path === 'cards') {
    only('POST')
    return cards(request, env, auth)
  }
  if (path === 'records') {
    only('GET', 'POST')
    return method === 'GET' ? pickRecords(env, auth, query) : openDiscussion(request, env, auth)
  }
  if (path === 'conversations') {
    only('POST')
    return createConversation(request, env, auth)
  }
  const [, kind, id, part] = /^(conversations|messages|files)\/([\da-f-]{36})(?:\/(\w+))?$/.exec(path) ?? []
  if (!uuid(id)) throw missing()
  if (kind === 'files' && !part) return chatFile(request, env, auth, id)
  if (kind === 'conversations') {
    if (!part) {
      only('POST')
      return changeConversation(request, env, auth, id)
    }
    if (part === 'messages') {
      only('GET', 'POST')
      return method === 'GET'
        ? json(await listMessages(env, auth, id, query))
        : json({ message: await post(env, auth, id, await readJsonObject(request, 64_000), later) }, 201)
    }
    if (part === 'files') {
      only('POST')
      return uploadChatFile(request, env, auth, id)
    }
  }
  if (kind === 'messages') {
    if (!part) {
      only('PATCH', 'DELETE')
      return method === 'PATCH' ? editMessage(request, env, auth, id) : deleteMessage(env, auth, id)
    }
    if (part === 'reactions') {
      only('POST')
      return react(request, env, auth, id)
    }
    if (part === 'thread') {
      only('GET', 'POST')
      return method === 'GET'
        ? json(await threadMessages(env, auth, id))
        : threadState(request, env, auth, id)
    }
  }
  throw missing()
}

// New messages from others, by position. Used by agents that wait for work.
export async function messagesAfter(env: Env, auth: ChatAuth, since: number | null) {
  const [last, rows] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare('SELECT coalesce(max(seq),0) AS n FROM chat_messages'),
    env.DB.prepare(
      `SELECT ${messageFields} ${from} WHERE m.seq>? AND m.author_id<>? AND m.deleted_at IS NULL AND ${visible}
       ORDER BY m.seq LIMIT 50`,
    ).bind(since ?? Number.MAX_SAFE_INTEGER, auth.member.id, scopeOf(auth)),
  ])
  const messages = rows.results as unknown as MessageRow[]
  // A full page may have more behind it, so continue from its end.
  const cursor = messages.length === 50 ? messages[49].seq : Number(last.results[0].n)
  return { cursor, messages: await hydrate(env, messages) }
}

// The posting address for alert services. The secret in the path is the only credential.
export async function hookRoute(
  request: Request,
  env: Env,
  token: string,
  later?: (work: Promise<unknown>) => void,
) {
  const reply = (status: number, text: string, headers?: HeadersInit) =>
    new Response(text, {
      status,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
    })
  if (request.method !== 'POST') return reply(405, 'Use POST.', { Allow: 'POST' })
  try {
    await postToHook(env, token, await hookText(request), later)
    return reply(200, 'ok')
  } catch (error) {
    if (error instanceof TooManyPosts) return reply(429, error.message, { 'Retry-After': '60' })
    if (error instanceof HttpError) return reply(error.status, error.message)
    throw error
  }
}
export async function postToHook(
  env: Env,
  token: string,
  text: string,
  later?: (work: Promise<unknown>) => void,
) {
  const hook = await hookBot(env, token)
  if (!hook?.conversation) throw new HttpError(404, 'This address is unavailable.')
  await post(env, hook.auth, hook.conversation, { id: crypto.randomUUID(), body: text }, later)
}
