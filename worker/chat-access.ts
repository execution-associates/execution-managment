import type { Member, Workspace } from '../src/model'
import { canAccess, scopeWorkspace } from './access'
import type { AuthContext, Env } from './platform'
import { HttpError } from './http'

// Every query that returns chat content must use this rule with one bound scopeOf() value.
// Record discussions follow the record itself, checked on every read. A member row there means "following".
export const visible = `EXISTS(SELECT 1 FROM (SELECT ? AS who) WHERE (c.kind='channel' AND json_extract(who,'$.bot') IS NULL)
  OR (c.kind IN ('channel','private','dm') AND (c.kind='channel' OR json_extract(who,'$.openOnly') IS NULL) AND EXISTS(SELECT 1 FROM chat_members v
    WHERE v.conversation_id=c.id AND v.member_id=json_extract(who,'$.me')))
  OR (c.kind='record' AND CASE c.record_kind
    WHEN 'contact' THEN json_extract(who,'$.contacts') AND EXISTS(SELECT 1 FROM crm_contacts WHERE id=c.record_id)
    WHEN 'deal' THEN EXISTS(SELECT 1 FROM crm_deals WHERE id=c.record_id AND (json_extract(who,'$.deals')='all'
      OR (json_extract(who,'$.deals')='own' AND owner_id=json_extract(who,'$.me'))))
    WHEN 'project' THEN c.record_id IN (SELECT value FROM json_each(who,'$.projects'))
    ELSE 0 END))`
function scope(member: Member, workspace: Workspace, openOnly = false) {
  return JSON.stringify({
    me: member.id,
    ...(openOnly ? { openOnly: 1 } : {}),
    contacts: canAccess(member, 'Contacts'),
    deals: !canAccess(member, 'Pipeline') ? 'none' : member.role === 'member' ? 'own' : 'all',
    projects: scopeWorkspace(workspace, member).projects.map((p) => p.id),
  })
}
// How a bot or a person's own agent takes part. People in the browser have none of this.
export interface ChatAuth extends AuthContext {
  chat?: { bot?: true; ownerId?: string; viaAi?: true; openOnly?: boolean; guard: { sql: string; params: (string | number)[] } }
}
export const scopeOf = (auth: ChatAuth) =>
  auth.chat?.bot
    ? JSON.stringify({ me: auth.member.id, bot: 1, contacts: false, deals: 'none', projects: [] })
    : scope(auth.member, auth.state.workspace, auth.chat?.openOnly)
export const guardOf = (auth: ChatAuth) => auth.chat?.guard ?? { sql: active, params: activeArgs(auth) }
export async function visibleTo(env: Env, workspace: Workspace, conversationId: string, people: Member[]) {
  if (!people.length) return []
  const rows = await env.DB.batch(
    people.map((m) =>
      env.DB.prepare(`SELECT 1 FROM chat_conversations c WHERE c.id=? AND ${visible}`).bind(
        conversationId,
        scope(m, workspace),
      ),
    ),
  )
  return people.filter((_, i) => rows[i].results.length > 0)
}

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
  record_kind: string | null
  record_id: string | null
  joined: number
}
export const missing = () => new HttpError(404, 'This conversation is unavailable.')

export async function chatEnabled(env: Env) {
  return !!(await env.DB.prepare('SELECT enabled FROM chat_settings WHERE id=1').first<number>('enabled'))
}
// Hidden and nonexistent conversations give the same answer.
export async function conversationFor(env: Env, auth: ChatAuth, id: string) {
  const row = await env.DB.prepare(
    `SELECT c.*, EXISTS(SELECT 1 FROM chat_members j WHERE j.conversation_id=c.id AND j.member_id=?) AS joined
     FROM chat_conversations c WHERE c.id=? AND ${visible}`,
  )
    .bind(auth.member.id, id, scopeOf(auth))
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
    if (!conversation || ['channel', 'record'].includes(conversation.kind)) return await env.chatSignal(null)
    const { results } = await env.DB.prepare('SELECT member_id FROM chat_members WHERE conversation_id=?')
      .bind(conversation.id)
      .all<{ member_id: string }>()
    await env.chatSignal([...new Set([...results.map((r) => r.member_id), ...also])])
  } catch {
    // The change is saved. Browsers that miss the signal catch up on their next check.
    console.error('Chat signal failed.')
  }
}
