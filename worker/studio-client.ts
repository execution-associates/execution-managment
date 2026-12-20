import * as Contracts from '../src/contracts'
import { Effect } from 'effect'
import * as Fx from './effects'
import { allowed } from '../src/agent-permissions'
import { digest, HttpError, json, reply, newToken, readJsonObject } from './http'
import { requireWorkspaceEffect, type AuthContext, type Env } from './platform'
import { studioTurn } from './paired'

const live =
  'EXISTS (SELECT 1 FROM member_sessions s WHERE s.token_hash=studio_clients.session_hash AND s.revoked_at IS NULL AND s.expires_at>?)'
type Client = { client: string; pair_hash: string; last_seen: number }
export function connectedClient(env: Env, session: string) {
  return Effect.gen(function* () {
    return yield* Fx.query(() =>
      env.DB.prepare(
        'SELECT client,pair_hash,last_seen FROM studio_clients WHERE session_hash=? AND expires_at>? AND last_seen>0',
      )
        .bind(session, Date.now())
        .first<Client>(),
    )
  })
}
export function clientAdmin(request: Request, env: Env, auth: AuthContext) {
  return Effect.gen(function* () {
    const session = auth.sessionHash
    if (request.method === 'GET') {
      const row = yield* connectedClient(env, session)
      return yield* reply(Contracts.AssistantClientStatus, {
        client: row?.client ?? null,
        online: !!row && row.last_seen > Date.now() - 125000,
      })
    }
    if (request.method !== 'POST') return yield* new HttpError(405, 'Use POST.')
    const body = yield* Fx.wait(readJsonObject(request, 500))
    if (body.action !== 'disconnect' && body.action !== 'begin')
      return yield* new HttpError(400, 'Invalid action.')
    if (body.action === 'begin' && body.client !== 'codex' && body.client !== 'claude')
      return yield* new HttpError(400, 'Select your CLI.')
    const cleanup = env.DB.prepare(
      'DELETE FROM studio_turns WHERE session_hash=? AND pair_hash IN (SELECT pair_hash FROM studio_clients WHERE session_hash=?)',
    ).bind(session, session)
    if (body.action === 'disconnect') {
      yield* Fx.query(() =>
        env.DB.batch([
          cleanup,
          env.DB.prepare('DELETE FROM studio_clients WHERE session_hash=?').bind(session),
        ]),
      )
      return yield* reply(Contracts.Ok, { ok: true })
    }
    const key = newToken()
    const keyHash = yield* Fx.wait(digest(key))
    const initialGrant = yield* Fx.wait(digest(newToken()))
    yield* Fx.query(() =>
      env.DB.batch([
        cleanup,
        env.DB.prepare(
          'INSERT OR REPLACE INTO studio_clients(session_hash,token_hash,pair_hash,client,expires_at) VALUES(?,?,?,?,?)',
        ).bind(session, keyHash, initialGrant, body.client, Date.now() + 5 * 60000),
      ]),
    )
    return yield* reply(Contracts.AssistantClientKey, { key })
  })
}

// This endpoint accepts only a short-lived CLI grant, never CRM cookies or a workspace MCP token.
export function studioRunner(request: Request, env: Env) {
  return Effect.gen(function* () {
    if (request.method !== 'POST') return yield* new HttpError(405, 'Use POST.')
    const token = request.headers.get('Authorization')?.match(/^Bearer ([\w-]{43})$/)?.[1]
    const denied = () => new HttpError(401, 'The connection has expired. Pair again in the CRM.')
    if (!token) return yield* Effect.fail(denied())
    const hash = yield* Fx.wait(digest(token))
    const body = yield* Fx.wait(readJsonObject(request, 40000))
    const now = Date.now()
    const row = yield* Fx.query(() =>
      env.DB.prepare(
        'SELECT c.client,c.pair_hash,c.last_seen,s.member_id FROM studio_clients c JOIN member_sessions s ON s.token_hash=c.session_hash WHERE c.token_hash=? AND c.expires_at>? AND s.revoked_at IS NULL AND s.expires_at>?',
      )
        .bind(hash, now, new Date(now).toISOString())
        .first<Client & { member_id: string }>(),
    )
    if (!row || row.client !== body.client) return yield* Effect.fail(denied())
    if (body.action === 'connect') {
      if (row.last_seen) return yield* Effect.fail(denied())
      const state = yield* requireWorkspaceEffect().pipe(Effect.provideService(Fx.Bindings, env))
      if (!state.workspace.members.some((m) => m.id === row.member_id && allowed(m, 'cli')))
        return yield* Effect.fail(denied())
      const grant = newToken()
      const grantHash = yield* Fx.wait(digest(grant))
      const result = yield* Fx.query(() =>
        env.DB.prepare(
          'UPDATE studio_clients SET token_hash=?,last_seen=?,expires_at=? WHERE token_hash=? AND last_seen=0 AND expires_at>? AND ' +
            live,
        )
          .bind(grantHash, now, now + 8 * 3600000, hash, now, new Date().toISOString())
          .run(),
      )
      if (!result.meta.changes) return yield* Effect.fail(denied())
      return json({ grant })
    }
    if (!row.last_seen) return yield* Effect.fail(denied())
    if (body.action !== 'next' && body.action !== 'reply')
      return yield* new HttpError(400, 'Unknown CLI action.')
    if (now - row.last_seen > 15000)
      yield* Fx.query(() =>
        env.DB.prepare('UPDATE studio_clients SET last_seen=? WHERE token_hash=?').bind(now, hash).run(),
      )
    return json(yield* studioTurn(env, row.pair_hash, body, body.action === 'reply'))
  })
}
