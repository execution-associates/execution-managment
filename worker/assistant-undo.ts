import { undoCustomization, type AddedCustomization } from '../src/assistant-review'
import { allowed, hasStudio } from '../src/agent-permissions'
import { HttpError, json, readJsonObject } from './http'
import { writeWorkspace, type AuthContext, type Env } from './platform'

const conflict =
  'The customization changed or is in use. Review the pipeline and workflows before undoing it.'
const fields = ['pipelines', 'stages', 'rules'] as const

export async function undoAssistantCustomization(request: Request, env: Env, auth: AuthContext) {
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST.')
  const admin = auth.member.role === 'admin'
  if (!hasStudio(auth.member) || !allowed(auth.member, 'email'))
    throw new HttpError(403, 'You do not have permission to undo Studio customizations.')
  const body = await readJsonObject(request, 128000)
  if (body.confirm !== true) throw new HttpError(400, 'Confirm the customization undo first.')
  const added: AddedCustomization = {}
  for (const field of fields) {
    const rows: unknown = body[field]
    if (rows === undefined) continue
    if (!Array.isArray(rows) || !rows.length || rows.length > 20)
      throw new HttpError(400, 'Invalid customization receipt.')
    const ids = new Set<string>()
    for (const row of rows) {
      if (typeof row?.id !== 'string' || !row.id || ids.has(row.id))
        throw new HttpError(400, 'Invalid customization receipt.')
      ids.add(row.id)
    }
    Object.assign(added, { [field]: rows })
  }
  if (!Object.keys(added).length) throw new HttpError(400, 'Invalid customization receipt.')
  if (
    !admin &&
    (added.pipelines ||
      added.stages ||
      added.rules?.some((rule) => rule.draftedBy !== auth.member.id || rule.channel !== 'email'))
  )
    throw new HttpError(403, 'You can only undo your own paused Studio email drafts.')

  const workspace = auth.state.workspace
  let patch
  try {
    patch = undoCustomization(
      { memberId: auth.member.id, added, before: {}, after: {} },
      auth.member.id,
      workspace,
      { accent: 'default', theme: 'system', menu: 'auto' },
    )
  } catch {
    throw new HttpError(409, conflict)
  }
  const stages = JSON.stringify(added.stages?.map(({ id }) => id) ?? [])
  const rules = JSON.stringify(added.rules?.map(({ id }) => id) ?? [])
  const saved = await writeWorkspace(
    env,
    auth.state,
    { ...workspace, ...patch },
    {
      sessionHash: auth.sessionHash,
      condition: {
        sql: `NOT EXISTS (SELECT 1 FROM crm_deals WHERE stage_id IN (SELECT value FROM json_each(?)))
        AND NOT EXISTS (SELECT 1 FROM automation_outbox WHERE rule_id IN (SELECT value FROM json_each(?)))
        AND NOT EXISTS (
          SELECT 1 FROM (
            SELECT draft, published FROM website_settings
            UNION ALL
            SELECT draft, published FROM website_landing_pages
          ) AS pages
          JOIN json_each(?) AS stage
            ON stage.value IN (json_extract(pages.draft, '$.dealStageId'), json_extract(pages.published, '$.dealStageId'))
        )`,
        params: [stages, rules, stages],
      },
    },
  )
  if (!saved) throw new HttpError(409, conflict)
  return json({ ok: true })
}
