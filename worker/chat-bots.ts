import { mailAddress } from '../src/mail-compose'
import { permissions } from '../src/mcp-policy'
import { botGroups } from '../src/team-chat'
import type { Member, Workspace } from '../src/model'
import { requireAdmin } from './auth'
import { canAccess } from './access'
import { routing } from './mail-routes'
import { toolsFor, type PersonalGrant } from './member-mcp'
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
  address: string | null
  off: string
}
export interface Bot {
  id: string
  name: string
  // The bot in chat, the bot's own mailbox, and the person whose access it works with.
  chat: ChatAuth
  mail: AuthContext | null
  owner: AuthContext
  grant: PersonalGrant
  off: string[]
  instructions: string
}
const perMinute = 20
const botRun = 30

// The bot as chat and mail see it: a member of nothing but its own conversations and mailbox.
function botMember(bot: BotRow, owner: Member, workspace: Workspace, routes: string[]): Member {
  // A person or group given the same address later keeps it.
  const taken =
    !bot.address ||
    routes.includes(bot.address) ||
    workspace.members.some((m) => m.email.trim().toLowerCase() === bot.address)
  return {
    id: bot.id,
    name: bot.name,
    email: taken ? '' : bot.address!,
    role: 'member',
    access: !taken && canAccess(owner, 'Inbox') ? ['Inbox'] : [],
    quotaGB: owner.quotaGB,
    active: true,
  }
}
const inCharge = (workspace: Workspace, bot: BotRow) =>
  workspace.members.find((m) => m.id === bot.owner_id && m.active)
