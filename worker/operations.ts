import * as Contracts from '../src/contracts'
import { Effect } from 'effect'
import * as Fx from './effects'
import {
  comparePayments,
  emptyStage,
  day,
  localOperations,
  parseQuery,
  type StageStats,
  type StageSample,
  type Question,
} from '../src/reports/operations'
import { writeWorkspaceEffect, type Env, type AuthContext, type WorkspaceState } from './platform'
import { HttpError, reply, readJsonObject } from './http'

const joined =
  ' FROM crm_deals d LEFT JOIN crm_stage_visits v ON v.deal_id=d.id AND v.stage_id=d.stage_id AND v.exited_at IS NULL '
const lastChange =
  "CAST(ROUND((julianday(json_extract(d.data,'$.updatedAt'))-2440587.5)*86400000) AS INTEGER)"
const measured = 'v.entered_at IS NOT NULL AND v.entered_at<=?'
const estimate = 'v.entered_at IS NULL AND ' + lastChange + '<=?'
export function operationsData(env: Env, state: WorkspaceState, q: Question) {
  return Effect.gen(function* () {
    const now = Date.now()
    const w = state.workspace
    if (state.embedded) {
      const timing = yield* Fx.query(() =>
        env.DB.prepare('SELECT started_at FROM crm_timing_settings WHERE id=1').first<{
          started_at: number
        }>(),
      )
      return { ...localOperations(w, q, now), started: timing?.started_at ?? null }
    }
    const open = w.stages.filter((s) => s.outcome === 'open').map((s) => s.id)
    const cutoff = now - q.quiet * day
    const [settings, counts, exits] = yield* Fx.query(() =>
      env.DB.batch<Record<string, unknown>>([
        env.DB.prepare('SELECT started_at FROM crm_timing_settings WHERE id=1'),
        env.DB.prepare(
          'SELECT d.stage_id AS stageId,count(*) AS total,count(v.entered_at) AS tracked,' +
            'sum(CASE WHEN ' +
            measured +
            ' THEN 1 ELSE 0 END) AS aged,' +
            'sum(CASE WHEN ' +
            estimate +
            ' THEN 1 ELSE 0 END) AS quiet,' +
            'sum(CASE WHEN ' +
            measured +
            ' THEN d.amount ELSE 0 END) AS agedValue,' +
            'sum(CASE WHEN ' +
            estimate +
            ' THEN d.amount ELSE 0 END) AS quietValue' +
            joined +
            'WHERE d.stage_id IN (SELECT value FROM json_each(?)) GROUP BY d.stage_id',
        ).bind(cutoff, cutoff, cutoff, cutoff, JSON.stringify(open)),
        env.DB.prepare(
          'SELECT stage_id,count(*) AS exits,avg(exited_at-entered_at) AS elapsed FROM crm_stage_visits WHERE exited_at>? GROUP BY stage_id',
        ).bind(now - q.days * day),
      ]),
    )
    const history = new Map(exits.results.map((r) => [r.stage_id, r]))
    const stages = (counts.results as unknown as StageStats[]).map((s) => {
      const h = history.get(s.stageId)
      return { ...s, exits: Number(h?.exits ?? 0), meanDays: h ? Number(h.elapsed) / day : null }
    })
    const active = new Set(stages.map((s) => s.stageId))
    for (const id of open) {
      const h = history.get(id)
      if (h && !active.has(id))
        stages.push({ ...emptyStage(id), exits: Number(h.exits), meanDays: Number(h.elapsed) / day })
    }
    return {
      now,
      started: settings.results.length ? Number(settings.results[0].started_at) : null,
      stages,
      payments: comparePayments(w, q.days, now),
    }
  })
}

