import { Effect } from 'effect'
import * as Fx from './effects'
import { localDeals, type QuietDeal } from '../src/briefing'
import { canAccess } from './access'
import { HttpError, json } from './http'
import type { AuthContext, Env } from './platform'

export function briefingRoute(request: Request, env: Env, { state, member }: AuthContext) {
  return Effect.gen(function* () {
    if (request.method !== 'GET') return yield* new HttpError(405, 'Use GET.')
    if (!canAccess(member, 'Pipeline')) return yield* new HttpError(403, 'Pipeline access required.')
    const days = Number(new URL(request.url).searchParams.get('days'))
    if (![7, 14, 30].includes(days)) return yield* new HttpError(400, 'Choose 7, 14 or 30 days.')
    if (state.embedded) return json(localDeals(state.workspace, member, days))
    const stages = state.workspace.stages.filter((s) => s.outcome === 'open').map((s) => s.id)
    if (!stages.length) return json([])
    const own = member.role === 'member'
    const sql =
      "SELECT id,substr(json_extract(data,'$.title'),1,160) AS title,amount AS value,json_extract(data,'$.updatedAt') AS updatedAt FROM crm_deals WHERE stage_id IN (SELECT value FROM json_each(?)) AND julianday(json_extract(data,'$.updatedAt'))<=julianday(?)" +
      (own ? ' AND owner_id=?' : '') +
      ' ORDER BY amount DESC,updatedAt ASC,id LIMIT 10'
    const rows = yield* Fx.query(() =>
      env.DB.prepare(sql)
        .bind(
          JSON.stringify(stages),
          new Date(Date.now() - days * 86400000).toISOString(),
          ...(own ? [member.id] : []),
        )
        .all<QuietDeal>(),
    )
    return json(rows.results)
  })
}