const routed = async (env: Env) => (await routing(env)).routes.map((r) => r.address)
export async function botMembers(env: Env, workspace: Workspace) {
  const { results } = await env.DB.prepare(
    'SELECT * FROM chat_bots WHERE active=1 AND address IS NOT NULL',
  ).all<BotRow>()
  if (!results.length) return []
  const routes = await routed(env)
  return results.flatMap((bot) => {
    const owner = inCharge(workspace, bot)
    const member = owner && botMember(bot, owner, workspace, routes)
    return member?.email ? [member] : []
  })
}
async function botAuth(env: Env, column: 'token_hash' | 'hook_hash', token: string) {
  const hash = await digest(token)
  const bot = await env.DB.prepare(`SELECT * FROM chat_bots WHERE ${column}=? AND active=1`)
    .bind(hash)
    .first<BotRow>()
  if (!bot || !(await chatEnabled(env))) return null
  const state = await requireWorkspace(env)
  // Suspending the person in charge stops their bots.
  const owner = inCharge(state.workspace, bot)
  if (!owner) return null
  const member = botMember(bot, owner, state.workspace, bot.address ? await routed(env) : [])
  const guard = {
    sql: `EXISTS(SELECT 1 FROM chat_settings WHERE id=1 AND enabled=1)
      AND EXISTS(SELECT 1 FROM chat_bots WHERE id=? AND ${column}=? AND owner_id=? AND active=1)`,
    params: [bot.id, hash, owner.id],
  }
  const chat: ChatAuth = {
    member,
    state,
    sessionHash: '',
    chat: { bot: true, ownerId: owner.id, guard },
  }
  if (!bot.last_used || Date.now() - bot.last_used > 60_000)
    await env.DB.prepare('UPDATE chat_bots SET last_used=? WHERE id=?').bind(Date.now(), bot.id).run()
  return { bot, owner, guard, chat }
}
const latest = 'SELECT body FROM chat_bot_instructions WHERE bot_id=? ORDER BY version DESC LIMIT 1'
export async function identifyBot(env: Env, token: string): Promise<Bot | null> {
  if (!/^exa_bot_[\w-]{43}$/.test(token)) return null
  const found = await botAuth(env, 'token_hash', token)
  if (!found) return null
  const { bot, owner, guard, chat } = found
  const { state, member } = chat
  const off = JSON.parse(bot.off) as string[]
  const tools = await toolsFor(env, owner, state.workspace.customRoles)
  const ownerAuth: AuthContext = { member: owner, state, sessionHash: '', bot: { guard } }
  return {
    id: bot.id,
    name: bot.name,
    chat,
    mail:
      member.email && canAccess(member, 'Inbox')
        ? {
            member,
            state,
            sessionHash: '',
            bot: {
              guard,
              files: ownerAuth,
              mailboxes: [
                bot.id,
                ...(tools.includes('read_mail') && !off.includes('Inbox') ? [owner.id] : []),
              ],
            },
          }
        : null,
    owner: ownerAuth,
    grant: {
      member: owner,
      state,
      hash: '',
      version: '',
      guard,
      grants: tools.filter((t) => !off.includes(permissions[t].group)),
    },
    off,
    instructions: (await env.DB.prepare(latest).bind(bot.id).first<string>('body')) ?? '',
  }
}
export async function hookBot(env: Env, token: string) {
  if (!/^[\w-]{43}$/.test(token)) return null
  const found = await botAuth(env, 'hook_hash', token)
  return found && { auth: found.chat, conversation: found.bot.hook_conversation }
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
    'SELECT id,name,owner_id AS ownerId FROM chat_bots WHERE active=1 ORDER BY name COLLATE NOCASE',
  ).all<{ id: string; name: string; ownerId: string }>()
  return results
}
const instructionLimit = 20_000
// Administrators set bots up. Only the person in charge holds the key and writes the instructions,
// because the bot can open that person's mail and files.
export async function botsRoute(request: Request, env: Env, auth: AuthContext) {
  const { member } = auth
  const admin = member.role === 'admin'
  const domain = env.INBOX_SEND_DOMAIN?.trim().toLowerCase() ?? ''
  if (request.method === 'GET') {
    const wanted = new URL(request.url).searchParams.get('id')
    if (wanted) return botDetail(env, auth, wanted)
    const { results } = await env.DB.prepare(
      'SELECT * FROM chat_bots WHERE ?=1 OR owner_id=? ORDER BY name COLLATE NOCASE',
    )
      .bind(+admin, member.id)
      .all<BotRow>()
    return json({
      domain,
      bots: results.map((b) => ({
        id: b.id,
        name: b.name,
        ownerId: b.owner_id,
        active: !!b.active,
        hasKey: !!b.token_hash,
        hookConversation: b.hook_hash ? b.hook_conversation : null,
        lastUsed: b.last_used,
        address: b.address,
        off: JSON.parse(b.off),
      })),
    })
  }
  if (request.method !== 'POST') throw new HttpError(405, 'Use GET or POST.')
  const input = await readJsonObject(request, 100_000)
  const signedIn =
    'EXISTS(SELECT 1 FROM member_sessions WHERE token_hash=? AND revoked_at IS NULL AND expires_at>?)'
  const session = [auth.sessionHash, new Date().toISOString()]
  const people = auth.state.workspace.members
  const responsible = () => {
    if (!people.some((m) => m.id === input.ownerId && m.active))
      throw new HttpError(400, 'Choose who is in charge of this bot.')
    return input.ownerId as string
  }
  if (input.action === 'create') {
    requireAdmin(auth)
    const name = requiredText(input.name, 'bot name', 60)
    if (people.some((m) => m.name.trim().toLowerCase() === name.toLowerCase()))
      throw new HttpError(409, 'A teammate has this name. Choose another.')
    const owner = responsible()
    const id = 'bot-' + crypto.randomUUID()
    const saved = await env.DB.prepare(
      `INSERT OR IGNORE INTO chat_bots(id,name,owner_id,created_at) SELECT ?,?,?,? WHERE ${signedIn}`,
    )
      .bind(id, name, owner, Date.now(), ...session)
      .run()
    if (saved.meta.changes !== 1) throw new HttpError(409, 'A bot with this name already exists.')
    return json({ id }, 201)
  }
  const id = requiredText(input.id, 'bot', 100)
  const bot = await env.DB.prepare('SELECT * FROM chat_bots WHERE id=? AND (?=1 OR owner_id=?)')
    .bind(id, +admin, member.id)
    .first<BotRow>()
  if (!bot) throw new HttpError(404, 'This bot is unavailable.')
  const own = bot.owner_id === member.id
  const ownerOnly = () => {
    if (!own) throw new HttpError(403, 'Only the person in charge of this bot can do this.')
  }
  const update = async (sql: string, ...params: (string | number | null)[]) => {
    const saved = await env.DB.prepare(
      `UPDATE chat_bots SET ${sql} WHERE id=? AND owner_id=? AND ${signedIn}`,
    )
      .bind(...params, id, bot.owner_id, ...session)
      .run()
    if (saved.meta.changes !== 1) throw new HttpError(409, 'This bot changed. Try again.')
  }
  switch (input.action) {
    case 'key': {
      ownerOnly()
      if (!bot.active) throw new HttpError(409, 'Turn this bot on first.')
      const token = 'exa_bot_' + newToken()
      await update('token_hash=?', await digest(token))
      return json({ token })
    }
    case 'instructions': {
      ownerOnly()
      if (typeof input.text !== 'string' || input.text.length > instructionLimit)
        throw new HttpError(400, 'Instructions can have up to 20,000 characters.')
      const version = Number(input.version)
      const saved = await env.DB.prepare(
        `INSERT INTO chat_bot_instructions(bot_id,version,body,saved_by,saved_at) SELECT ?,?,?,?,?
         WHERE coalesce((SELECT max(version) FROM chat_bot_instructions WHERE bot_id=?),0)=?
         AND EXISTS(SELECT 1 FROM chat_bots WHERE id=? AND owner_id=?) AND ${signedIn}`,
      )
        .bind(
          id,
          version + 1,
          input.text.trim(),
          member.id,
          Date.now(),
          id,
          version,
          id,
          member.id,
          ...session,
        )
        .run()
      if (saved.meta.changes !== 1)
        throw new HttpError(409, 'These instructions changed elsewhere. Reopen the bot and try again.')
      return json({ version: version + 1 })
    }
    case 'access': {
      const off = input.off
      if (!Array.isArray(off) || off.some((g) => !botGroups.includes(g)))
        throw new HttpError(400, 'Choose what this bot can use.')
      await update('off=?', JSON.stringify([...new Set(off)]))
      return json({ ok: true })
    }
    case 'address': {
      requireAdmin(auth)
      if (input.address === '') {
        await update('address=NULL')
        return json({ ok: true })
      }
      const address = mailAddress(requiredText(input.address, 'email address', 254))?.toLowerCase()
      if (!domain) throw new HttpError(503, 'Set up company email first.')
      if (!address?.endsWith('@' + domain))
        throw new HttpError(400, 'Use an address ending in @' + domain + '.')
      const used = new HttpError(409, 'This address is already in use.')
      if (
        people.some((m) => m.email.trim().toLowerCase() === address) ||
        (await routed(env)).includes(address) ||
        (await env.DB.prepare('SELECT 1 FROM chat_bots WHERE address=? AND id<>?').bind(address, id).first())
      )
        throw used
      await update('address=?', address).catch((error: unknown) => {
        throw error instanceof HttpError ? error : used
      })
      return json({ ok: true })
    }
    // The new person issues their own key, so nobody gains access to them through an old one.
    case 'owner': {
      requireAdmin(auth)
      await update('owner_id=?,token_hash=NULL', responsible())
      return json({ ok: true })
    }
    case 'hook': {
      requireAdmin(auth)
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
async function botDetail(env: Env, auth: AuthContext, id: string) {
  const admin = auth.member.role === 'admin'
  const bot = await env.DB.prepare('SELECT * FROM chat_bots WHERE id=? AND (?=1 OR owner_id=?)')
    .bind(id, +admin, auth.member.id)
    .first<BotRow>()
  if (!bot) throw new HttpError(404, 'This bot is unavailable.')
  const own = bot.owner_id === auth.member.id
  const [versions, calls, mail] = await env.DB.batch([
    env.DB.prepare(
      'SELECT version,body,saved_at AS savedAt FROM chat_bot_instructions WHERE bot_id=? AND ?=1 ORDER BY version DESC LIMIT 20',
    ).bind(id, +own),
    env.DB.prepare(
      `SELECT id,at,tool,CASE WHEN ?=1 THEN detail ELSE '' END AS detail,ok FROM chat_bot_calls
       WHERE bot_id=? ORDER BY id DESC LIMIT 50`,
    ).bind(+own, id),
    env.DB.prepare(
      `SELECT json_object('id',id,'sent',sent,'from',json_extract(message,'$.from'),'to',json_extract(message,'$.to'),
       'subject',json_extract(message,'$.subject'),'body',json_extract(message,'$.body'),
       'at',json_extract(message,'$.createdAt')) AS row FROM mailbox WHERE member_id=? AND ?=1
       ORDER BY position DESC LIMIT 50`,
    ).bind(id, +own),
  ])
  return json({
    versions: versions.results,
    calls: calls.results,
    mail: (mail.results as { row: string }[]).map((r) => JSON.parse(r.row)),
  })
}
export async function logBotCall(env: Env, botId: string, tool: string, detail: string, ok: boolean) {
  await env.DB.prepare('INSERT INTO chat_bot_calls(bot_id,at,tool,detail,ok) VALUES(?,?,?,?,?)')
    .bind(botId, Date.now(), tool, detail.slice(0, 200), +ok)
    .run()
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
