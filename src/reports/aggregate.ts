import { day, defaults, localOperations, type StageStats } from './operations'
import type { Workspace } from '../model'
import type { Numbers, Row, Source } from './spec'
export type Rollup = { stage: string; label: string; n: number; amount: number }
export function aggregate(
  w: Workspace,
  source: Source,
  group: string,
  rows?: Rollup[],
  range?: [number, number],
  measured?: StageStats[],
): Row[] {
  const within = (s: string) => !range || (Date.parse(s) >= range[0] && Date.parse(s) < range[1])
  const totals = new Map<string, Numbers>()
  function add(key: string, values: Numbers) {
    const label = group === 'total' ? 'Total' : key || 'Unassigned'
    const bucket = totals.get(label) ?? {}
    for (const [k, v] of Object.entries(values)) bucket[k] = (bucket[k] ?? 0) + v
    totals.set(label, bucket)
  }
  if (group === 'total') add('', {})
  if (source === 'aging') {
    if (!range) throw Error('Choose a rolling threshold for stage aging.')
    const quiet = (range[1] - range[0]) / day
    const stats = measured ?? localOperations(w, { ...defaults, quiet }, range[1] - 1).stages
    const pipelines = new Map(w.pipelines.map((p) => [p.id, p.name]))
    const stages = new Map(w.stages.map((s) => [s.id, s]))
    for (const s of stats) {
      const stage = stages.get(s.stageId)
      if (!stage || stage.outcome !== 'open') continue
      const pipeline = pipelines.get(stage.pipelineId) || ''
      add(group === 'stage' ? [pipeline, stage.name].filter(Boolean).join(' / ') : pipeline, {
        open: s.total,
        tracked: s.tracked,
        aged: s.aged,
        quiet: s.quiet,
        agedValue: s.agedValue,
        quietValue: s.quietValue,
        exits: s.exits,
        elapsedDays: (s.meanDays ?? 0) * s.exits,
      })
    }
  } else if (source === 'contacts') {
    if (rows) for (const row of rows) add(row.label, { contacts: row.n })
    else for (const c of w.contacts) add(c.company, { contacts: 1 })
  } else if (source === 'payments') {
    for (const p of w.payments.filter((p) => within(p.createdAt)))
      add(group === 'month' ? p.createdAt.slice(0, 7) : p.status, {
        payments: 1,
        amount: p.amount,
        [p.status]: p.amount,
        [p.status + 'Count']: 1,
      })
  } else {
    const stages = new Map(w.stages.map((s) => [s.id, s]))
    const owners = new Map(
      w.members.map((m, i) => [
        m.id,
        w.members.some((o) => o.id !== m.id && o.name === m.name) ? m.name + ' (' + (i + 1) + ')' : m.name,
      ]),
    )
    const pipelines = new Map(w.pipelines.map((p) => [p.id, p.name]))
    const input =
      rows ??
      w.deals
        .filter((d) => within(d.updatedAt))
        .map((d) => ({
          stage: d.stageId,
          label: group === 'owner' ? d.ownerId : d.updatedAt.slice(0, 7),
          n: 1,
          amount: d.value,
        }))
    for (const row of input) {
      const stage = stages.get(row.stage)
      const pipeline = pipelines.get(stage?.pipelineId ?? '') || ''
      const label =
        group === 'owner'
          ? owners.get(row.label)
          : group === 'stage'
            ? stage && [pipeline, stage.name].filter(Boolean).join(' / ')
            : group === 'pipeline'
              ? pipeline
              : group === 'outcome'
                ? stage?.outcome
                : row.label
      const status = stage?.outcome
      add(label || '', {
        deals: row.n,
        value: row.amount,
        won: status === 'won' ? row.n : 0,
        lost: status === 'lost' ? row.n : 0,
        open: status === 'open' ? row.n : 0,
        lostValue: status === 'lost' ? row.amount : 0,
        wonValue: status === 'won' ? row.amount : 0,
        openValue: status === 'open' ? row.amount : 0,
      })
    }
  }
  return Array.from(totals, ([label, values]) => ({ label, values })).sort((a, b) =>
    a.label.localeCompare(b.label),
  )
}
