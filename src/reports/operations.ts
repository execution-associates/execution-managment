import type { Workspace, Rule } from '../model'
import { validateWorkflowDraft } from '../workflow-template'
export const day = 86400000
export const windows = [7, 14, 30, 60, 90]
export type Question = {
  topic: 'payments' | 'pipeline' | 'both'
  days: number
  quiet: number
  rank: 'value' | 'count'
}
export const defaults: Question = { topic: 'both', days: 30, quiet: 14, rank: 'value' }
export const operationsPrompt =
  'Convert the request to exactly one JSON query like ' +
  JSON.stringify(defaults) +
  '. topic payments compares currently paid checkouts by creation date over two consecutive windows. pipeline ranks open stages by aged deals. both combines them. days (comparison window) and quiet (days in stage or without update) must be 7,14,30,60,90. rank is value or count. Use defaults for missing fields. Return {} for unsupported requests. No advice, claims, records or commands.'
export function parseQuery(input: string): Question {
  const p = JSON.parse(input.trim().replace(/^\x60{3}(?:json)?\s*|\x60{3}$/gi, ''))
  if (
    !p ||
    !['pipeline', 'payments', 'both'].includes(p.topic) ||
    !windows.includes(p.days) ||
    !windows.includes(p.quiet) ||
    !['value', 'count'].includes(p.rank)
  )
    throw Error('Try a pipeline or payments question with a supported period.')
  return { topic: p.topic, days: p.days, quiet: p.quiet, rank: p.rank }
}
export function localQuestion(text: string): Question {
  const input = text.replace(/\b(one|two|1|2)[ -]+weeks?\b/gi, (_, n: string) =>
    /^(one|1)$/i.test(n) ? '7 days' : '14 days',
  )
  const payments = /revenue|payment|paid|sales(?! pipeline)|checkout|income|cash/i.test(input)
  const pipeline = /pipeline|stale|deal|stuck|stage|bottleneck|quiet|slow|opportunit/i.test(input)
  if (
    (!pipeline && !payments) ||
    /month|year|quarter|yesterday|today|week|hour|since|less than|under \d|\b(19|20)\d{2}\b|\d\.\d+ ?days?/i.test(
      input,
    )
  )
    throw Error('Try “Compare paid checkouts over 30 days” or “Where are deals stuck for 14 days?”')
  const periods = [...input.matchAll(/(\d+)[ -]*days?/gi)]
  if (periods.length > 1) throw Error('Choose separate thresholds below.')
  const n = periods.length ? Number(periods[0][1]) : 0
  if (periods.length && !windows.includes(n)) throw Error('Choose 7, 14, 30, 60 or 90 days.')
  return {
    topic: payments ? (pipeline ? 'both' : 'payments') : 'pipeline',
    days: (payments && n) || defaults.days,
    quiet: (pipeline && n) || defaults.quiet,
    rank: /count|number|how many|most (?:open |stuck |quiet |stale )?deals/i.test(input) ? 'count' : 'value',
  }
}
export type StageStats = {
  stageId: string
  total: number
  tracked: number
  aged: number
  quiet: number
  agedValue: number
  quietValue: number
  exits: number
  meanDays: number | null
}
export type StageSample = { id: string; title: string; value: number; since: number; measured: number }
export function comparePayments(w: Workspace, days: number, now: number) {
  const empty = () => ({ paid: 0, count: 0, pending: 0, failed: 0 })
  const current = empty(),
    previous = empty()
  const cut = now - days * day
  for (const payment of w.payments) {
    const t = Date.parse(payment.createdAt)
    if (!Number.isFinite(t) || t > now || t <= cut - days * day) continue
    const period = t > cut ? current : previous
    if (payment.status === 'paid') {
      period.paid += Math.round(payment.amount * 100)
      period.count++
    } else period[payment.status]++
  }
  current.paid /= 100
  previous.paid /= 100
  const difference = current.paid - previous.paid
  // Hold the old average constant to measure volume. The remainder is the ticket-size effect.
  const volume =
    previous.count && current.count
      ? ((current.count - previous.count) * previous.paid) / previous.count
      : difference
  return { current, previous, difference, volume, size: difference - volume }
}
export function ranked(stages: StageStats[], rank: Question['rank']) {
  const score = (s: StageStats) => (rank === 'count' ? s.aged + s.quiet : s.agedValue + s.quietValue)
  return stages
    .filter((s) => s.total)
    .sort((a, b) => score(b) - score(a) || b.aged + b.quiet - a.aged - a.quiet || b.total - a.total)
}
export function emptyStage(stageId: string): StageStats {
  return {
    stageId,
    total: 0,
    tracked: 0,
    aged: 0,
    quiet: 0,
    agedValue: 0,
    quietValue: 0,
    exits: 0,
    meanDays: null,
  }
}
export function localOperations(w: Workspace, q: Question, now: number) {
  const groups = new Map(w.stages.filter((s) => s.outcome === 'open').map((s) => [s.id, emptyStage(s.id)]))
  for (const d of w.deals) {
    const row = groups.get(d.stageId)
    if (row) {
      row.total++
      if (Date.parse(d.updatedAt) <= now - q.quiet * day) {
        row.quiet++
        row.quietValue += d.value
      }
    }
  }
  return {
    now,
    started: null as number | null,
    stages: [...groups.values()],
    payments: comparePayments(w, q.days, now),
  }
}
export type Analysis = ReturnType<typeof localOperations>
export const reminderText =
  'Check next steps for deal {{deal.id}} in {{deal.stage}}. Review contact history before reaching out.'
export function reminder(
  stageId: string,
  stage: string,
  days: number,
  provider: 'slack' | 'mattermost',
  body: string,
): Rule {
  if (!stageId || !windows.includes(days) || !['slack', 'mattermost'].includes(provider))
    throw Error('Select an open stage, a delay and a team destination.')
  const rule: Rule = {
    id: crypto.randomUUID(),
    name: ('Check deals in ' + stage + ' after ' + days + ' days').slice(0, 120),
    trigger: 'deal.stage_changed',
    stageId,
    delayMinutes: days * 1440,
    channel: 'chat',
    provider,
    body: body.trim(),
    subject: '',
    enabled: false,
  }
  const problem = validateWorkflowDraft(rule)
  if (problem) throw Error(problem)
  return rule
}
