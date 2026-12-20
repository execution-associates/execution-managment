import * as Contracts from '../src/contracts'
import { Effect } from 'effect'
import * as Fx from './effects'
import { sharedEnabledEffect } from './member-mcp'
import { digest, HttpError, json, reply, readJsonObject, requiredText } from './http'
import { requireWorkspaceEffect, type Env, type AuthContext } from './platform'
import { allowed } from '../src/agent-permissions'
import { agentPrompt, agentSuggestion } from './agent-permissions'
import { sections } from './access'
import { parsePageAnswer } from '../src/site-edit'
import { draftFormat, parseDraft } from './structured'
import { sitePrompt } from './site-prompt'

const ttl = 15 * 60_000
export const canPair = (env: Env) =>
  env.MCP_TOKEN &&
  env.MCP_TOKEN.length >= 32 &&
  env.MCP_TOKEN !== env.ADMIN_TOKEN &&
  env.MCP_TOKEN !== env.DEV_TOKEN &&
  env.MCP_SCOPES?.split(/[\s,]+/).includes('studio:chat')
    ? Effect.provideService(sharedEnabledEffect, Fx.Bindings, env)
    : Effect.succeed(false)
export function pruneStudio(env: Env) {
  return Effect.gen(function* () {
    yield* Fx.query(() =>
      env.DB.prepare('DELETE FROM studio_clients WHERE expires_at<=?').bind(Date.now()).run(),
    )
    yield* Fx.query(() =>
      env.DB.prepare('DELETE FROM studio_turns WHERE expires_at <= ?').bind(Date.now()).run(),
    )
  })
}
function pairHash(value: unknown) {
  return Effect.gen(function* () {
    if (typeof value !== 'string' || !/^[a-f0-9-]{36}$/.test(value))
      return yield* new HttpError(400, 'Invalid chat code.')
    return yield* Fx.wait(digest(value))
  })
}
export function pairedChat(
  request: Request,
  env: Env,
  auth: AuthContext,
  client?: { pair_hash: string; client: string },
) {
  return Effect.gen(function* () {
    if (!client && !(yield* canPair(env)))
      return yield* new HttpError(403, 'Enable studio:chat on your MCP connection first.')
    const body = yield* Fx.wait(readJsonObject(request, client ? 160000 : 12000))
    const session = auth.sessionHash
    if (client && client.client !== body.client)
      return yield* new HttpError(409, 'Pair the selected CLI first.')
    const hash = client?.pair_hash ?? (yield* pairHash(body.code))
    if (body.action === 'cancel') {
      const turnId = yield* Fx.validate(requiredText, body.id, 'turn', 36)
      yield* Fx.query(() =>
        env.DB.prepare('DELETE FROM studio_turns WHERE session_hash=? AND pair_hash=? AND turn_id=?')
          .bind(session, hash, turnId)
          .run(),
      )
      return yield* reply(Contracts.Ok, { ok: true })
    }
    if (body.action === 'ask') {
      const section = sections.find((s) => s === body.section) ?? 'Overview'
      const question = yield* Fx.validate(requiredText, body.message, 'request', 4000)
      if (auth.member.role !== 'admin' && (body.kind || body.siteEdit !== undefined))
        return yield* new HttpError(403, 'This request requires an administrator.')
      const kind = client && draftFormat(body.kind) ? body.kind : undefined
      const page = client && !kind ? yield* Fx.validate(sitePrompt, body.siteEdit) : undefined
      const previous = body.history
      const history =
        client && !kind && Array.isArray(previous)
          ? yield* Fx.guard(() =>
              previous.slice(-8).map((item) => ({
                role: item?.role === 'assistant' ? 'assistant' : 'user',
                content: requiredText(item?.content, 'chat message', 5000),
              })),
            )
          : []
      const id = crypto.randomUUID()
      yield* Fx.query(() =>
        env.DB.prepare(
          'INSERT INTO studio_turns(session_hash,pair_hash,turn_id,prompt,expires_at) VALUES(?,?,?,?,?) ON CONFLICT(session_hash) DO UPDATE SET pair_hash=excluded.pair_hash,turn_id=excluded.turn_id,prompt=excluded.prompt,expires_at=excluded.expires_at,answer=NULL',
        )
          .bind(
            session,
            hash,
            id,
            JSON.stringify({ section, question, history, page, kind, personal: !!client }),
            Date.now() + ttl,
          )
          .run(),
      )
      return yield* reply(Contracts.AssistantTurnId, { id })
    }
    if (body.action !== 'poll') return yield* new HttpError(400, 'Invalid chat request.')
    const id = yield* Fx.validate(requiredText, body.id, 'turn', 36)
    const row = yield* Fx.query(() =>
      env.DB.prepare(
        'SELECT answer,prompt FROM studio_turns WHERE session_hash=? AND pair_hash=? AND turn_id=? AND expires_at>?',
      )
        .bind(session, hash, id, Date.now())
        .first<{ answer: string | null; prompt: string }>(),
    )
    if (!row) return yield* new HttpError(410, 'Request expired or replaced. Send a new message.')
    if (!row.answer) return json({ waiting: true })
    const kind = (yield* Fx.validate(JSON.parse, row.prompt)).kind
    if (draftFormat(kind)) {
      try {
        return yield* reply(Contracts.DraftAnswerResponse, { answer: parseDraft(kind, row.answer) })
      } catch {
        return yield* new HttpError(
          422,
          'The CLI could not draft a supported response. Check the runner or try a simpler request.',
        )
      }
    }
    try {
      return json({
        answer: JSON.parse(row.prompt).editedPage
          ? parsePageAnswer(row.answer)
          : agentSuggestion(row.answer, auth.state.workspace, auth.member),
      })
    } catch {
      return yield* new HttpError(409, 'The workspace changed. Ask your agent for an updated proposal.')
    }
  })
}

