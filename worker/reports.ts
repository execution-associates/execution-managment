import { operationsData } from './operations'
import { aggregate, type Rollup } from '../src/reports/aggregate'
import { calculation, sources, validGroup, interval, validPeriod } from '../src/reports/spec'
import type { Env, AuthContext, WorkspaceState } from './platform'
import { readJsonObject, json, HttpError } from './http'

export async function reportsRoute(request: Request, env: Env, auth: AuthContext) {
  if (auth.member.role !== 'admin') throw new HttpError(403, 'Administrator access required.')
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST.')
  const { source, group, period } = await readJsonObject(request, 1024)
  return json(await reportRows(env, auth.state, source, group, period))
}
export async function reportRows(
  env: Env,
  state: WorkspaceState,
  source: unknown,
  group: unknown,
  period: unknown = 'all',
) {
  if (typeof group !== 'string' || !validGroup(source, group) || !validPeriod(source, period))
    throw new HttpError(400, 'Unsupported report grouping.')
  const range = interval(period)
  if (source === 'aging') {
    const days = Number(period.slice(4))
    const stats = await operationsData(env, state, { topic: 'pipeline', rank: 'value', quiet: days, days })
    return aggregate(state.workspace, source, group, undefined, range, stats.stages)
  }
  let rows: Rollup[] | undefined
  if (!state.embedded && source !== 'payments') {
    const dimension =
      group === 'owner'
        ? 'owner_id'
        : group === 'month'
          ? "substr(json_extract(data,'$.updatedAt'),1,7)"
          : "''"
    const sql =
      source === 'contacts'
        ? group === 'company'
          ? 'SELECT company AS label,count(*) AS n FROM crm_contacts GROUP BY company'
          : "SELECT '' AS label,count(*) AS n FROM crm_contacts"
        : 'SELECT stage_id AS stage,' +
          dimension +
          ' AS label,count(*) AS n,sum(amount) AS amount FROM crm_deals ' +
          (range
            ? "WHERE julianday(json_extract(data,'$.updatedAt')) >= julianday(?) AND julianday(json_extract(data,'$.updatedAt')) < julianday(?) "
            : '') +
          'GROUP BY stage_id,label'
    const query = env.DB.prepare(sql + ' LIMIT 5001')
    rows = (
      await (range ? query.bind(...range.map((ms) => new Date(ms).toISOString())) : query).all<Rollup>()
    ).results
    if (rows.length > 5000) throw new HttpError(422, 'Over 5,000 groups. Choose a broader grouping or Total.')
  }
  return aggregate(state.workspace, source, group, rows, range)
}

export async function agentReport(env: Env, state: WorkspaceState, args: Record<string, unknown>) {
  const { source, group, formula, offset = 0 } = args
  if (
    !validGroup(source, group) ||
    group === 'owner' ||
    group === 'company' ||
    typeof formula !== 'string' ||
    typeof offset !== 'number' ||
    !Number.isSafeInteger(offset) ||
    offset < 0
  )
    throw new HttpError(400, 'Choose an available aggregate and a valid offset.')
  let evaluate
  try {
    evaluate = calculation(formula, sources[source].fields)
  } catch {
    throw new HttpError(400, 'Check the calculation against the source fields.')
  }
  const rows = await reportRows(env, state, source, group, args.period)
  const page = rows.slice(offset, offset + 100)
  return {
    source,
    group,
    formula,
    period: args.period ?? 'all',
    revision: state.revision,
    totalGroups: rows.length,
    nextOffset: offset + page.length < rows.length ? offset + page.length : null,
    items: page.map(({ label, values }) => ({ label: label.slice(0, 250), result: evaluate(values) })),
  }
}
