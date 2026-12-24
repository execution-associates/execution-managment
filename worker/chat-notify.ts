import { mailAddress } from '../src/mail-compose'
import type { Member, Workspace } from '../src/model'
import { withCredentials } from './credentials'
import { inviteOrigin } from './invite-mail'
import { pushDevices } from './mail-push'
import type { Env } from './platform'
import { getProviderStatus, sendMessage } from './providers'
import { visibleTo } from './chat-access'

const readingTime = 5000
const emailAfter = 15 * 60_000
export interface Sent {
  id: string
  seq: number
  conversation: { id: string; kind: string; name: string }
  parentId?: string
  inChannel: boolean
  authorId: string
  authorName: string
}
type Reason = 'dm' | 'mention' | 'thread' | 'all'

// Decides who should hear about a message. Access is checked again here, because a follower of a
// record discussion may have lost the record since.
export async function recipients(env: Env, workspace: Workspace, sent: Sent) {
  const { conversation: c } = sent
  const [members, mentions, followers] = await env.DB.batch<{ member_id: string; notify: string }>([
    env.DB.prepare('SELECT member_id,notify FROM chat_members WHERE conversation_id=?').bind(c.id),
    env.DB.prepare('SELECT member_id FROM chat_mentions WHERE message_id=?').bind(sent.id),
    env.DB.prepare('SELECT member_id FROM chat_threads WHERE root_id=? AND following=1').bind(
      sent.parentId ?? '',
    ),
  ])
  const levels = new Map(members.results.map((r) => [r.member_id, r.notify]))
  const mentioned = new Set(mentions.results.map((r) => r.member_id))
  const following = new Set(followers.results.map((r) => r.member_id))
  const chosen = new Map<string, Reason>()
  for (const id of new Set([...levels.keys(), ...following])) {
    const level = levels.get(id) ?? 'default'
    if (id === sent.authorId || level === 'none') continue
    if (mentioned.has(id) || (mentioned.has('*') && levels.has(id))) chosen.set(id, 'mention')
    else if (level === 'mentions') continue
    else if (following.has(id)) chosen.set(id, 'thread')
    else if (sent.inChannel && c.kind === 'dm') chosen.set(id, 'dm')
    else if (sent.inChannel && level === 'all') chosen.set(id, 'all')
  }
  const people = workspace.members.filter((m) => m.active && chosen.has(m.id))
  const allowed = await visibleTo(env, workspace, c.id, people)
  return allowed.map((member) => ({ member, reason: chosen.get(member.id)! }))
}
async function stillUnread(env: Env, memberId: string, messageId: string) {
  return !!(await env.DB.prepare(
    `SELECT 1 FROM chat_messages m WHERE m.id=? AND m.deleted_at IS NULL AND
      CASE WHEN m.in_channel=1 AND EXISTS(SELECT 1 FROM chat_members WHERE conversation_id=m.conversation_id AND member_id=? AND read_seq>=m.seq)
      THEN 0 WHEN EXISTS(SELECT 1 FROM chat_threads WHERE root_id=m.parent_id AND member_id=? AND read_seq>=m.seq) THEN 0 ELSE 1 END`,
  )
    .bind(messageId, memberId, memberId)
    .first())
}
export async function announce(
  env: Env,
  workspace: Workspace,
  sent: Sent,
  later?: (work: Promise<unknown>) => void,
) {
  const people = await recipients(env, workspace, sent)
  if (!people.length) return
  const due = Date.now() + emailAfter
  const urgent = people.filter((p) => p.reason === 'dm' || p.reason === 'mention')
  if (urgent.length)
    await env.DB.prepare(
      `INSERT OR IGNORE INTO chat_notices(member_id,message_id,reason,due)
       SELECT json_extract(value,'$[0]'),?,json_extract(value,'$[1]'),? FROM json_each(?)`,
    )
      .bind(sent.id, due, JSON.stringify(urgent.map((p) => [p.member.id, p.reason])))
      .run()
  const push = () => Promise.allSettled(people.map((p) => alertDevices(env, p.member, p.reason, sent)))
  // Someone already looking at the conversation reads it within seconds. Their phone stays quiet.
  if (later) later(new Promise((resolve) => setTimeout(resolve, readingTime)).then(push))
  else await push()
}
async function alertDevices(
  env: Env,
  member: Member,
  reason: Reason,
  { id, conversation: c, authorName }: Sent,
) {
  if (!(await stillUnread(env, member.id, id))) return
  const place = c.kind === 'dm' ? '' : c.kind === 'record' ? ' in a record discussion' : ' in #' + c.name
  // Lock screens are public. Say who and where, never what.
  const accepted = await pushDevices(
    env,
    'chat_devices',
    member.id,
    member.email.trim().toLowerCase(),
    JSON.stringify({
      type: 'chat',
      title: authorName + place,
      body: {
        dm: 'Sent you a message',
        mention: 'Mentioned you',
        thread: 'Replied in a thread you follow',
        all: 'New message',
      }[reason],
      url: '/#Chat/' + c.id + '/' + id,
      tag: 'chat-' + c.id,
    }),
  )
  if (accepted)
    await env.DB.prepare('DELETE FROM chat_notices WHERE member_id=? AND message_id=?')
      .bind(member.id, id)
      .run()
}

