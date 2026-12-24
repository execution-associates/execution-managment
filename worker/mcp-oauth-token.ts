import type { PersonalTool } from '../src/mcp-policy'
import type { Env } from './platform'

// Shares the personal key prefix so every existing entry point treats it as personal access.
// Its length differs from a personal key, so neither can be mistaken for the other.
export const accessPrefix = 'exa_mcp_at_'
const accessPattern = /^exa_mcp_at_[\w-]{43}$/
export const isAccessToken = (token: string) => accessPattern.test(token)

export interface OAuthAccess {
  id: string
  member_id: string
  member_version: string
  tools: string
}

// Joining on the member version makes every key reset also end OAuth access.
const live = `FROM mcp_oauth_grants oauth JOIN member_mcp access
  ON access.member_id=oauth.member_id AND access.version=oauth.member_version
  WHERE oauth.access_hash=? AND oauth.access_expires>?`

export function findAccess(env: Env, hash: string) {
  return env.DB.prepare('SELECT oauth.id,oauth.member_id,oauth.member_version,oauth.tools ' + live)
    .bind(hash, new Date().toISOString())
    .first<OAuthAccess>()
}

export function accessGuard(hash: string, version: string) {
  return {
    sql: `EXISTS(SELECT 1 ${live} AND access.version=?)`,
    params: [hash, new Date().toISOString(), version],
  }
}

export async function recordAccess(
  env: Env,
  hash: string,
  version: string,
  revision: number,
  tool: PersonalTool | string,
) {
  const guard = accessGuard(hash, version)
  const result = await env.DB.prepare(
    `UPDATE mcp_oauth_grants SET last_tool=?,last_used=? WHERE access_hash=? AND ${guard.sql}
     AND EXISTS(SELECT 1 FROM workspace_state WHERE id=1 AND revision=?)`,
  )
    .bind(tool, new Date().toISOString(), hash, ...guard.params, revision)
    .run()
  return result.meta.changes === 1
}

// A key being created, replaced or narrowed must not end separate app connections.
// Run in the same batch as the version change it follows.
export function carryAccess(env: Env, memberId: string, from: string, to: string) {
  return env.DB.prepare(
    `UPDATE mcp_oauth_grants SET member_version=? WHERE member_id=? AND member_version=?
     AND EXISTS(SELECT 1 FROM member_mcp WHERE member_id=? AND version=?)`,
  ).bind(to, memberId, from, memberId, to)
}

// Disconnects every app and cancels unused codes. Run in the same batch as the password change it follows.
export function endAccess(env: Env, memberId: string, when: { sql: string; params: string[] }) {
  return [
    env.DB.prepare(
      `DELETE FROM mcp_oauth_spent WHERE grant_id IN (SELECT id FROM mcp_oauth_grants WHERE member_id=?) AND ${when.sql}`,
    ).bind(memberId, ...when.params),
    env.DB.prepare(`DELETE FROM mcp_oauth_codes WHERE member_id=? AND ${when.sql}`).bind(
      memberId,
      ...when.params,
    ),
    env.DB.prepare(`DELETE FROM mcp_oauth_grants WHERE member_id=? AND ${when.sql}`).bind(
      memberId,
      ...when.params,
    ),
  ]
}
