import type { AuthContext, Env, sessionWriteCondition } from './platform'
import { canAccess } from './access'
import { HttpError, json, readJsonObject } from './http'
export async function drafts(req: Request, env: Env, auth: AuthContext) {
  if (!canAccess(auth.member, 'Inbox')) throw new HttpError(403, 'Inbox access required.')
  const member = auth.member.id
  if (req.method === 'GET') {
    const { results } = await env.DB.prepare(
      'SELECT id,draft,updated FROM mail_drafts WHERE member_id=? ORDER BY updated DESC LIMIT 40',
    )
      .bind(member)
      .all<{ id: string; draft: string; updated: string }>()
    return json({
      drafts: results.map((r) => ({ ...JSON.parse(r.draft), draftId: r.id, updated: r.updated })),
    })
  }
  if (req.method !== 'POST') throw new HttpError(405, 'Use POST.')
  const input = await readJsonObject(req, 65536)
  if (typeof input.id !== 'string' || !/^[-\da-f]{36}$/i.test(input.id))
    throw new HttpError(400, 'Invalid draft.')
  if (input.remove === true) {
    await env.DB.prepare('DELETE FROM mail_drafts WHERE id=? AND member_id=?').bind(input.id, member).run()
    return json({ ok: true })
  }
  await saveMailDraft(env, auth, input.id, input)
  return json({ ok: true })
}

export async function saveMailDraft(
  env: Env,
  auth: AuthContext,
  id: string,
  input: Record<string, unknown>,
  condition?: ReturnType<typeof sessionWriteCondition>,
) {
  if (!canAccess(auth.member, 'Inbox')) throw new HttpError(403, 'Inbox access required.')
  const member = auth.member.id
  const draft: Record<string, string | boolean> = {}
  for (const key of ['to', 'from', 'cc', 'bcc', 'subject', 'body', 'replyToId']) {
    const val = input[key]
    if (val === undefined) continue
    if (typeof val !== 'string' || val.length > (key === 'body' ? 10000 : 5000))
      throw new HttpError(400, 'Invalid draft field.')
    draft[key] = val
  }
  for (const key of ['gmail', 'reply', 'copies', 'formatted']) draft[key] = input[key] === true
  const content = JSON.stringify(draft)
  const saved = await env.DB.prepare(
    'INSERT INTO mail_drafts(id,member_id,draft,updated) SELECT ?,?,?,? ' +
      'WHERE (SELECT count(*) FROM mail_drafts WHERE member_id=? AND id<>?)<40 ' +
      (condition
        ? 'AND (' + condition.sql + ') ON CONFLICT(id) DO NOTHING'
        : 'ON CONFLICT(id) DO UPDATE SET draft=excluded.draft,updated=excluded.updated WHERE member_id=excluded.member_id'),
  )
    .bind(id, member, content, new Date().toISOString(), member, id, ...(condition?.params ?? []))
    .run()
  if (saved.meta.changes) return
  if (
    condition &&
    (await env.DB.prepare(
      'SELECT 1 FROM mail_drafts WHERE id=? AND member_id=? AND draft=? AND (' + condition.sql + ')',
    )
      .bind(id, member, content, ...condition.params)
      .first())
  )
    return
  throw new HttpError(409, 'Draft unavailable or 40 drafts already saved.')
}
