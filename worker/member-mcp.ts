import { Effect, Schema } from 'effect'
import { AccessInfo as AccessSchema, McpPending, Ok, TokenResult } from '../src/contracts'
import { eligible, personalTools, type PersonalTool, type AccessInfo } from '../src/mcp-policy'
import type { Member } from '../src/model'
import { commitReviewedProposal } from './agent-permissions'
import { requireAdmin } from './auth'
import { Bindings, Session, attempt, query, guard, run } from './effects'
import { digest, HttpError, reply, newToken, readJsonObject } from './http'
import { requireWorkspaceEffect, type Env, type WorkspaceState } from './platform'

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
}
function effective(row: Row, member: Member) {
  const granted: unknown = JSON.parse(row.grants)
  return personalTools.filter(
    (key) => Array.isArray(granted) && granted.includes(key) && eligible(member, key),
  )
}
const denied = () => new HttpError(403, 'This MCP action is not permitted.')
const stale = () => new HttpError(409, 'Access changed. Reopen MCP access and try again.')
const currentSession =
  'EXISTS (SELECT 1 FROM member_sessions WHERE token_hash=? AND revoked_at IS NULL AND expires_at>?) AND EXISTS (SELECT 1 FROM workspace_state WHERE id=1 AND revision=?)'
export const activeKey = 'EXISTS(SELECT 1 FROM member_mcp WHERE member_id=? AND version=? AND token_hash=?)'
export function keyGuard(grant: PersonalGrant) {
  return { sql: activeKey, params: [grant.member.id, grant.version, grant.hash] }
}

export const sharedEnabledEffect = Effect.gen(function* () {
  const env = yield* Bindings
  const row = yield* query(() =>
    env.DB.prepare('SELECT block_shared FROM mcp_policy WHERE id=1').first<{ block_shared: number }>(),
  )
  return row?.block_shared === 0
})

export const identifyMemberEffect = Effect.fn('memberMcp.identifyMember')(function* (token: string) {
  if (!/^exa_mcp_[\w-]{43}$/.test(token)) return null
  const env = yield* Bindings
  const hash = yield* attempt(() => digest(token))
  const row = yield* query(() =>
    env.DB.prepare('SELECT * FROM member_mcp WHERE token_hash=?').bind(hash).first<Row>(),
  )
  if (!row) return null
  const state = yield* requireWorkspaceEffect()
  const member = state.workspace.members.find((m) => m.id === row.member_id && m.active)
  if (!member) return null
  const grants = yield* guard(() => effective(row, member))
  if (!grants.length) return null
  return { hash, version: row.version, member, state, grants }
})

export function identifyMember(env: Env, token: string): Promise<PersonalGrant | null> {
  return run(identifyMemberEffect(token).pipe(Effect.provideService(Bindings, env)))
}

export const recordCallEffect = Effect.fn('memberMcp.recordCall')(function* (
  grant: PersonalGrant,
  name: string,
) {
  const env = yield* Bindings
  const updated = yield* query(() =>
    env.DB.prepare(
      'UPDATE member_mcp SET last_tool=?,last_used=? WHERE member_id=? AND version=? AND token_hash=? AND EXISTS(SELECT 1 FROM workspace_state WHERE id=1 AND revision=?)',
    )
      .bind(name, new Date().toISOString(), grant.member.id, grant.version, grant.hash, grant.state.revision)
      .run(),
  )
  if (updated.meta.changes !== 1) return yield* Effect.fail(stale())
})

