import { storeStudioReview, beginStudioReview } from './studio-review'
import { checkAppearanceScope } from '../src/assistant'
import { pageInstructions } from '../src/page-context'
import { sharedEnabled } from './member-mcp'
import { digest, HttpError, json, readJsonObject, requiredText } from './http'
import { requireWorkspace, type Env, type AuthContext } from './platform'
import { allowed } from '../src/agent-permissions'
import { agentPrompt, agentSuggestion } from './agent-permissions'
import { sections } from './access'
import { parsePageAnswer } from '../src/site-edit'
import { draftFormat, parseDraft } from './structured'
import { sitePrompt } from './site-prompt'

const ttl = 15 * 60_000
export const canPair = async (env: Env) =>
  Boolean(
    env.MCP_TOKEN &&
    env.MCP_TOKEN.length >= 32 &&
    env.MCP_TOKEN !== env.ADMIN_TOKEN &&
    env.MCP_TOKEN !== env.DEV_TOKEN &&
    env.MCP_SCOPES?.split(/[\s,]+/).includes('studio:chat') &&
    (await sharedEnabled(env)),
  )
export async function pruneStudio(env: Env) {
  await env.DB.prepare('DELETE FROM studio_reviews WHERE expires<=?').bind(Date.now()).run()
  await env.DB.prepare('DELETE FROM studio_clients WHERE expires_at<=?').bind(Date.now()).run()
  await env.DB.prepare('DELETE FROM studio_turns WHERE expires_at <= ?').bind(Date.now()).run()
}
async function pairHash(value: unknown) {
  if (typeof value !== 'string' || !/^[a-f0-9-]{36}$/.test(value))
    throw new HttpError(400, 'Invalid chat code.')
  return digest(value)
}
export async function pairedChat(
  request: Request,
  env: Env,
  auth: AuthContext,
  client?: { pair_hash: string; client: string },
) {
  if (!client && !(await canPair(env)))
    throw new HttpError(403, 'Enable studio:chat on your MCP connection first.')
  const body = await readJsonObject(request, client ? 160000 : 12000)
  const session = auth.sessionHash
  if (client && client.client !== body.client) throw new HttpError(409, 'Pair the selected CLI first.')
  const hash = client?.pair_hash ?? (await pairHash(body.code))
  if (body.action === 'cancel') {
    await env.DB.prepare('DELETE FROM studio_turns WHERE session_hash=? AND pair_hash=? AND turn_id=?')
      .bind(session, hash, requiredText(body.id, 'turn', 36))
      .run()
    return json({ ok: true })
  }
  if (body.action === 'ask') {
    const section = sections.find((s) => s === body.section) ?? 'Overview'
    const question = requiredText(body.message, 'request', 4000)
    if (auth.member.role !== 'admin' && (body.kind || body.siteEdit !== undefined))
      throw new HttpError(403, 'This request requires an administrator.')
    const kind = client && draftFormat(body.kind) ? body.kind : undefined
    const page = client && !kind ? sitePrompt(body.siteEdit) : undefined
    const siteEdit = page ? (body.siteEdit as { target: string; selection?: string }) : undefined
    let context = ''
    try {
      if (!kind && !page && allowed(auth.member, 'appearance'))
        context = pageInstructions(body.pageContext, auth.member, section)
    } catch {
      throw new HttpError(400, 'Refresh this page to update your preferences.')
    }
    const history =
      client && !kind && Array.isArray(body.history)
        ? body.history.slice(-8).map((item) => ({
            role: item?.role === 'assistant' ? 'assistant' : 'user',
            content: requiredText(item?.content, 'chat message', 5000),
          }))
        : []
    const id = crypto.randomUUID()
    await beginStudioReview(env, auth, id)
    await env.DB.prepare(
      'INSERT INTO studio_turns(session_hash,pair_hash,turn_id,prompt,expires_at) VALUES(?,?,?,?,?) ON CONFLICT(session_hash) DO UPDATE SET pair_hash=excluded.pair_hash,turn_id=excluded.turn_id,prompt=excluded.prompt,expires_at=excluded.expires_at,answer=NULL',
    )
      .bind(
        session,
        hash,
        id,
        JSON.stringify({
          section,
          question,
          history,
          page,
          siteTarget: siteEdit?.target,
          selection: siteEdit?.selection,
          kind,
          context,
          personal: !!client,
        }),
        Date.now() + ttl,
      )
      .run()
    return json({ id })
  }
  if (body.action !== 'poll') throw new HttpError(400, 'Invalid chat request.')
  const id = requiredText(body.id, 'turn', 36)
  const row = await env.DB.prepare(
    'SELECT answer,prompt FROM studio_turns WHERE session_hash=? AND pair_hash=? AND turn_id=? AND expires_at>?',
  )
    .bind(session, hash, id, Date.now())
    .first<{ answer: string | null; prompt: string }>()
  if (!row) throw new HttpError(410, 'Request expired or replaced. Send a new message.')
  if (!row.answer) return json({ waiting: true })
  const { kind, editedPage, siteTarget, selection, question, section, context } = JSON.parse(row.prompt)
  if (draftFormat(kind)) {
    try {
      return json({ answer: parseDraft(kind, row.answer) })
    } catch {
      throw new HttpError(
        422,
        'The CLI could not draft a supported response. Check the runner or try a simpler request.',
      )
    }
  }
  try {
    return json({
      answer: editedPage
        ? parsePageAnswer(row.answer, { target: siteTarget ?? 'Whole page', selection }, question)
        : await storeStudioReview(
            env,
            auth,
            'cli',
            id,
            checkAppearanceScope(
              agentSuggestion(row.answer, auth.state.workspace, auth.member, Boolean(context)),
              question ?? '',
              section ?? 'Overview',
            ),
          ),
    })
  } catch {
    throw new HttpError(409, 'The workspace changed. Ask your agent for an updated proposal.')
  }
}

