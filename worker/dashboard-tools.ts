import { formats, kinds, periods, readCards, sources, validPeriod } from '../src/reports/spec'
import { HttpError, json } from './http'
import { keyGuard, type PersonalGrant } from './member-mcp'
import type { AuthContext, Env } from './platform'
import { agentReport } from './reports'

export const dashboardTools = ['dashboard_schema', 'preview_dashboard', 'draft_dashboard'] as const
export type DashboardTool = (typeof dashboardTools)[number]

const text = { type: 'string' }
const properties = {
  title: { ...text, maxLength: 100 },
  source: { ...text, enum: Object.keys(sources) },
  group: text,
  formula: { ...text, maxLength: 180 },
  kind: { ...text, enum: kinds },
  format: { ...text, enum: formats },
  period: { ...text, enum: Object.keys(periods) },
}
const card = {
  type: 'object',
  properties,
  required: ['title', 'source', 'group', 'formula', 'kind', 'format'],
  additionalProperties: false,
}
const cardsSchema = (maxItems: number) => ({
  type: 'object',
  properties: { cards: { type: 'array', items: card, minItems: 1, maxItems } },
  required: ['cards'],
  additionalProperties: false,
})
const previewLimit = 6

export const dashboardToolSchemas = {
  dashboard_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  preview_dashboard: cardsSchema(previewLimit),
  draft_dashboard: cardsSchema(24),
}

const aggregateGroup = (group: string) => group !== 'owner' && group !== 'company'
const unavailable = () => new HttpError(404, 'Dashboard design is unavailable.')

function explicitGrant(grant: PersonalGrant) {
  const key = keyGuard(grant)
  return {
    sql:
      key.sql +
      ' AND EXISTS(SELECT 1 FROM workspace_state WHERE id=1 AND revision=?)' +
      ' AND EXISTS(SELECT 1 FROM member_mcp, json_each(member_mcp.grants)' +
      " WHERE member_id=? AND json_type(member_mcp.grants)='array' AND json_each.value=?)",
    params: [...key.params, grant.state.revision, grant.member.id],
  }
}

export async function runDashboardTool(
  env: Env,
  grant: PersonalGrant,
  name: DashboardTool,
  args: Record<string, unknown>,
) {
  if (
    !grant.member.active ||
    grant.member.role !== 'admin' ||
    !grant.grants.some((tool: string) => tool === name)
  )
    throw unavailable()

  const guard = explicitGrant(grant)
  if (name !== 'draft_dashboard') {
    const current = await env.DB.prepare('SELECT 1 WHERE ' + guard.sql)
      .bind(...guard.params, name)
      .first()
    if (!current) throw unavailable()
  }
  if (name === 'dashboard_schema') {
    return {
      sources: Object.fromEntries(
        Object.entries(sources).map(([source, schema]) => [
          source,
          {
            fields: schema.fields,
            groups: schema.groups.filter(aggregateGroup),
            periods: Object.keys(periods).filter((period) =>
              validPeriod(source as keyof typeof sources, period),
            ),
          },
        ]),
      ),
      kinds,
      formats,
      cardLimit: 24,
      previewCardLimit: previewLimit,
      formula: 'Use source fields, decimals, parentheses and + - * /. Multiply ratios by 100 for percent.',
    }
  }

  let cards
  try {
    cards = readCards(args.cards)
  } catch {
    throw new HttpError(400, 'Check the chart definitions against dashboard_schema.')
  }
  if (cards.some(({ group }) => !aggregateGroup(group)))
    throw new HttpError(400, 'Choose a grouping from dashboard_schema.')

  if (name === 'preview_dashboard') {
    if (cards.length > previewLimit) throw new HttpError(400, 'Preview up to six charts at a time.')
    const previews = await Promise.all(
      cards.map(async (card) => ({
        card,
        ...(await agentReport(env, grant.state, card)),
      })),
    )
    return { previews }
  }

  const id = crypto.randomUUID()
  const expiresAt = new Date(Date.now() + 86400000).toISOString()
  const saved = await env.DB.prepare(
    'INSERT INTO report_dashboard_drafts(member_id,id,cards,expires_at) SELECT ?,?,?,? WHERE ' +
      guard.sql +
      ' ON CONFLICT(member_id) DO UPDATE SET id=excluded.id,cards=excluded.cards,expires_at=excluded.expires_at',
  )
    .bind(grant.member.id, id, JSON.stringify(cards), expiresAt, ...guard.params, name)
    .run()
  if (saved.meta.changes !== 1) throw new HttpError(409, 'Access or workspace changed. Try again.')
  return {
    id,
    expiresAt,
    chartCount: cards.length,
    review: 'Open Reporting studio, then Review agent draft.',
  }
}

export async function dashboardDraftRoute(request: Request, env: Env, auth: AuthContext) {
  if (!auth.member.active || auth.member.role !== 'admin') throw unavailable()
  if (request.method !== 'GET') throw new HttpError(405, 'Use GET.')
  const draft = await env.DB.prepare(
    'SELECT id,cards,expires_at FROM report_dashboard_drafts WHERE member_id=? AND expires_at>?',
  )
    .bind(auth.member.id, new Date().toISOString())
    .first<{ id: string; cards: string; expires_at: string }>()
  return json(
    draft ? { id: draft.id, cards: readCards(JSON.parse(draft.cards)), expiresAt: draft.expires_at } : null,
  )
}