export const memberMcpEffect = Effect.fn('memberMcp.route')(function* (request: Request) {
  const env = yield* Bindings
  const auth = yield* Session
  const url = new URL(request.url)
  const memberId = url.searchParams.get('member') ?? auth.member.id
  const self = memberId === auth.member.id
  if (!self) yield* guard(() => requireAdmin(auth))
  const member = auth.state.workspace.members.find((m) => m.id === memberId)
  if (!member) return yield* Effect.fail(new HttpError(404, 'Member unavailable.'))
  const row = yield* query(() =>
    env.DB.prepare('SELECT * FROM member_mcp WHERE member_id=?').bind(memberId).first<Row>(),
  )
  const grants = row ? yield* guard(() => effective(row, member)) : []
  const version = row?.version ?? ''
  if (request.method === 'GET') {
    const shared = auth.member.role === 'admin' ? yield* sharedEnabledEffect : undefined
    const pending =
      self && row?.pending
        ? yield* guard(() => Schema.decodeUnknownSync(McpPending)(JSON.parse(row.pending!)))
        : undefined
    const result: AccessInfo = {
      grants,
      version,
      connected: !!row?.token_hash,
      issuedAt: row?.issued_at ?? undefined,
      lastUsed: row?.last_used ?? undefined,
      lastTool: row?.last_tool ?? undefined,
      ...(auth.member.role === 'admin'
        ? { shared, sharedConfigured: (env.MCP_TOKEN?.length ?? 0) >= 32 }
        : {}),
      ...(pending ? { pending } : {}),
    }
    return yield* reply(AccessSchema, result)
  }
  if (request.method !== 'POST') return yield* Effect.fail(new HttpError(405, 'Use GET or POST.'))
  const input = yield* attempt(() => readJsonObject(request, 8192))
  const now = new Date().toISOString()
  const sessionGuard = [auth.sessionHash, now, auth.state.revision]
  const next = crypto.randomUUID()
  if (input.action === 'shared') {
    yield* guard(() => requireAdmin(auth))
    if (typeof input.enabled !== 'boolean') return yield* Effect.fail(denied())
    const result = yield* query(() =>
      env.DB.prepare('UPDATE mcp_policy SET block_shared=? WHERE id=1 AND ' + currentSession)
        .bind(input.enabled ? 0 : 1, ...sessionGuard)
        .run(),
    )
    if (result.meta.changes !== 1) return yield* Effect.fail(stale())
    return yield* reply(Ok, { ok: true })
  }
  if (input.version !== version) return yield* Effect.fail(stale())
  if (input.action === 'grant') {
    yield* guard(() => requireAdmin(auth))
    const keys = input.grants
    if (!Array.isArray(keys) || keys.some((k) => !personalTools.includes(k) || !eligible(member, k)))
      return yield* Effect.fail(denied())
    const selected = personalTools.filter((k) => keys.includes(k))
    const result = yield* query(() =>
      env.DB.prepare(
        `INSERT INTO member_mcp(member_id,version,grants)
         SELECT ?,?,? WHERE ${currentSession} AND (?='' OR EXISTS(SELECT 1 FROM member_mcp WHERE member_id=? AND version=?))
         ON CONFLICT(member_id) DO UPDATE SET grants=excluded.grants,version=excluded.version,pending=NULL,
         token_hash=CASE WHEN excluded.grants='[]' THEN NULL ELSE member_mcp.token_hash END,
         issued_at=CASE WHEN excluded.grants='[]' THEN NULL ELSE member_mcp.issued_at END
         WHERE member_mcp.version=?`,
      )
        .bind(memberId, next, JSON.stringify(selected), ...sessionGuard, version, memberId, version, version)
        .run(),
    )
    if (result.meta.changes !== 1) return yield* Effect.fail(stale())
    return yield* reply(Ok, { ok: true })
  }
  if (!row) return yield* Effect.fail(denied())
  if (input.action === 'approve' || input.action === 'reject') {
    if (!self || !row.pending) return yield* Effect.fail(denied())
    const pending = yield* guard(() => Schema.decodeUnknownSync(McpPending)(JSON.parse(row.pending!)))
    if (input.id !== pending.id) return yield* Effect.fail(stale())
    if (input.action === 'approve') {
      const permission = pending.team.type === 'onboard' ? 'request_onboarding' : 'request_offboarding'
      if (!row.token_hash || !grants.includes(permission)) return yield* Effect.fail(denied())
      return yield* commitReviewedProposal(
        env,
        auth,
        { team: pending.team, reply: 'Reviewed' },
        pending.memberId,
        { pending: row.pending, version },
      )
    }
    const result = yield* query(() =>
      env.DB.prepare(
        'UPDATE member_mcp SET pending=NULL WHERE member_id=? AND pending=? AND version=? AND ' +
          currentSession,
      )
        .bind(memberId, row.pending, version, ...sessionGuard)
        .run(),
    )
    if (result.meta.changes !== 1) return yield* Effect.fail(stale())
    return yield* reply(Ok, { ok: true })
  }
  if (input.action !== 'issue' && input.action !== 'revoke') return yield* Effect.fail(denied())
  if (input.action === 'issue' && (!self || !grants.length)) return yield* Effect.fail(denied())
  const token = input.action === 'issue' ? 'exa_mcp_' + newToken() : null
  const tokenHash = token ? yield* attempt(() => digest(token)) : null
  const result = yield* query(() =>
    env.DB.prepare(
      'UPDATE member_mcp SET token_hash=?,issued_at=?,version=?,pending=NULL,last_used=NULL,last_tool=NULL WHERE member_id=? AND version=? AND ' +
        currentSession,
    )
      .bind(tokenHash, token ? now : null, next, memberId, version, ...sessionGuard)
      .run(),
  )
  if (result.meta.changes !== 1) return yield* Effect.fail(stale())
  return token ? yield* reply(TokenResult, { token }) : yield* reply(Ok, { ok: true })
})
