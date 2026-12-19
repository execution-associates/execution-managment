import { allowed } from '../src/agent-permissions'
import { digest, HttpError, json, newToken, readJsonObject } from './http'
import { requireWorkspace, type AuthContext, type Env } from './platform'
import { studioTurn } from './paired'

const live =
  'EXISTS (SELECT 1 FROM member_sessions s WHERE s.token_hash=studio_clients.session_hash AND s.revoked_at IS NULL AND s.expires_at>?)'
type Client = { client: string; pair_hash: string; last_seen: number }
export async function connectedClient(env: Env, session: string) {
  return env.DB.prepare(
    'SELECT client,pair_hash,last_seen FROM studio_clients WHERE session_hash=? AND expires_at>? AND last_seen>0',
  )
    .bind(session, Date.now())
    .first<Client>()
}
export async function clientAdmin(request: Request, env: Env, auth: AuthContext) {
  const session = auth.sessionHash
  if (request.method === 'GET') {
    const row = await connectedClient(env, session)
    return json({ client: row?.client ?? null, online: !!row && row.last_seen > Date.now() - 125000 })
  }
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST.')
  const body = await readJsonObject(request, 500)
  if (body.action !== 'disconnect' && body.action !== 'begin') throw new HttpError(400, 'Invalid action.')
  if (body.action === 'begin' && body.client !== 'codex' && body.client !== 'claude')
    throw new HttpError(400, 'Select your CLI.')
  const cleanup = env.DB.prepare(
    'DELETE FROM studio_turns WHERE session_hash=? AND pair_hash IN (SELECT pair_hash FROM studio_clients WHERE session_hash=?)',
  ).bind(session, session)
  if (body.action === 'disconnect') {
    await env.DB.batch([
      cleanup,
      env.DB.prepare('DELETE FROM studio_clients WHERE session_hash=?').bind(session),
    ])
    return json({ ok: true })
  }
  const key = newToken()
  await env.DB.batch([
    cleanup,
    env.DB.prepare(
      'INSERT OR REPLACE INTO studio_clients(session_hash,token_hash,pair_hash,client,expires_at) VALUES(?,?,?,?,?)',
    ).bind(session, await digest(key), await digest(newToken()), body.client, Date.now() + 5 * 60000),
  ])
  return json({ key })
}

// This endpoint accepts only a short-lived CLI grant, never CRM cookies or a workspace MCP token.
export async function studioRunner(request: Request, env: Env) {
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST.')
  const token = request.headers.get('Authorization')?.match(/^Bearer ([\w-]{43})$/)?.[1]
  const denied = () => new HttpError(401, 'The connection has expired. Pair again in the CRM.')
  if (!token) throw denied()
  const hash = await digest(token)
  const body = await readJsonObject(request, 40000)
  const now = Date.now()
  const row = await env.DB.prepare(
    'SELECT c.client,c.pair_hash,c.last_seen,s.member_id FROM studio_clients c JOIN member_sessions s ON s.token_hash=c.session_hash WHERE c.token_hash=? AND c.expires_at>? AND s.revoked_at IS NULL AND s.expires_at>?',
  )
    .bind(hash, now, new Date(now).toISOString())
    .first<Client & { member_id: string }>()
  if (!row || row.client !== body.client) throw denied()
  if (body.action === 'connect') {
    if (row.last_seen) throw denied()
    const state = await requireWorkspace(env)
    if (!state.workspace.members.some((m) => m.id === row.member_id && allowed(m, 'cli'))) throw denied()
    const grant = newToken()
    const result = await env.DB.prepare(
      'UPDATE studio_clients SET token_hash=?,last_seen=?,expires_at=? WHERE token_hash=? AND last_seen=0 AND expires_at>? AND ' +
        live,
    )
      .bind(await digest(grant), now, now + 8 * 3600000, hash, now, new Date().toISOString())
      .run()
    if (!result.meta.changes) throw denied()
    return json({ grant })
  }
  if (!row.last_seen) throw denied()
  if (body.action !== 'next' && body.action !== 'reply') throw new HttpError(400, 'Unknown CLI action.')
  if (now - row.last_seen > 15000)
    await env.DB.prepare('UPDATE studio_clients SET last_seen=? WHERE token_hash=?').bind(now, hash).run()
  return json(await studioTurn(env, row.pair_hash, body, body.action === 'reply'))
}