const liveSession =
  'EXISTS (SELECT 1 FROM member_sessions s WHERE s.token_hash=studio_turns.session_hash AND s.revoked_at IS NULL AND s.expires_at>?)'
export function pairedTool(env: Env, args: Record<string, unknown>, reply: boolean) {
  return Effect.gen(function* () {
    return yield* studioTurn(env, yield* pairHash(args.code), args, reply, false)
  })
}
export function studioTurn(
  env: Env,
  hash: string,
  args: Record<string, unknown>,
  reply: boolean,
  personal = true,
) {
  return Effect.gen(function* () {
    const now = new Date().toISOString()
    const row = yield* Fx.query(() =>
      env.DB.prepare(
        'SELECT turn_id,prompt,s.member_id FROM studio_turns JOIN member_sessions s ON s.token_hash=session_hash WHERE pair_hash=? AND answer IS NULL AND studio_turns.expires_at>? AND s.revoked_at IS NULL AND s.expires_at>?',
      )
        .bind(hash, Date.now(), now)
        .first<{ turn_id: string; prompt: string; member_id: string }>(),
    )
    if (!row) return { status: 'no_pending_request' }
    const { workspace } = yield* requireWorkspaceEffect().pipe(Effect.provideService(Fx.Bindings, env))
    const actor = workspace.members.find((member) => member.id === row.member_id)
    const prompt = yield* Fx.validate(JSON.parse, row.prompt)
    const { section, question, history, page, kind } = prompt
    if (
      !actor ||
      !allowed(actor, 'cli') ||
      (actor.role !== 'admin' && (!personal || !prompt.personal || page || kind))
    )
      return { status: 'no_pending_request' }
    if (!reply)
      return {
        turnId: row.turn_id,
        question,
        ...(history?.length ? { history } : {}),
        format: draftFormat(kind) ?? page ?? agentPrompt(workspace, actor, section),
      }
    if (args.turnId !== row.turn_id) return yield* new HttpError(409, 'The pending message changed.')
    const answer = yield* Fx.validate(requiredText, args.answer, 'JSON answer', 30000)
    try {
      if (draftFormat(kind)) {
        // CLI failures return a reply object. End that turn so the browser can offer an immediate retry.
        if (typeof JSON.parse(answer).reply !== 'string') parseDraft(kind, answer)
      } else if (page) parsePageAnswer(answer)
      else agentSuggestion(answer, workspace, actor)
    } catch {
      return yield* new HttpError(400, 'Invalid answer. Use the requested JSON format and valid fields.')
    }
    const written = yield* Fx.query(() =>
      env.DB.prepare(
        'UPDATE studio_turns SET answer=?,prompt=? WHERE pair_hash=? AND turn_id=? AND answer IS NULL AND expires_at>? AND ' +
          liveSession,
      )
        .bind(
          answer,
          kind ? JSON.stringify({ kind }) : page ? '{"editedPage":true}' : '{}',
          hash,
          row.turn_id,
          Date.now(),
          new Date().toISOString(),
        )
        .run(),
    )
    if (!written.meta.changes) return yield* new HttpError(409, 'The message expired or already has a reply.')
    return { status: 'submitted_for_review' }
  })
}