// Runs each minute. Notices are removed before sending, so a crash can lose one email but never repeat it.
export async function emailMissedChat(env: Env, workspace: Workspace) {
  const { results } = await env.DB.prepare(
    `DELETE FROM chat_notices WHERE rowid IN (SELECT rowid FROM chat_notices WHERE due<=? ORDER BY due LIMIT 100)
     RETURNING member_id,message_id,reason`,
  )
    .bind(Date.now())
    .all<{ member_id: string; message_id: string; reason: 'dm' | 'mention' }>()
  const origin = inviteOrigin(env)
  if (!results.length || !origin) return
  if (!(await env.DB.prepare('SELECT 1 FROM chat_settings WHERE enabled=1').first())) return
  const mail = await withCredentials(env)
  const sender = mailAddress(mail.RECOVERY_FROM || mail.EMAIL_FROM || '')
  if (!sender || !getProviderStatus({ ...mail, EMAIL_FROM: sender }).cloudflare) return
  for (const member of workspace.members) {
    const mine = results.filter((r) => r.member_id === member.id)
    const to = mailAddress(member.email)
    if (!member.active || !mine.length || !to) continue
    const lines: string[] = []
    for (const notice of mine) {
      const row = await env.DB.prepare(
        `SELECT m.author_name,c.id,c.kind,c.name FROM chat_messages m JOIN chat_conversations c ON c.id=m.conversation_id WHERE m.id=?`,
      )
        .bind(notice.message_id)
        .first<{ author_name: string; id: string; kind: string; name: string }>()
      if (!row || !(await stillUnread(env, member.id, notice.message_id))) continue
      if (!(await visibleTo(env, workspace, row.id, [member])).length) continue
      const place =
        row.kind === 'dm' ? '' : row.kind === 'record' ? ' in a record discussion' : ' in #' + row.name
      lines.push(
        (notice.reason === 'dm'
          ? row.author_name + ' sent you a message'
          : row.author_name + ' mentioned you') +
          place +
          '\n' +
          origin +
          '/#Chat/' +
          row.id +
          '/' +
          notice.message_id,
      )
    }
    if (!lines.length) continue
    try {
      await sendMessage({ ...mail, EMAIL_FROM: sender }, 'cloudflare', {
        id: crypto.randomUUID(),
        to,
        subject:
          lines.length === 1
            ? 'You have an unread chat message'
            : 'You have ' + lines.length + ' unread chat messages',
        body: [
          ...lines,
          'Turn on alerts in Chat to hear sooner. Mute a conversation in its details to stop these emails.',
        ].join('\n\n'),
      })
    } catch {
      console.error('Chat email failed.')
    }
  }
}
