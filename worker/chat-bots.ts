import type { Member } from '../src/model'
import { requireAdmin } from './auth'
import { digest, HttpError, json, newToken, readBody, readJsonObject, requiredText } from './http'
import { requireWorkspace, type AuthContext, type Env } from './platform'
import { chatEnabled, conversationFor, type ChatAuth } from './chat-access'

interface BotRow {
  id: string
  name: string
  owner_id: string
  token_hash: string | null
  hook_hash: string | null
  hook_conversation: string | null
  active: number
  created_at: number
  last_used: number | null
}
const perMinute = 20
const botRun = 30

// A bot acts with an empty member record: no modules, no records, only its own conversations.
async function botAuth(env: Env, column: 'token_hash' | 'hook_hash', token: string) {
  const hash = await digest(token)
  const bot = await env.DB.prepare(`SELECT * FROM chat_bots WHERE ${column}=? AND active=1`)
    .bind(hash)
    .first<BotRow>()
  if (!bot || !(await chatEnabled(env))) return null
  const state = await requireWorkspace(env)
  // Suspending the responsible person stops their bots.
  if (!state.workspace.members.some((m) => m.id === bot.owner_id && m.active)) return null
  const member: Member = {
    id: bot.id,
    name: bot.name,
    email: '',
    role: 'member',
    access: [],
    quotaGB: 0,
    active: true,
  }
  const auth: ChatAuth = {
    member,
    state,
    sessionHash: '',
    chat: {
      bot: true,
      guard: {
        sql: `EXISTS(SELECT 1 FROM chat_settings WHERE id=1 AND enabled=1)
          AND EXISTS(SELECT 1 FROM chat_bots WHERE id=? AND ${column}=? AND active=1)`,
        params: [bot.id, hash],
      },
    },
  }
  if (!bot.last_used || Date.now() - bot.last_used > 60_000)
    await env.DB.prepare('UPDATE chat_bots SET last_used=? WHERE id=?').bind(Date.now(), bot.id).run()
  return { auth, conversation: bot.hook_conversation }
}
export async function identifyBot(env: Env, token: string) {
  return /^exa_bot_[\w-]{43}$/.test(token) ? ((await botAuth(env, 'token_hash', token))?.auth ?? null) : null
}
export async function hookBot(env: Env, token: string) {
  return /^[\w-]{43}$/.test(token) ? botAuth(env, 'hook_hash', token) : null
}

export class TooManyPosts extends HttpError {
  constructor(message: string) {
    super(429, message)
  }
}
export async function checkBotPace(env: Env, botId: string, conversationId: string) {
  const now = Date.now()
  const [recent, run] = await env.DB.batch<{ n: number; bots: number }>([
    env.DB.prepare('SELECT count(*) AS n FROM chat_messages WHERE author_id=? AND created_at>?').bind(
      botId,
      now - 60_000,
    ),
    // Bots answering each other stop until a person joins in. One bot posting alone is not a loop.
    env.DB.prepare(
      `SELECT count(*) AS n,count(DISTINCT author_id) AS bots FROM (SELECT author_id FROM chat_messages
       WHERE conversation_id=? AND author_kind='bot' AND created_at>? AND seq>coalesce((SELECT max(seq) FROM chat_messages
       WHERE conversation_id=? AND author_kind='member'),0) UNION ALL SELECT ?)`,
    ).bind(conversationId, now - 3600_000, conversationId, botId),
  ])
  if (recent.results[0].n >= perMinute)
    throw new TooManyPosts('Bots can post 20 messages a minute. Wait a minute.')
  if (run.results[0].bots > 1 && run.results[0].n > botRun)
    throw new TooManyPosts('Bots have posted 30 messages here in a row. Wait for a person to reply.')
}

