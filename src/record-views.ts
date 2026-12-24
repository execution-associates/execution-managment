export type Column = { key: string; label: string; type?: string }
export type Row = { id: string; values: Record<string, string> }

export const modes = ['table', 'kanban', 'calendar'] as const
export const operators = ['contains', 'equals', 'empty', 'not empty', 'greater than', 'less than'] as const
export const tones = ['accent', 'success', 'danger', 'info'] as const
export type Condition = { key: string; operator: (typeof operators)[number]; value: string }
export type Rule = Condition & { tone: (typeof tones)[number] }
export type Layout = {
  name: string
  mode: (typeof modes)[number]
  order: string[]
  hidden: string[]
  sort: { key: string; direction: 'asc' | 'desc' } | null
  group: string | null
  date: string | null
  filters: Condition[]
  rules: Rule[]
  totals: string[]
}
export type ViewState = { active: number; views: Layout[] }

export const maxViews = 30
export const maxConditions = 20
const maxJsonLength = 500_000

export function defaultLayout(columns: Column[]): Layout {
  return {
    name: 'All records',
    mode: 'table',
    order: columns.map(({ key }) => key),
    hidden: [],
    sort: null,
    group: null,
    date: columns.find(isDateColumn)?.key ?? null,
    filters: [],
    rules: [],
    totals: [],
  }
}

export function isDateColumn(column: Column) {
  return ['date', 'datetime', 'datetime-local', 'timestamp'].includes(column.type?.toLowerCase() ?? '')
}

export function isNumericColumn(column: Column) {
  return ['number', 'integer', 'decimal', 'float', 'currency', 'money', 'percent', 'percentage'].includes(
    column.type?.toLowerCase() ?? '',
  )
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function member<T extends string>(values: readonly T[], value: unknown): value is T {
  return values.some((candidate) => candidate === value)
}

export function normalizeLayout(input: unknown, columns: Column[]): Layout {
  const raw = object(input)
  const defaults = defaultLayout(columns)
  const keys = new Set(defaults.order)
  const key = (value: unknown) => (typeof value === 'string' && keys.has(value) ? value : null)
  const keyList = (value: unknown) =>
    Array.isArray(value) ? [...new Set(value.filter((entry): entry is string => key(entry) !== null))] : []
  const order = [...new Set([...keyList(raw.order), ...defaults.order])]
  const hidden = keyList(raw.hidden)
  const sort = object(raw.sort)
  const sortKey = key(sort.key)
  const conditions = (value: unknown) =>
    Array.isArray(value)
      ? value.slice(0, maxConditions).flatMap((entry) => {
          const condition = object(entry)
          const conditionKey = key(condition.key)
          if (conditionKey === null || !member(operators, condition.operator)) return []
          return [
            {
              key: conditionKey,
              operator: condition.operator,
              value: typeof condition.value === 'string' ? condition.value.slice(0, 200) : '',
              tone: condition.tone,
            },
          ]
        })
      : []
  return {
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 60) : defaults.name,
    mode: member(modes, raw.mode) ? raw.mode : defaults.mode,
    order,
    hidden: order.every((entry) => hidden.includes(entry)) ? hidden.slice(1) : hidden,
    sort: sortKey === null ? null : { key: sortKey, direction: sort.direction === 'desc' ? 'desc' : 'asc' },
    group: key(raw.group),
    date: key(raw.date) ?? defaults.date,
    filters: conditions(raw.filters).map(({ key, operator, value }) => ({ key, operator, value })),
    rules: conditions(raw.rules).flatMap(({ key, operator, value, tone }) =>
      member(tones, tone) ? [{ key, operator, value, tone }] : [],
    ),
    totals: keyList(raw.totals).filter((entry) =>
      columns.some((column) => column.key === entry && isNumericColumn(column)),
    ),
  }
}

export function parseLayout(json: string, columns: Column[]): Layout | null {
  if (json.length > maxJsonLength) return null
  try {
    const payload = object(JSON.parse(json))
    return payload.version === 1 ? compatibleLayout(payload.layout, columns) : null
  } catch {
    return null
  }
}

export function compatibleLayout(input: unknown, columns: Column[]): Layout | null {
  const layout = object(input)
  const order = layout.order
  if (
    typeof layout.name !== 'string' ||
    !layout.name.trim() ||
    !member(modes, layout.mode) ||
    !Array.isArray(order) ||
    (order.length > 0 && !columns.some(({ key }) => order.includes(key)))
  )
    return null
  return normalizeLayout(layout, columns)
}

