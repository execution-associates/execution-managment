import { compatibleLayout, maxViews } from '../src/record-views'
import { viewColumns } from '../src/view-columns'
import { canAccess, type AuthContext, type Env } from './platform'
import { json, readJsonObject, requiredText, HttpError } from './http'

export async function teamViews(request: Request, env: Env, auth: AuthContext) {
  const { member, state, sessionHash } = auth
  const get = request.method === 'GET'
  if (!get && request.method !== 'POST') throw new HttpError(405, 'Use GET or POST.')
  if (!member.active || (!get && member.role !== 'admin'))
    throw new HttpError(403, 'Only administrators can publish or remove team views.')
  const body = get ? undefined : await readJsonObject(request, 32000)
  const area = get ? new URL(request.url).searchParams.get('area') : body?.area
  if (area !== 'Contacts' && area !== 'Pipeline' && area !== 'Projects')
    throw new HttpError(400, 'Choose a workspace page.')
  if (!canAccess(member, area)) throw new HttpError(403, 'You do not have access to this page.')
  if (get) {
    const { results } = await env.DB.prepare(
      'SELECT id,layout FROM crm_team_views WHERE area=? ORDER BY name',
    )
      .bind(area)
      .all<{ id: string; layout: string }>()
    return json({ views: results.map((row) => ({ id: row.id, layout: JSON.parse(row.layout) })) })
  }
  const now = new Date().toISOString()
  const guard =
    'EXISTS (SELECT 1 FROM workspace_state WHERE id=1 AND revision=?) AND EXISTS (SELECT 1 FROM member_sessions WHERE token_hash=? AND member_id=? AND revoked_at IS NULL AND expires_at>?)'
  const params = [state.revision, sessionHash, member.id, now]
  if (body?.remove !== undefined) {
    const id = requiredText(body.remove, 'view ID', 100)
    const result = await env.DB.prepare('DELETE FROM crm_team_views WHERE id=? AND area=? AND ' + guard)
      .bind(id, area, ...params)
      .run()
    if (!result.meta.changes) throw new HttpError(409, 'View or access changed. Refresh and retry.')
    return json({ ok: true })
  }
  const layout = compatibleLayout(body?.layout, viewColumns[area])
  if (!layout) throw new HttpError(400, 'Save a named layout for this page first.')
  const id = crypto.randomUUID()
  const result = await env.DB.prepare(
    'INSERT INTO crm_team_views(id,area,name,layout,created_by,created_at) SELECT ?,?,?,?,?,? WHERE ' +
      guard +
      ' AND (SELECT COUNT(*) FROM crm_team_views WHERE area=?)<? ON CONFLICT(area,name) DO NOTHING',
  )
    .bind(id, area, layout.name, JSON.stringify(layout), member.id, now, ...params, area, maxViews)
    .run()
  if (!result.meta.changes)
    throw new HttpError(
      409,
      'Check the name is unique and there are fewer than 30 team views. Refresh if access changed.',
    )
  return json({ id }, 201)
}
