import type { CalendarEvent, Workspace, Member, Section } from './model'
import { has } from './dashboard'

export const kinds = {
  overdue: 'Overdue tasks',
  payment: 'Failed payments',
  today: 'Due today',
  deal: 'Quiet deals',
  social: 'Social issues',
}
export type Kind = keyof typeof kinds
export type Item = { kind: Kind; id: string; title: string; detail: string; section: Section }
export type QuietDeal = { id: string; title: string; value: number; updatedAt: string }
export type Policy = { order: Kind[]; minutes: number; limit: number; days: number }
export const standard: Policy = {
  order: ['overdue', 'payment', 'today', 'deal', 'social'],
  minutes: 20,
  limit: 4,
  days: 7,
}
export const policyPrompt =
  'Turn a request into one daily prioritization rule. Return ONLY JSON like ' +
  JSON.stringify(standard) +
  '. order is a unique list in priority order. Allowed categories: overdue (my overdue tasks), today (my tasks due today), payment (failed payments created within 30 days), deal (open deals without an update for days, largest first), social (failed or uncertain social posts). Omit categories if excluded. minutes per block must be 10, 15, 20, 30, 45 or 60. limit is 1 to 8 total blocks. days must be 7, 14 or 30. Do not invent fields, perform actions or claim to schedule anything. Return {} if impossible.'
export function parsePolicy(input: string): Policy {
  const p = JSON.parse(input.trim().replace(/^\x60{3}(?:json)?\s*|\x60{3}$/gi, ''))
  if (
    !p ||
    !Array.isArray(p.order) ||
    !p.order.length ||
    p.order.length > 5 ||
    p.order.some((k: unknown) => typeof k !== 'string' || !Object.hasOwn(kinds, k)) ||
    new Set(p.order).size !== p.order.length ||
    ![10, 15, 20, 30, 45, 60].includes(p.minutes) ||
    !Number.isInteger(p.limit) ||
    p.limit < 1 ||
    p.limit > 8 ||
    ![7, 14, 30].includes(p.days)
  )
    throw Error('Use a valid daily rule with 1–8 blocks.')
  return { order: p.order, minutes: p.minutes, limit: p.limit, days: p.days }
}
export function localDeals(w: Workspace, me: Member, days: number, now = Date.now()): QuietDeal[] {
  const open = new Set(w.stages.filter((s) => s.outcome === 'open').map((s) => s.id))
  if (!has(me, 'Pipeline')) return []
  return w.deals
    .filter(
      (d) =>
        open.has(d.stageId) &&
        (me.role !== 'member' || d.ownerId === me.id) &&
        Date.parse(d.updatedAt) <= now - days * 86400000,
    )
    .sort((a, b) => b.value - a.value || a.updatedAt.localeCompare(b.updatedAt))
    .slice(0, 10)
    .map(({ id, title, value, updatedAt }) => ({ id, title, value, updatedAt }))
}
export function priorities(
  w: Workspace,
  me: Member,
  today: string,
  deals: QuietDeal[],
  rule: Policy,
  now = Date.now(),
) {
  const categories: Record<Kind, Item[]> = { today: [], overdue: [], deal: [], payment: [], social: [] }
  if (has(me, 'Projects')) {
    for (const t of w.tasks
      .filter((t) => t.assigneeId === me.id && !t.done && t.due && t.due <= today)
      .sort((a, b) => a.due.localeCompare(b.due))) {
      const kind = t.due < today ? 'overdue' : 'today'
      categories[kind].push({
        kind,
        id: 'task:' + t.id,
        section: 'Projects',
        title: t.title,
        detail: 'Due ' + t.due,
      })
    }
  }
  if (has(me, 'Payments'))
    for (const p of w.payments
      .filter((p) => p.status === 'failed' && Date.parse(p.createdAt) >= now - 30 * 86400000)
      .sort((a, b) => b.amount - a.amount)) {
      categories.payment.push({
        kind: 'payment',
        id: p.id,
        section: 'Payments',
        title: 'Review $' + p.amount.toLocaleString('en-US') + ' checkout',
        detail:
          'Failed or expired · created ' +
          p.createdAt.slice(0, 10) +
          ' · check for a replacement before following up',
      })
    }
  if (has(me, 'Pipeline'))
    for (const d of deals)
      categories.deal.push({
        kind: 'deal',
        id: d.id,
        section: 'Pipeline',
        title: d.title,
        detail:
          '$' + d.value.toLocaleString('en-US') + ' open · last deal update ' + d.updatedAt.slice(0, 10),
      })
  if (has(me, 'Social'))
    for (const p of w.posts)
      if (p.status === 'review' || p.status === 'failed')
        categories.social.push({
          kind: 'social',
          id: p.id,
          section: 'Social',
          title:
            p.platform +
            ' · ' +
            (p.status === 'review' ? 'Verify publication before retrying' : 'Publishing failed'),
          detail: p.text.slice(0, 90),
        })
  return rule.order.flatMap((k) => categories[k].slice(0, 10))
}
export function localDate(d: Date) {
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('-')
}
export const marker = (item: Item) => 'Daily brief · ' + item.section + ' / ' + item.id
export function alreadyPlanned(events: CalendarEvent[], me: Member, item: Item, now = Date.now()) {
  return events.some((e) => e.memberId === me.id && e.notes === marker(item) && Date.parse(e.end) > now)
}
export function suggestStart(now = new Date()) {
  const d = new Date(now)
  d.setMinutes(Math.ceil((d.getMinutes() + 1) / 15) * 15, 0, 0)
  if (d.getHours() >= 17 || d.getDate() !== now.getDate()) {
    if (d.getDate() === now.getDate()) d.setDate(d.getDate() + 1)
    d.setHours(9, 0, 0, 0)
    while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1)
  }
  if (d.getHours() < 9) d.setHours(9, 0, 0, 0)
  return (
    localDate(d) + 'T' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
  )
}
export function calendarPlan(
  events: CalendarEvent[],
  me: Member,
  items: Item[],
  start: string,
  minutes: number,
  now = Date.now(),
) {
  const slots: Omit<CalendarEvent, 'id'>[] = []
  let cursor = new Date(start).getTime()
  if (
    !has(me, 'Calendar') ||
    !Number.isFinite(cursor) ||
    cursor < now ||
    !Number.isInteger(minutes) ||
    minutes < 10 ||
    minutes > 60
  )
    return slots
  const endOfDay = new Date(cursor)
  endOfDay.setHours(18, 0, 0, 0)
  const busy = events
    .filter((e) => e.shared || e.memberId === me.id)
    .map((e) => [Date.parse(e.start), Date.parse(e.end)])
    .sort((a, b) => a[0] - b[0])
  const length = minutes * 60000
  for (const item of items.slice(0, 8)) {
    if (alreadyPlanned(events, me, item, now)) continue
    for (const [from, to] of busy) if (from < cursor + length && to > cursor) cursor = to
    if (cursor + length > endOfDay.getTime()) break
    slots.push({
      title: 'Focus · ' + item.title.slice(0, 100),
      notes: marker(item),
      memberId: me.id,
      shared: false,
      start: new Date(cursor).toISOString(),
      end: new Date(cursor + length).toISOString(),
    })
    cursor += length
  }
  return slots
}
