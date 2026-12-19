export const sources = {
  deals: {
    groups: ['total', 'stage', 'pipeline', 'owner', 'outcome', 'month'],
    fields: ['deals', 'value', 'won', 'lost', 'open', 'wonValue', 'lostValue', 'openValue'],
  },
  aging: {
    groups: ['total', 'stage', 'pipeline'],
    fields: ['open', 'tracked', 'aged', 'quiet', 'agedValue', 'quietValue', 'exits', 'elapsedDays'],
  },
  contacts: { groups: ['total', 'company'], fields: ['contacts'] },
  payments: {
    groups: ['total', 'month', 'status'],
    fields: ['payments', 'amount', 'paid', 'pending', 'failed', 'paidCount', 'pendingCount', 'failedCount'],
  },
} as const
export type Source = keyof typeof sources
export const kinds = ['bars', 'table', 'line'] as const
export const formats = ['number', 'currency', 'percent'] as const
export const periods = {
  all: 'All time',
  thisMonth: 'This month',
  lastMonth: 'Last month',
  thisYear: 'This year',
  lastYear: 'Last year',
  last7: 'Last 7 days',
  last14: 'Last 14 days',
  last30: 'Last 30 days',
  last60: 'Last 60 days',
  last90: 'Last 90 days',
}
export type Period = keyof typeof periods
export function validPeriod(source: Source, period: unknown): period is Period {
  return (
    typeof period === 'string' &&
    Object.hasOwn(periods, period) &&
    (source !== 'aging' || /^last\d+$/.test(period)) &&
    (source !== 'contacts' || period === 'all')
  )
}
export function interval(period: Period, now = new Date()): [number, number] | undefined {
  if (period === 'all') return
  const year = now.getUTCFullYear(),
    month = now.getUTCMonth()
  const start = Date.UTC(year, month, 1)
  if (period === 'lastMonth') return [Date.UTC(year, month - 1, 1), start]
  if (period === 'lastYear') return [Date.UTC(year - 1, 0, 1), Date.UTC(year, 0, 1)]
  const end = now.getTime() + 1
  return [
    period === 'thisMonth'
      ? start
      : period === 'thisYear'
        ? Date.UTC(year, 0, 1)
        : end - Number(period.slice(4)) * 86400000,
    end,
  ]
}
export type Card = {
  period?: Period
  title: string
  source: Source
  group: string
  formula: string
  kind: (typeof kinds)[number]
  format: (typeof formats)[number]
}
export type Numbers = Record<string, number>
export type Row = { label: string; values: Numbers }
export const presets: Card[] = [
  {
    title: 'Pipeline value by stage',
    source: 'deals',
    group: 'stage',
    formula: 'value',
    format: 'currency',
    kind: 'bars',
  },
  {
    title: 'Win rate by owner',
    source: 'deals',
    group: 'owner',
    formula: '100 * won / (won + lost)',
    format: 'percent',
    kind: 'table',
  },
  {
    title: 'Contacts',
    source: 'contacts',
    group: 'total',
    formula: 'contacts',
    format: 'number',
    kind: 'bars',
  },
  {
    title: 'Paid by creation month',
    source: 'payments',
    group: 'month',
    formula: 'paid',
    format: 'currency',
    kind: 'line',
  },
]
export function validGroup(source: unknown, group: unknown): source is Source {
  return (
    typeof source === 'string' &&
    Object.hasOwn(sources, source) &&
    typeof group === 'string' &&
    (sources[source as Source].groups as readonly string[]).includes(group)
  )
}
export function calculation(text: string, fields: readonly string[]) {
  if (!text.trim() || text.length > 180) throw Error('Use a calculation of 1–180 characters.')
  const tokens = text.match(/\d+(?:\.\d+)?|[A-Za-z_]\w*|[^\s]/g) ?? []
  let i = 0
  type Fn = (v: Numbers) => number
  function atom(): Fn {
    const token = tokens[i++]
    if (token === '(') {
      const inner = expression()
      if (tokens[i++] !== ')') throw Error('Missing closing parenthesis.')
      return inner
    }
    if (token === '-') {
      const a = atom()
      return (v) => -a(v)
    }
    if (token && /^\d/.test(token)) return () => Number(token)
    if (!fields.includes(token)) throw Error('Choose a field or number near ' + (token || 'the end') + '.')
    return (v) => v[token] ?? 0
  }
  function expression(min = 1): Fn {
    let left = atom()
    while (true) {
      const op = tokens[i]
      const priority = op === '+' || op === '-' ? 1 : op === '*' || op === '/' ? 2 : 0
      if (priority < min) return left
      i++
      const a = left,
        b = expression(priority + 1)
      left = (v) => {
        const x = a(v),
          y = b(v)
        return op === '+' ? x + y : op === '-' ? x - y : op === '*' ? x * y : y === 0 ? NaN : x / y
      }
    }
  }
  const run = expression()
  if (i !== tokens.length) throw Error('Unexpected symbol ' + tokens[i] + '. Use + − * / and parentheses.')
  return (v: Numbers) => {
    const n = run(v)
    return Number.isFinite(n) ? n : null
  }
}
export function validateCard(input: unknown): Card {
  const c = input as Card
  if (
    !c ||
    !validGroup(c.source, c.group) ||
    !validPeriod(c.source, c.period === undefined ? 'all' : c.period) ||
    !kinds.includes(c.kind) ||
    !formats.includes(c.format) ||
    typeof c.title !== 'string' ||
    !c.title.trim() ||
    c.title.length > 100 ||
    typeof c.formula !== 'string'
  )
    throw Error('Check the title, source, grouping and chart settings.')
  calculation(c.formula, sources[c.source].fields)
  return {
    ...(c.period && c.period !== 'all' ? { period: c.period } : {}),
    title: c.title.trim(),
    source: c.source,
    group: c.group,
    kind: c.kind,
    format: c.format,
    formula: c.formula,
  }
}
export function readCards(input: unknown) {
  if (!Array.isArray(input) || !input.length || input.length > 24)
    throw Error('Choose between 1 and 24 charts.')
  return input.map(validateCard)
}
export const reportPrompt =
  'Return one bare JSON chart object, matching ' +
  JSON.stringify(presets[1]) +
  '. Available sources and their exact groups and fields are ' +
  JSON.stringify(sources) +
  '. kind bars/table/line. format currency/number/percent. Formula uses field totals, decimal constants, parentheses and + - * / only. Percent needs multiplication by 100. won/lost/open are counts. paid/pending/failed are amounts. Month means deal last update or payment creation. For aging, period is required and must be last7, last14, last30, last60 or last90. It sets the threshold for open deals measured in stage (aged) or without a known entry and no recent deal update (quiet). Sum aged + quiet for flagged deals or agedValue + quietValue for their value. Use elapsedDays / exits for mean completed duration over this same window. Optional period all, last7, last14, last30, last60, last90, thisMonth, lastMonth, thisYear or lastYear (UTC). Contacts only support all. No other filters or arbitrary dates. Return {} for unsupported requests. Never include SQL, record data or other properties.'