export function serializeLayout(layout: Layout, columns: Column[]) {
  return JSON.stringify({ version: 1, layout: normalizeLayout(layout, columns) }, null, 2)
}

export function readViews(json: string | null, columns: Column[]): ViewState {
  if (json && json.length <= maxJsonLength) {
    try {
      const payload = object(JSON.parse(json))
      if (payload.version === 1 && Array.isArray(payload.views) && payload.views.length) {
        const views = payload.views.slice(0, maxViews).map((layout) => normalizeLayout(layout, columns))
        const active =
          typeof payload.active === 'number' &&
          Number.isInteger(payload.active) &&
          payload.active >= 0 &&
          payload.active < views.length
            ? payload.active
            : 0
        return { active, views }
      }
    } catch {
      // Malformed or outdated preferences can fall back to a fresh layout.
    }
  }
  return { active: 0, views: [defaultLayout(columns)] }
}

export function cell(row: Row, key: string) {
  return Object.hasOwn(row.values, key) ? row.values[key] : ''
}

function numberValue(value: string): number | null {
  const cleaned = value
    .trim()
    .replace(/^(-?)[$€£]/, '$1')
    .replace(/%$/, '')
  if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(cleaned)) return null
  const numeric = Number(cleaned.replaceAll(',', ''))
  return Number.isFinite(numeric) ? numeric : null
}

export function dateKey(value: string) {
  const match = /^(\d{4}-\d{2}-\d{2})(?:[T ].*)?$/.exec(value.trim())
  if (!match) return null
  const date = new Date(match[1] + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === match[1] ? match[1] : null
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

export function matches(row: Row, condition: Condition, column?: Column) {
  const text = cell(row, condition.key).trim()
  const operand = condition.value.trim()
  switch (condition.operator) {
    case 'empty':
      return !text
    case 'not empty':
      return !!text
    case 'contains':
      return !operand || text.toLocaleLowerCase().includes(operand.toLocaleLowerCase())
    case 'equals':
      return !operand || text.toLocaleLowerCase() === operand.toLocaleLowerCase()
    default: {
      if (!operand) return true
      const parse = column && isDateColumn(column) ? dateKey : numberValue
      const left = parse(text)
      const right = parse(operand)
      return (
        left !== null &&
        right !== null &&
        (condition.operator === 'greater than' ? left > right : left < right)
      )
    }
  }
}

export function visibleRows(rows: Row[], columns: Column[], layout: Layout) {
  const byKey = new Map(columns.map((column) => [column.key, column]))
  const filtered = rows.filter((row) =>
    layout.filters.every((filter) => matches(row, filter, byKey.get(filter.key))),
  )
  const sort = layout.sort
  const column = sort && byKey.get(sort.key)
  if (!sort || !column) return filtered
  const parse = isNumericColumn(column)
    ? numberValue
    : isDateColumn(column)
      ? dateKey
      : (value: string) => value || null
  return filtered.sort((a, b) => {
    const left = parse(cell(a, sort.key).trim())
    const right = parse(cell(b, sort.key).trim())
    if (left === null || right === null) return Number(left === null) - Number(right === null)
    const comparison =
      typeof left === 'number' && typeof right === 'number'
        ? left - right
        : collator.compare(String(left), String(right))
    return sort.direction === 'asc' ? comparison : -comparison
  })
}

export function groupRows(rows: Row[], key: string | null) {
  const groups = new Map<string, Row[]>()
  if (key === null) return groups.set('', rows)
  for (const row of rows) {
    const value = cell(row, key).trim()
    const group = groups.get(value)
    if (group) group.push(row)
    else groups.set(value, [row])
  }
  return groups
}

export function sumColumn(rows: Row[], key: string) {
  let total = 0
  let count = 0
  for (const row of rows) {
    const value = numberValue(cell(row, key))
    if (value === null) continue
    total += value
    count++
  }
  return count && Number.isFinite(total) ? total : null
}

export function calendarWeeks(month: string) {
  const first = new Date(month + '-01T00:00:00Z')
  const day = new Date(first)
  day.setUTCDate(1 - first.getUTCDay())
  const weeks: string[][] = []
  do {
    weeks.push(
      Array.from({ length: 7 }, () => {
        const key = day.toISOString().slice(0, 10)
        day.setUTCDate(day.getUTCDate() + 1)
        return key
      }),
    )
  } while (day.toISOString().startsWith(month + '-'))
  return weeks
}
