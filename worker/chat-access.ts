import type { AuthContext, Env } from './platform'
import { HttpError } from './http'

// Every query that returns chat content must use this rule. Bind the member ID once.
// Record discussions are absent on purpose: their access follows the record, not a member row.
export const visible = `(c.kind='channel' OR (c.kind IN ('private','dm') AND EXISTS(
  SELECT 1 FROM chat_members v WHERE v.conversation_id=c.id AND v.member_id=?)))`

// Repeated inside every write, so signing out, turning chat off or removing a person wins any race.
export const active = `EXISTS(SELECT 1 FROM chat_settings WHERE id=1 AND enabled=1) AND EXISTS(
  SELECT 1 FROM member_sessions WHERE token_hash=? AND member_id=? AND revoked_at IS NULL AND expires_at>?)`
export const activeArgs = (auth: AuthContext) => [auth.sessionHash, auth.member.id, new Date().toISOString()]

export interface ConversationRow {
  id: string
  kind: 'channel' | 'private' | 'dm' | 'record'
  name: string
  topic: string
  everyone: number
  created_by: string
  archived_at: number | null
  joined: number
}
export const missing = () => new HttpError(404, 'This conversation is unavailable.')

export async function chatEnabled(env: Env) {
  return !!(await env.DB.prepare('SELECT enabled FROM chat_settings WHERE id=1').first<number>('enabled'))
}
// Hidden and nonexistent conversations give the same answer.
export async function conversationFor(env: Env, auth: AuthContext, id: string) {
  const row = await env.DB.prepare(
    `SELECT c.*, EXISTS(SELECT 1 FROM chat_members j WHERE j.conversation_id=c.id AND j.member_id=?) AS joined
     FROM chat_conversations c WHERE c.id=? AND ${visible}`,
  )
    .bind(auth.member.id, id, auth.member.id)
    .first<ConversationRow>()
  if (!row) throw missing()
  return row
}
// A signal says only that something changed. Browsers then ask through the normal permission checks.
export async function signal(
  env: Env,
  conversation: { id: string; kind: string } | null,
  also: string[] = [],
) {
  if (!env.chatSignal) return
  try {
    if (!conversation || conversation.kind === 'channel') return await env.chatSignal(null)
    const { results } = await env.DB.prepare('SELECT member_id FROM chat_members WHERE conversation_id=?')
      .bind(conversation.id)
      .all<{ member_id: string }>()
    await env.chatSignal([...new Set([...results.map((r) => r.member_id), ...also])])
  } catch {
    // The change is saved. Browsers that miss the signal catch up on their next check.
    console.error('Chat signal failed.')
  }
}