export async function activeBots(env: Env) {
  const { results } = await env.DB.prepare(
    'SELECT id,name FROM chat_bots WHERE active=1 ORDER BY name COLLATE NOCASE',
  ).all<{ id: string; name: string }>()
  return results
}
export async function botsRoute(request: Request, env: Env, auth: AuthContext) {
  requireAdmin(auth)
  if (request.method === 'GET') {
    const { results } = await env.DB.prepare(
      'SELECT * FROM chat_bots ORDER BY name COLLATE NOCASE',
    ).all<BotRow>()
    return json({
      bots: results.map((b) => ({
        id: b.id,
        name: b.name,
        ownerId: b.owner_id,
        active: !!b.active,
        hasKey: !!b.token_hash,
        hookConversation: b.hook_hash ? b.hook_conversation : null,
        lastUsed: b.last_used,
      })),
    })
  }
  if (request.method !== 'POST') throw new HttpError(405, 'Use GET or POST.')
  const input = await readJsonObject(request)
  const signedIn =
    'EXISTS(SELECT 1 FROM member_sessions WHERE token_hash=? AND revoked_at IS NULL AND expires_at>?)'
  const session = [auth.sessionHash, new Date().toISOString()]
  const people = auth.state.workspace.members
  if (input.action === 'create') {
    const name = requiredText(input.name, 'bot name', 60)
    if (people.some((m) => m.name.trim().toLowerCase() === name.toLowerCase()))
      throw new HttpError(409, 'A teammate has this name. Choose another.')
    if (!people.some((m) => m.id === input.ownerId && m.active))
      throw new HttpError(400, 'Choose who is responsible for this bot.')
    const id = 'bot-' + crypto.randomUUID()
    const saved = await env.DB.prepare(
      `INSERT OR IGNORE INTO chat_bots(id,name,owner_id,created_at) SELECT ?,?,?,? WHERE ${signedIn}`,
    )
      .bind(id, name, input.ownerId as string, Date.now(), ...session)
      .run()
    if (saved.meta.changes !== 1) throw new HttpError(409, 'A bot with this name already exists.')
    return json({ id }, 201)
  }
  const id = requiredText(input.id, 'bot', 100)
  const update = async (sql: string, ...params: (string | number | null)[]) => {
    const saved = await env.DB.prepare(`UPDATE chat_bots SET ${sql} WHERE id=? AND ${signedIn}`)
      .bind(...params, id, ...session)
      .run()
    if (saved.meta.changes !== 1) throw new HttpError(404, 'This bot is unavailable.')
  }
  switch (input.action) {
    case 'key': {
      const token = 'exa_bot_' + newToken()
      await update('token_hash=?', await digest(token))
      return json({ token })
    }
    case 'hook': {
      const conversation = await conversationFor(
        env,
        auth,
        requiredText(input.conversationId, 'conversation', 100),
      )
      const inside = await env.DB.prepare(
        'SELECT 1 FROM chat_members WHERE conversation_id=? AND member_id=?',
      )
        .bind(conversation.id, id)
        .first()
      if (!inside) throw new HttpError(400, 'Add the bot to this conversation first.')
      const token = newToken()
      await update('hook_hash=?,hook_conversation=?', await digest(token), conversation.id)
      return json({ path: '/hooks/' + token })
    }
    // Turning a bot off also discards its key and address, so turning it on again starts fresh.
    case 'disable':
      await update('active=0,token_hash=NULL,hook_hash=NULL,hook_conversation=NULL')
      return json({ ok: true })
    case 'enable':
      await update('active=1')
      return json({ ok: true })
    default:
      throw new HttpError(400, 'Choose a bot action.')
  }
}

// Slack and Mattermost senders post JSON, or the same JSON in a "payload" form field.
export async function hookText(request: Request) {
  const raw = new TextDecoder().decode(await readBody(request, 64_000))
  let data: unknown
  try {
    const form = request.headers
      .get('Content-Type')
      ?.toLowerCase()
      .startsWith('application/x-www-form-urlencoded')
    data = JSON.parse(form ? (new URLSearchParams(raw).get('payload') ?? '') : raw)
  } catch {
    throw new HttpError(400, 'Send JSON with a text field.')
  }
  const { text, attachments } = (data ?? {}) as { text?: unknown; attachments?: unknown }
  const parts = [text]
  if (Array.isArray(attachments))
    for (const a of attachments.slice(0, 10)) parts.push(a?.title, a?.text ?? a?.fallback)
  const body = parts.filter((p): p is string => typeof p === 'string' && !!p.trim()).join('\n')
  if (!body) throw new HttpError(400, 'Send JSON with a text field.')
  return body
    .replace(/<(https?:\/\/[^|>\s]+)\|([^>]+)>/g, '$2 ($1)')
    .replace(/<(https?:\/\/[^>\s]+)>/g, '$1')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
    .slice(0, 11_000)
}
