import {
  eligible,
  personalTools,
  roleNames,
  roleTools,
  type PersonalTool,
  type AccessInfo,
} from '../src/mcp-policy'
import type { Member } from '../src/model'
import { requireAdmin } from './auth'
import { digest, HttpError, json, newToken, readJsonObject } from './http'
import { requireWorkspace, type AuthContext, type Env, type WorkspaceState } from './platform'
import { commitReviewedProposal } from './agent-permissions'
import { accessGuard, carryAccess, findAccess, isAccessToken, recordAccess } from './mcp-oauth-token'

interface Row {
  member_id: string
  version: string
  grants: string
  token_hash: string | null
  issued_at: string | null
  last_used: string | null
  last_tool: PersonalTool | null
  pending: string | null
}
export interface PersonalGrant {
  member: Member
  state: WorkspaceState
  hash: string
  version: string
  grants: PersonalTool[]
  // Set when an app signed in through the browser. Its hash is an access token, not a key.
  oauth?: true
  oauthGrantId?: string
}
// A missing row or JSON null inherits. Existing arrays (including []) are explicit overrides.
function effective(row: Row | null, member: Member, defaults: PersonalTool[]) {
  if (!row || row.grants === 'null') return defaults
  const granted: unknown = JSON.parse(row.grants)
  return personalTools.filter(
    (key) =>
      Array.isArray(granted) &&
      granted.includes(key) &&
      eligible(member, key) &&
      (!member.customRoleId || defaults.includes(key)),
  )
}
export async function memberGrants(env: Env, member: Member, state: WorkspaceState) {
  const row = await env.DB.prepare('SELECT * FROM member_mcp WHERE member_id=?').bind(member.id).first<Row>()
  return {
    version: row?.version ?? '',
    grants: effective(row, member, roleTools(member, state.workspace.customRoles)),
  }
}
const denied = () => new HttpError(403, 'This MCP action is not permitted.')
const stale = () => new HttpError(409, 'Access changed. Reopen MCP access and try again.')
export const currentSession =
  'EXISTS (SELECT 1 FROM member_sessions WHERE token_hash=? AND revoked_at IS NULL AND expires_at>?) AND EXISTS (SELECT 1 FROM workspace_state WHERE id=1 AND revision=?)'