export function describe(text: string): Card {
  let q = text
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_.-]/g, ' ')
    .toLowerCase()
  let period: Period = 'all'
  for (const [key, label] of Object.entries(periods)) {
    if (q.includes(label.toLowerCase())) {
      period = key as Period
      q = q.replace(label.toLowerCase(), '')
      break
    }
  }
  if (
    /\b(aging|ageing|stale|stuck|quiet|bottlenecks?|flagged|measured|stage duration|time in stage|tracking coverage)\b/.test(
      q,
    )
  )
    return agingSuggestion(text, q, period)
  if (
    !/deal|opportunit|sales|revenue|won|lost|win rate|conversion|amount|value|contact|lead|customer|payment|paid|invoice|pipeline/.test(
      q,
    )
  )
    throw Error('Try “Win rate by owner” or “Total contacts by company”.')
  if (
    /\b(last|this|today|yesterday|week|quarter|year|excluding|where|since|between|median|forecast)\b/.test(q)
  )
    throw Error('Date filters and advanced functions need manual review. Start with a metric and grouping.')
  const source: Source = /payment|paid|invoice/.test(q)
    ? 'payments'
    : /contact|customer|lead/.test(q)
      ? 'contacts'
      : 'deals'
  const group = /month|trend/.test(q)
    ? 'month'
    : /stage/.test(q)
      ? 'stage'
      : /owner|rep\b|seller/.test(q)
        ? 'owner'
        : /company|companies/.test(q)
          ? 'company'
          : /by pipeline/.test(q)
            ? 'pipeline'
            : /status|outcome/.test(q)
              ? source === 'payments'
                ? 'status'
                : 'outcome'
              : 'total'
  if (!validGroup(source, group) || (group === 'total' && /\bby\b/.test(q)))
    throw Error('This grouping is unavailable. Choose a different source or grouping.')
  const count = /count|number of|how many/.test(q)
  let formula: string = source,
    format: Card['format'] = 'number'
  if (source === 'deals' && /win rate|conversion/.test(q)) {
    formula = presets[1].formula
    format = 'percent'
  } else if (source !== 'contacts') {
    const amount =
      !count && /value|amount|revenue|sales|pipeline value|size|average|avg|paid|pending|failed/.test(q)
    const status = /won/.test(q) ? 'won' : /open/.test(q) ? 'open' : /lost/.test(q) ? 'lost' : ''
    const filter = source === 'payments' ? q.match(/paid|pending|failed/)?.[0] || '' : status
    const denominator = filter ? (source === 'payments' ? filter + 'Count' : filter) : source
    if (source === 'payments') formula = amount ? filter || 'amount' : denominator
    else formula = amount ? (status ? status + 'Value' : 'value') : denominator
    if (amount) format = 'currency'
    if (/average|avg/.test(q) && amount) formula += ' / ' + denominator
  }
  return validateCard({
    period,
    title: text.trim().slice(0, 100),
    source,
    group,
    formula,
    format,
    kind: /table/.test(q) ? 'table' : /line chart|trend/.test(q) || group === 'month' ? 'line' : 'bars',
  })
}