export function operationQuestion(args: unknown) {
  try {
    return parseQuery(JSON.stringify(args))
  } catch {
    throw new HttpError(400, 'Check the operations query.')
  }
}
export function operationsRoute(request: Request, env: Env, auth: AuthContext) {
  return Effect.gen(function* () {
    if (auth.member.role !== 'admin') return yield* new HttpError(403, 'Administrator access required.')
    if (request.method !== 'POST') return yield* new HttpError(405, 'Use POST.')
    const input = yield* Fx.wait(readJsonObject(request, 24576))
    if (input.action === 'start') {
      yield* Fx.query(() =>
        env.DB.prepare('INSERT OR IGNORE INTO crm_timing_settings(id,started_at) VALUES(1,?)')
          .bind(Date.now())
          .run(),
      )
      return yield* reply(Contracts.Ok, { ok: true })
    }
    if (input.action === 'erase' && input.confirm === true) {
      yield* Fx.query(() =>
        env.DB.batch([
          env.DB.prepare('DELETE FROM crm_timing_settings'),
          env.DB.prepare('DELETE FROM crm_stage_visits'),
        ]),
      )
      return yield* reply(Contracts.Ok, { ok: true })
    }
    if (input.action === 'history') {
      if (typeof input.dealId !== 'string' || !/^[\w.-]{1,100}$/.test(input.dealId))
        return yield* new HttpError(400, 'Choose a deal.')
      const visits = yield* Fx.query(() =>
        env.DB.prepare(
          'SELECT stage_id AS stageId,entered_at AS entered,exited_at AS exited FROM crm_stage_visits WHERE deal_id=? ORDER BY id DESC LIMIT 25',
        )
          .bind(input.dealId)
          .all<Contracts.StageVisit>(),
      )
      return yield* reply(Contracts.StageVisits, visits.results)
    }
    const q = yield* Fx.validate(operationQuestion, input.query)
    if (input.action === 'analyze')
      return yield* reply(Contracts.OperationsAnalysis, yield* operationsData(env, auth.state, q))
    if (
      (input.action !== 'sample' && input.action !== 'review') ||
      typeof input.stageId !== 'string' ||
      !auth.state.workspace.stages.some((s) => s.id === input.stageId && s.outcome === 'open')
    )
      return yield* new HttpError(400, 'Choose a current open stage.')
    const sample = yield* stageSample(env, auth.state, input.stageId, Date.now() - q.quiet * day)
    if (input.action === 'sample') return yield* reply(Contracts.StageSamples, sample)
    return yield* queueReviews(env, auth, input, sample)
  })
}
function stageSample(
  env: Env,
  state: WorkspaceState,
  stageId: string,
  cutoff: number,
): Effect.Effect<StageSample[], Fx.RequestError> {
  return Effect.gen(function* () {
    if (state.embedded)
      return state.workspace.deals
        .filter((d) => d.stageId === stageId && Date.parse(d.updatedAt) <= cutoff)
        .sort((a, b) => b.value - a.value)
        .slice(0, 20)
        .map((d) => ({
          id: d.id,
          title: d.title,
          value: d.value,
          since: Date.parse(d.updatedAt),
          measured: 0,
        }))
    const rows = yield* Fx.query(() =>
      env.DB.prepare(
        "SELECT d.id,substr(json_extract(d.data,'$.title'),1,160) AS title,d.amount AS value,v.entered_at IS NOT NULL AS measured,coalesce(v.entered_at," +
          lastChange +
          ') AS since' +
          joined +
          ' WHERE d.stage_id=? AND coalesce(v.entered_at,' +
          lastChange +
          ')<=? ORDER BY d.amount DESC,d.id LIMIT 20',
      )
        .bind(stageId, cutoff)
        .all<StageSample>(),
    )
    return rows.results
  })
}
function queueReviews(env: Env, auth: AuthContext, input: Record<string, unknown>, sample: StageSample[]) {
  return Effect.gen(function* () {
    const { due, selected } = input
    if (
      typeof due !== 'string' ||
      !/^\d{4}-\d\d-\d\d$/.test(due) ||
      !Number.isFinite(Date.parse(due)) ||
      new Date(due).toISOString().slice(0, 10) !== due
    )
      return yield* new HttpError(400, 'Choose a valid due date.')
    if (input.confirm !== true || !Array.isArray(selected) || !selected.length || selected.length > 20)
      return yield* new HttpError(400, 'Confirm up to 20 deal reviews.')
    const workspace = auth.state.workspace
    const projects = [...workspace.projects],
      tasks = [...workspace.tasks]
    const ownerId = auth.member.id
    let created = 0,
      firstProject = ''
    const seen = new Set<string>()
    for (const entry of selected) {
      const deal = sample.find(
        (row) =>
          row.id === entry?.id &&
          row.since === entry.since &&
          row.value === entry.value &&
          row.measured === entry.measured &&
          row.title === entry.title,
      )
      if (!deal || seen.has(deal.id))
        return yield* new HttpError(409, 'This selection changed. Recheck the stage before creating tasks.')
      seen.add(deal.id)
      let project = projects.find(
        (p) => p.id.startsWith('ops-review-') && p.dealId === deal.id && p.ownerId === ownerId,
      )
      if (!project) {
        project = {
          id: 'ops-review-' + crypto.randomUUID(),
          name: 'Review · ' + deal.title.slice(0, 100),
          dealId: deal.id,
          ownerId,
          due: '',
          description:
            'Internal pipeline review. Check the current stage and contact history before deciding what to do next.',
        }
        projects.push(project)
      }
      firstProject ||= project.id
      if (tasks.some((t) => t.projectId === project.id && !t.done && t.assigneeId === ownerId)) continue
      tasks.push({
        id: crypto.randomUUID(),
        title: 'Check next steps · ' + deal.title.slice(0, 120),
        projectId: project.id,
        assigneeId: ownerId,
        due,
        done: false,
        milestone: false,
      })
      created++
    }
    if (
      created &&
      !(yield* writeWorkspaceEffect(
        auth.state,
        { ...workspace, projects, tasks },
        { sessionHash: auth.sessionHash, skipProjectTriggers: true },
      ).pipe(Effect.provideService(Fx.Bindings, env)))
    )
      return yield* new HttpError(409, 'Workspace changed. Recheck the stage and try again.')
    return yield* reply(Contracts.ReviewResult, { created, existing: selected.length - created, firstProject })
  })
}