export const activeKey = 'EXISTS(SELECT 1 FROM member_mcp WHERE member_id=? AND version=? AND token_hash=?)'
export function keyGuard(grant: PersonalGrant) {
  if (grant.oauth) return accessGuard(grant.hash, grant.version)
  return { sql: activeKey, params: [grant.member.id, grant.version, grant.hash] }
}
export async function sharedEnabled(env: Env) {
  return (
    (await env.DB.prepare('SELECT block_shared FROM mcp_policy WHERE id=1').first<{ block_shared: number }>())
      ?.block_shared === 0
  )
}
async function identifyApp(env: Env, token: string): Promise<PersonalGrant | null> {
  const hash = await digest(token)
  const access = await findAccess(env, hash)
  if (!access) return null
  const state = await requireWorkspace(env)
  const member = state.workspace.members.find((m) => m.id === access.member_id && m.active)
  if (!member) return null
  const current = await memberGrants(env, member, state)
  const approved: unknown[] = JSON.parse(access.tools)
  const grants = current.grants.filter((tool) => approved.includes(tool))
  if (current.version !== access.member_version || !grants.length) return null
  return { hash, version: current.version, member, state, grants, oauth: true, oauthGrantId: access.id }
}
export async function identifyMember(env: Env, token: string): Promise<PersonalGrant | null> {
  if (isAccessToken(token)) return identifyApp(env, token)
  if (!/^exa_mcp_[\w-]{43}$/.test(token)) return null
  const hash = await digest(token)
  const row = await env.DB.prepare('SELECT * FROM member_mcp WHERE token_hash=?').bind(hash).first<Row>()
  if (!row) return null
  const state = await requireWorkspace(env)
  const member = state.workspace.members.find((m) => m.id === row.member_id && m.active)
  if (!member) return null
  const grants = effective(row, member, roleTools(member, state.workspace.customRoles))
  if (!grants.length) return null
  return { hash, version: row.version, member, state, grants }
}
export async function recordCall(env: Env, grant: PersonalGrant, name: string) {
  if (grant.oauth) {
    if (!(await recordAccess(env, grant.hash, grant.version, grant.state.revision, name))) throw stale()
    return
  }
  const updated = await env.DB.prepare(
    'UPDATE member_mcp SET last_tool=?,last_used=? WHERE member_id=? AND version=? AND token_hash=? AND EXISTS(SELECT 1 FROM workspace_state WHERE id=1 AND revision=?)',
  )
    .bind(name, new Date().toISOString(), grant.member.id, grant.version, grant.hash, grant.state.revision)
    .run()
  if (updated.meta.changes !== 1) throw stale()
}
export async function memberMcpRoute(request: Request, env: Env, auth: AuthContext) {
  const url = new URL(request.url)
  const memberId = url.searchParams.get('member') ?? auth.member.id
  const self = memberId === auth.member.id
  if (!self) requireAdmin(auth)
  const member = auth.state.workspace.members.find((m) => m.id === memberId)
  if (!member) throw new HttpError(404, 'Member unavailable.')
  const row = await env.DB.prepare('SELECT * FROM member_mcp WHERE member_id=?').bind(memberId).first<Row>()
  const roles = auth.state.workspace.customRoles
  const defaults = roleTools(member, roles)
  const grants = effective(row, member, defaults)
  const version = row?.version ?? ''
  if (request.method === 'GET') {
    const result: AccessInfo = {
      roleName: roles?.find((r) => r.id === member.customRoleId)?.name ?? roleNames[member.role],
      inherited: !row || row.grants === 'null',
      defaults,
      grants,
      version,
      connected: !!row?.token_hash,
      issuedAt: row?.issued_at ?? undefined,
      lastUsed: row?.last_used ?? undefined,
      lastTool: row?.last_tool ?? undefined,
      ...(auth.member.role === 'admin'
        ? { shared: await sharedEnabled(env), sharedConfigured: (env.MCP_TOKEN?.length ?? 0) >= 32 }
        : {}),
      ...(self && row?.pending ? { pending: JSON.parse(row.pending) } : {}),
    }
    return json(result)
  }
  if (request.method !== 'POST') throw new HttpError(405, 'Use GET or POST.')
  const input = await readJsonObject(request, 8192)
  const now = new Date().toISOString()
  const guard = [auth.sessionHash, now, auth.state.revision]
  const next = crypto.randomUUID()
  if (input.action === 'shared') {
    requireAdmin(auth)
    if (typeof input.enabled !== 'boolean') throw denied()
    const result = await env.DB.prepare(
      'UPDATE mcp_policy SET block_shared=? WHERE id=1 AND ' + currentSession,
    )
      .bind(input.enabled ? 0 : 1, ...guard)
      .run()
    if (result.meta.changes !== 1) throw stale()
    return json({ ok: true })
  }
  if (input.version !== version) throw stale()
  if (input.action === 'grant' || input.action === 'inherit') {
    requireAdmin(auth)
    const inherit = input.action === 'inherit'
    const keys = inherit ? defaults : input.grants
    if (
      !Array.isArray(keys) ||
      keys.some(
        (k) =>
          !personalTools.includes(k) ||
          !eligible(member, k) ||
          (member.customRoleId && !defaults.includes(k)),
      )
    )
      throw denied()
    const selected = personalTools.filter((k) => keys.includes(k))
    const disconnect = !selected.length || selected.some((k) => !grants.includes(k))
    const update = env.DB.prepare(
      `INSERT INTO member_mcp(member_id,version,grants)
       SELECT ?,?,? WHERE ${currentSession} AND (?='' OR EXISTS(SELECT 1 FROM member_mcp WHERE member_id=? AND version=?))
       ON CONFLICT(member_id) DO UPDATE SET grants=excluded.grants,version=excluded.version,pending=NULL,
       token_hash=CASE WHEN ? THEN NULL ELSE member_mcp.token_hash END,
       issued_at=CASE WHEN ? THEN NULL ELSE member_mcp.issued_at END
       WHERE member_mcp.version=?`,
    )
      .bind(
        memberId,
        next,
        inherit ? 'null' : JSON.stringify(selected),
        ...guard,
        version,
        memberId,
        version,
        +disconnect,
        +disconnect,
        version,
      )
    // App connections keep only tools they already had, so narrowing applies without a new sign-in.
    const [result] = await env.DB.batch(
      disconnect ? [update] : [update, carryAccess(env, memberId, version, next)],
    )
    if (result.meta.changes !== 1) throw stale()
    return json({ ok: true })
  }
  if (!row && self && input.action === 'issue' && grants.length) {
    const token = 'exa_mcp_' + newToken()
    const result = await env.DB.prepare(
      `INSERT OR IGNORE INTO member_mcp(member_id,version,grants,token_hash,issued_at)
       SELECT ?,?,'null',?,? WHERE ${currentSession}`,
    )
      .bind(memberId, next, await digest(token), now, ...guard)
      .run()
    if (result.meta.changes !== 1) throw stale()
    return json({ token })
  }
  if (!row) throw denied()
  if (input.action === 'approve' || input.action === 'reject') {
    if (!self || !row.pending) throw denied()
    const pending = JSON.parse(row.pending)
    if (input.id !== pending.id) throw stale()
    if (input.action === 'approve') {
      const permission = pending.team.type === 'onboard' ? 'request_onboarding' : 'request_offboarding'
      if (!row.token_hash || !grants.includes(permission)) throw denied()
      return commitReviewedProposal(env, auth, { team: pending.team, reply: 'Reviewed' }, pending.memberId, {
        pending: row.pending,
        version,
      })
    }
    const result = await env.DB.prepare(
      'UPDATE member_mcp SET pending=NULL WHERE member_id=? AND pending=? AND version=? AND ' +
        currentSession,
    )
      .bind(memberId, row.pending, version, ...guard)
      .run()
    if (result.meta.changes !== 1) throw stale()
    return json({ ok: true })
  }
  if (input.action !== 'issue' && input.action !== 'revoke') throw denied()
  if (input.action === 'issue' && (!self || !grants.length)) throw denied()
  const token = input.action === 'issue' ? 'exa_mcp_' + newToken() : null
  const update = env.DB.prepare(
    'UPDATE member_mcp SET token_hash=?,issued_at=?,version=?,pending=NULL,last_used=NULL,last_tool=NULL WHERE member_id=? AND version=? AND ' +
      currentSession,
  )
    .bind(token ? await digest(token) : null, token ? now : null, next, memberId, version, ...guard)
  // Members manage their key and apps separately. An administrator's revoke ends both.
  const [result] = await env.DB.batch(
    self ? [update, carryAccess(env, memberId, version, next)] : [update],
  )
  if (result.meta.changes !== 1) throw stale()
  return json(token ? { token } : { ok: true })
}
