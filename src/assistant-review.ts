import type { Suggestion } from './assistant'
import type { Workspace } from './model'

export type AppearancePatch = NonNullable<Suggestion['appearance']>
export type AppearanceValues = Required<Omit<AppearancePatch, 'missingDetails'>> &
  Pick<AppearancePatch, 'missingDetails'>
export type WebsiteCopy = NonNullable<Suggestion['website']>
export type AddedCustomization = Partial<Pick<Workspace, 'pipelines' | 'stages' | 'rules'>>
export type CustomizationUndo = {
  memberId: string
  added: AddedCustomization
  before: AppearancePatch
  after: AppearancePatch
}

export function sameReviewValue(before: unknown, after: unknown): boolean {
  if (Object.is(before, after)) return true
  if (Array.isArray(before) || Array.isArray(after))
    return (
      Array.isArray(before) &&
      Array.isArray(after) &&
      before.length === after.length &&
      before.every((item, index) => sameReviewValue(item, after[index]))
    )
  if (!before || !after || typeof before !== 'object' || typeof after !== 'object') return false
  const left = Object.entries(before).filter(([, value]) => value !== undefined)
  const right = Object.entries(after).filter(([, value]) => value !== undefined)
  return (
    left.length === right.length &&
    left.every(
      ([key, value]) =>
        Object.hasOwn(after, key) && sameReviewValue(value, (after as Record<string, unknown>)[key]),
    )
  )
}

export function selectReviewValues<T extends object>(current: T, proposed: Partial<T>): Partial<T> {
  const selected: Partial<T> = {}
  for (const key of Object.keys(proposed) as (keyof T)[]) selected[key] = current[key]
  return selected
}

export function changesOnly<T extends object>(current: Partial<T>, proposed: Partial<T>): Partial<T> {
  const changed: Partial<T> = {}
  for (const key of Object.keys(proposed) as (keyof T)[]) {
    if (!sameReviewValue(current[key], proposed[key])) changed[key] = proposed[key]
  }
  return changed
}

export function reviewedStages(data: Workspace, rules?: Suggestion['rules']) {
  return (rules ?? []).map(({ stageId }) => data.stages.find(({ id }) => stageId === id))
}

export function undoCustomization(
  receipt: CustomizationUndo,
  memberId: string,
  data: Workspace,
  appearance: AppearanceValues,
  dealTotals?: Record<string, { count: number }>,
): Partial<Workspace> {
  if (receipt.memberId !== memberId) throw Error('Only the person who applied these changes can undo them.')
  if (!sameReviewValue(receipt.after, selectReviewValues(appearance, receipt.after)))
    throw Error('The applied appearance settings changed. Undo would overwrite your current preferences.')

  const { pipelines, stages, rules } = receipt.added
  if (
    pipelines?.some(
      (row) =>
        !sameReviewValue(
          row,
          data.pipelines.find(({ id }) => id === row.id),
        ),
    ) ||
    stages?.some(
      (row) =>
        !sameReviewValue(
          row,
          data.stages.find(({ id }) => id === row.id),
        ),
    ) ||
    rules?.some(
      (row) =>
        row.enabled ||
        !sameReviewValue(
          row,
          data.rules.find(({ id }) => id === row.id),
        ),
    )
  )
    throw Error('An applied pipeline, stage or workflow changed. Review it before editing or removing it.')

  const stageIds = new Set(stages?.map(({ id }) => id))
  const pipelineIds = new Set(pipelines?.map(({ id }) => id))
  const ruleIds = new Set(rules?.map(({ id }) => id))
  if (
    data.stages.some(({ id, pipelineId }) => pipelineIds.has(pipelineId) && !stageIds.has(id)) ||
    data.deals.some(({ stageId }) => stageIds.has(stageId)) ||
    stages?.some(({ id }) => (dealTotals?.[id]?.count ?? 0) > 0) ||
    data.rules.some(({ id, stageId }) => stageIds.has(stageId) && !ruleIds.has(id))
  )
    throw Error(
      'A stage, deal or workflow now uses the applied pipeline. Review those dependencies before removing it.',
    )

  return {
    ...(pipelines ? { pipelines: data.pipelines.filter(({ id }) => !pipelineIds.has(id)) } : {}),
    ...(stages ? { stages: data.stages.filter(({ id }) => !stageIds.has(id)) } : {}),
    ...(rules ? { rules: data.rules.filter(({ id }) => !ruleIds.has(id)) } : {}),
  }
}