export function agingCard(days: number, byCount: boolean): Card {
  return validateCard({
    source: 'aging',
    period: 'last' + days,
    group: 'stage',
    title: byCount ? 'Flagged deals by stage' : 'Flagged value by stage',
    formula: byCount ? 'aged + quiet' : 'agedValue + quietValue',
    format: byCount ? 'number' : 'currency',
    kind: 'bars',
  })
}
function agingSuggestion(text: string, q: string, period: Period) {
  q = q.replace(/\b(one|two|1|2) +weeks?\b/gi, (_, n: string) => (/^(one|1)$/.test(n) ? '7 days' : '14 days'))
  const matches = [...q.matchAll(/(\d+) *days?\b/g)]
  if (
    /\d\.\d+ *days?/i.test(text) ||
    matches.length > 1 ||
    (period !== 'all' && (matches.length || !validPeriod('aging', period))) ||
    /\b(today|yesterday|weeks?|months?|years?|quarter|median|forecast|owners?|company|payments?|won|lost|closed|contacts?|since|excluding|where|between|under|less than|within|hours?)\b/i.test(
      q,
    )
  )
    throw Error('Use a single rolling stage threshold and group by pipeline or stage.')
  const days = matches.length ? Number(matches[0][1]) : period === 'all' ? 14 : Number(period.slice(4))
  const money = /value|amount/.test(q)
  const c = agingCard(days, !money)
  c.title = text.trim().slice(0, 100)
  c.group = /by (?:open )?stages?\b/.test(q) ? 'stage' : /by pipelines?\b/.test(q) ? 'pipeline' : 'total'
  if (c.group === 'total' && /\bby\b/.test(q)) throw Error('Choose a supported grouping.')
  if (/duration|time in stage/.test(q)) {
    c.formula = 'elapsedDays / exits'
    c.format = 'number'
  } else if (/tracking coverage|measured coverage/.test(q)) {
    c.formula = '100 * tracked / open'
    c.format = 'percent'
  } else if (/\bquiet\b/.test(q) && !/\bmeasured\b/.test(q)) c.formula = money ? 'quietValue' : 'quiet'
  else if (/\bmeasured\b/.test(q) && !/\bquiet\b/.test(q)) c.formula = money ? 'agedValue' : 'aged'
  if (/percent|share|%/.test(q)) {
    if (!['quiet', 'aged', 'aged + quiet'].includes(c.formula))
      throw Error('Choose a count to express as a share of open deals.')
    c.formula = '100 * (' + c.formula + ') / open'
    c.format = 'percent'
  }
  if (/table/.test(q)) c.kind = 'table'
  return validateCard(c)
}