const liveSession =
  'EXISTS (SELECT 1 FROM member_sessions s WHERE s.token_hash=studio_turns.session_hash AND s.revoked_at IS NULL AND s.expires_at>?)'
export async function pairedTool(env: Env, args: Record<string, unknown>, reply: boolean) {
  return studioTurn(env, await pairHash(args.code), args, reply, false)
}
export async function studioTurn(
  env: Env,
  hash: string,
  args: Record<string, unknown>,
  reply: boolean,
  personal = true,
) {
  const now = new Date().toISOString()
  const row = await env.DB.prepare(
    'SELECT turn_id,prompt,s.member_id FROM studio_turns JOIN member_sessions s ON s.token_hash=session_hash WHERE pair_hash=? AND answer IS NULL AND studio_turns.expires_at>? AND s.revoked_at IS NULL AND s.expires_at>?',
  )
    .bind(hash, Date.now(), now)
    .first<{ turn_id: string; prompt: string; member_id: string }>()
  if (!row) return { status: 'no_pending_request' }
  const { workspace } = await requireWorkspace(env)
  const actor = workspace.members.find((member) => member.id === row.member_id)
  const prompt = JSON.parse(row.prompt)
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
      format:
        draftFormat(kind) ??
        page ??
        [agentPrompt(workspace, actor, section), prompt.context].filter(Boolean).join('\n'),
    }
  if (args.turnId !== row.turn_id) throw new HttpError(409, 'The pending message changed.')
  let answer = requiredText(args.answer, 'JSON answer', 30000)
  try {
    if (draftFormat(kind)) {
      // CLI failures return a reply object. End that turn so the browser can offer an immediate retry.
      if (typeof JSON.parse(answer).reply !== 'string') parseDraft(kind, answer)
    } else if (page) {
      const { siteTarget, selection } = prompt
      answer = JSON.stringify(
        parsePageAnswer(answer, { target: siteTarget ?? 'Whole page', selection }, question),
      )
    } else {
      checkAppearanceScope(
        agentSuggestion(answer, workspace, actor, Boolean(prompt.context)),
        question,
        section,
      )
    }
  } catch {
    throw new HttpError(400, 'Invalid answer. Use the requested JSON format and valid fields.')
  }
  const written = await env.DB.prepare(
    'UPDATE studio_turns SET answer=?,prompt=? WHERE pair_hash=? AND turn_id=? AND answer IS NULL AND expires_at>? AND ' +
      liveSession,
  )
    .bind(
      answer,
      kind
        ? JSON.stringify({ kind })
        : page
          ? JSON.stringify({
              editedPage: true,
              siteTarget: prompt.siteTarget,
              selection: prompt.selection,
              question,
            })
          : JSON.stringify({ context: Boolean(prompt.context), question, section }),
      hash,
      row.turn_id,
      Date.now(),
      new Date().toISOString(),
    )
    .run()
  if (!written.meta.changes) throw new HttpError(409, 'The message expired or already has a reply.')
  return { status: 'submitted_for_review' }
}
