import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import * as Contracts from '../src/contracts'
import { Bindings, attempt, query, guard, run, type RequestError } from './effects'
import { HttpError, isObject, json, readJsonObject, requiredText, requireSameOrigin } from './http'
import type { AuthContext, Env } from './platform'

const types = ['asset', 'liability', 'equity', 'income', 'expense'] as const
export type AccountType = (typeof types)[number]
export type Account = { code: string; name: string; type: AccountType }
export type Line = { account: string; cents: number }
export type Entry = { id: string; date: string; memo: string; actor: string; source: string; lines: Line[] }
export type JournalEntry = Entry & {
  created_at: string
  reversal_of: string | null
  reversed_by: string | null
}
export type AccountBalance = Account & {
  balance: number
  debit: number
  credit: number
  movement: number
}
export type LedgerSummary = {
  from: string
  to: string
  income: number
  expenses: number
  profit: number
  assets: number
  liabilities: number
  equity: number
  earnings: number
  cash: number
  openingCash: number
  cashIn: number
  cashOut: number
  receivables: number
  accounts: AccountBalance[]
}
export type JournalPage = { through: number; entries: JournalEntry[]; more: boolean }

const invalid = (message: string) => new HttpError(400, message)
const amountLimit = 99_999_999_999_999

export const CalendarDateSchema = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^[1-9]\d{3}-\d\d-\d\d$/),
    Schema.makeFilter(
      (value) => Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value,
    ),
  ),
)
export const AccountCodeSchema = Schema.String.pipe(Schema.check(Schema.isPattern(/^\d{4,8}$/)))
export const AccountTypeSchema = Schema.Literals(types)
const LineCentsSchema = Schema.Number.pipe(
  Schema.check(
    Schema.isInt(),
    Schema.makeFilter((value) => value !== 0 && Math.abs(value) <= amountLimit),
  ),
)
export const JournalLineSchema = Schema.Struct({ account: AccountCodeSchema, cents: LineCentsSchema })
export const JournalLinesSchema = Schema.Array(JournalLineSchema)
export const AccountInputSchema = Schema.Struct({
  code: AccountCodeSchema,
  name: Schema.String,
  type: AccountTypeSchema,
})

function decodeSync<T>(schema: Schema.Codec<T, unknown, never, never>, value: unknown, message: string): T {
  try {
    return Schema.decodeUnknownSync(schema)(value)
  } catch {
    throw invalid(message)
  }
}
function validDate(value: unknown) {
  return decodeSync(CalendarDateSchema, value, 'Choose a valid calendar date.')
}
function range(from?: string, to?: string) {
  const start = validDate(from ?? '1000-01-01')
  const end = validDate(to ?? new Date().toISOString().slice(0, 10))
  if (end < start) throw invalid('Choose an end date on or after the start date.')
  return [start, end] as const
}
function code(value: unknown) {
  return decodeSync(AccountCodeSchema, value, 'Use an account code with 4 to 8 digits.')
}
function parseLines(raw: unknown, opening = false): Line[] {
  const limit = opening ? 200 : 50
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > limit)
    throw invalid('Enter between 2 and ' + limit + ' journal lines.')
  let debit = 0
  let credit = 0
  const accounts = new Map<string, number>()
  const lines = raw.map((line) => {
    if (!isObject(line)) throw invalid('Check the journal lines.')
    const account = code(line.account)
    const cents = decodeSync(
      LineCentsSchema,
      line.cents,
      'Each line needs a nonzero amount in whole cents within the allowed range.',
    )
    if (cents > 0) debit = safe(debit + cents)
    else credit = safe(credit - cents)
    const sign = Math.sign(cents)
    if (opening && accounts.has(account)) throw invalid('Include each opening account once.')
    if (accounts.has(account) && accounts.get(account) !== sign)
      throw invalid('Combine debits and credits for the same account into a single amount.')
    accounts.set(account, sign)
    return { account, cents }
  })
  if (debit !== credit || accounts.size < 2)
    throw invalid('Debits and credits must balance across at least two accounts.')
  return lines
}

// Always run these statements together in one DB.batch with the originating business record.
// Debits are positive and credits negative. No floats are accepted at the journal boundary.
export function posting(env: Env, entry: Entry): D1PreparedStatement[] {
  return statements(env, entry, null)
}
const activeOpening =
  "SELECT id FROM ledger_entries e WHERE e.source='opening' AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.reversal_of=e.id)"
function statements(env: Env, entry: Entry, reversal: string | null, opening = false) {
  const id = requiredText(entry.id, 'entry identifier', 512)
  const lines = parseLines(entry.lines, opening)
  const header = env.DB.prepare(
    'INSERT INTO ledger_entries(id,date,memo,source,actor,created_at,reversal_of) VALUES(' +
      (reversal
        ? 'CASE WHEN EXISTS(SELECT 1 FROM finance_bank WHERE entry_id=?) THEN NULL ELSE ? END'
        : opening
          ? 'CASE WHEN EXISTS(' + activeOpening + ') THEN NULL ELSE ? END'
          : '?') +
      ',?,?,?,?,?,?)',
  ).bind(
    ...(reversal ? [reversal] : []),
    id,
    validDate(entry.date),
    requiredText(entry.memo, 'memo', 1000),
    requiredText(entry.source, 'source', 100),
    requiredText(entry.actor, 'actor', 512),
    new Date().toISOString(),
    reversal,
  )
  // Use a scalar lookup to fail closed on unknown accounts even if foreign keys are disabled.
  const batch = [header]
  for (let i = 0; i < lines.length; i += 50) {
    const detail = env.DB.prepare(
      "INSERT INTO ledger_lines(entry_id,position,account,cents) SELECT ?,?+j.key,(SELECT code FROM ledger_accounts WHERE code=json_extract(j.value,'$.account')),json_extract(j.value,'$.cents') FROM json_each(?) AS j",
    ).bind(id, i, JSON.stringify(lines.slice(i, i + 50)))
    batch.push(detail)
  }
  return batch
}

function safe(n: number) {
  if (!Number.isSafeInteger(n)) throw new HttpError(422, 'These totals exceed the exact reporting range.')
  return n
}

type SaveResult = { id: string; replayed?: boolean }

export class LedgerService extends Context.Service<
  LedgerService,
  {
    accounts(): Effect.Effect<Account[], RequestError>
    summary(from?: string, to?: string): Effect.Effect<LedgerSummary, RequestError>
    journal(params: URLSearchParams): Effect.Effect<JournalPage, RequestError>
    createAccount(
      input: Record<string, unknown>,
      actor: string,
    ): Effect.Effect<{ code: string }, RequestError>
    save(
      actor: string,
      input: Record<string, unknown>,
      operation: string,
    ): Effect.Effect<SaveResult, RequestError>
  }
>()('crm/Finance/Ledger') {
  static readonly layer = Layer.effect(
    LedgerService,
    Effect.gen(function* () {
      const env = yield* Bindings

      const accounts = Effect.fn('Ledger.accounts')(function* () {
        const rows = yield* query(() =>
          env.DB.prepare('SELECT code,name,type FROM ledger_accounts ORDER BY code').all<Account>(),
        )
        return rows.results
      })

      // A single read gives a consistent snapshot. Income and expenses use the selected period.
      // Assets, liabilities and equity include all earlier entries as well.
      const summary = Effect.fn('Ledger.summary')(function* (from?: string, to?: string) {
        const [start, end] = yield* guard(() => range(from, to))
        const rows = yield* query(() =>
          env.DB.prepare(
            `
    WITH totals AS (
      SELECT l.account,SUM(l.cents) AS balance,
        SUM(CASE WHEN e.date>=? AND l.cents>0 THEN l.cents ELSE 0 END) AS debit,
        SUM(CASE WHEN e.date>=? AND l.cents<0 THEN -l.cents ELSE 0 END) AS credit
      FROM ledger_lines l JOIN ledger_entries e ON e.id=l.entry_id
      WHERE e.date<=? GROUP BY l.account
    )
    SELECT a.code,a.name,a.type,coalesce(t.balance,0) AS balance,
      coalesce(t.debit,0) AS debit,coalesce(t.credit,0) AS credit
    FROM ledger_accounts a LEFT JOIN totals t ON t.account=a.code ORDER BY a.code
 `,
          )
            .bind(start, start, end)
            .all<Account & { balance: number; debit: number; credit: number }>(),
        )
        return yield* guard(() => {
          const list = rows.results.map((a) => {
            const sign = a.type === 'asset' || a.type === 'expense' ? 1 : -1
            return {
              ...a,
              debit: safe(a.debit),
              credit: safe(a.credit),
              balance: safe(a.balance * sign),
              movement: safe((a.debit - a.credit) * sign),
            }
          })
          const sum = (type: AccountType, field: 'movement' | 'balance' = 'balance') =>
            list.reduce((acc, a) => (a.type === type ? safe(acc + a[field]) : acc), 0)
          const income = sum('income', 'movement')
          const expenses = sum('expense', 'movement')
          const earnings = safe(sum('income') - sum('expense'))
          const cash = list.find((a) => a.code === '1000')!
          return {
            from: start,
            to: end,
            income,
            expenses,
            profit: safe(income - expenses),
            assets: sum('asset'),
            liabilities: sum('liability'),
            equity: safe(sum('equity') + earnings),
            earnings,
            cash: cash.balance,
            openingCash: safe(cash.balance - cash.movement),
            cashIn: cash.debit,
            cashOut: cash.credit,
            receivables: list.find((a) => a.code === '1100')!.balance,
            accounts: list,
          }
        })
      })

      const journal = Effect.fn('Ledger.journal')(function* (params: URLSearchParams) {
        const [from, to] = yield* guard(() =>
          range(params.get('from') ?? undefined, params.get('to') ?? '9999-12-31'),
        )
        const offset = Number(params.get('offset') ?? 0)
        if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000000)
          return yield* Effect.fail(invalid('Invalid page.'))
        const account = params.get('account') || ''
        if (account) yield* guard(() => code(account))
        const pageSize = params.get('export') === '1' ? 100 : 25
        const through = params.has('through')
          ? Number(params.get('through'))
          : yield* query(() =>
              env.DB.prepare('SELECT COALESCE(MAX(rowid),0) AS last FROM ledger_entries').first<number>(
                'last',
              ),
            )
        if (through === null || !Number.isSafeInteger(through) || through < 0)
          return yield* Effect.fail(invalid('Invalid journal cutoff.'))
        const rows = yield* query(() =>
          env.DB.prepare(
            `
    WITH page AS (
      SELECT id,date,memo,source,actor,created_at,reversal_of
      FROM ledger_entries e
      WHERE date BETWEEN ? AND ? AND e.rowid<=?
        AND (?='' OR EXISTS(SELECT 1 FROM ledger_lines WHERE entry_id=e.id AND account=?))
      ORDER BY date DESC,created_at DESC,id DESC LIMIT ? OFFSET ?
    )
    SELECT p.*,r.id AS reversed_by,l.account,l.cents
    FROM page p JOIN ledger_lines l ON l.entry_id=p.id
    LEFT JOIN ledger_entries r ON r.reversal_of=p.id AND r.rowid<=?
    ORDER BY p.date DESC,p.created_at DESC,p.id DESC,l.position
 `,
          )
            .bind(from, to, through, account, account, pageSize + 1, offset, through)
            .all<
              Omit<Entry, 'lines'> &
                Line & { created_at: string; reversal_of: string | null; reversed_by: string | null }
            >(),
        )
        const map = new Map<string, JournalEntry>()
        for (const { account: lineAccount, cents, ...row } of rows.results) {
          if (!map.has(row.id)) map.set(row.id, { ...row, lines: [] })
          map.get(row.id)!.lines.push({ account: lineAccount, cents })
        }
        return {
          through,
          entries: Array.from(map.values()).slice(0, pageSize),
          more: map.size > pageSize,
        }
      })

      const createAccount = Effect.fn('Ledger.createAccount')(function* (
        input: Record<string, unknown>,
        actor: string,
      ) {
        const name = yield* guard(() => requiredText(input.name, 'account name', 80))
        const account = yield* guard(() => code(input.code))
        const type = yield* guard(() => requiredText(input.type, 'account type', 10))
        if (!types.some((t) => t === type)) return yield* Effect.fail(invalid('Choose a valid account type.'))
        if (/[\x00-\x1f]/.test(name)) return yield* Effect.fail(invalid('Enter a single-line account name.'))
        const row = yield* query(() =>
          env.DB.prepare(
            'INSERT INTO ledger_accounts(code,name,type,created_by) VALUES(?,?,?,?) ON CONFLICT(code) DO NOTHING RETURNING code',
          )
            .bind(account, name, type, actor)
            .first<{ code: string }>(),
        )
        if (!row) return yield* Effect.fail(new HttpError(409, 'That account code is already in use.'))
        return row
      })

      const save = Effect.fn('Ledger.save')(function* (
        actor: string,
        input: Record<string, unknown>,
        operation: string,
      ) {
        const reversal = operation === 'reverse'
        const opening = operation === 'opening'
        if (opening && input.confirmed !== true)
          return yield* Effect.fail(invalid('Review and confirm your opening balances first.'))
        const date = yield* guard(() => validDate(input.date))
        const memo = opening ? 'Opening balances' : yield* guard(() => requiredText(input.memo, 'memo', 500))
        const ref = yield* guard(() => requiredText(input.requestId, 'request identifier', 80))
        if (!/^[a-zA-Z0-9_-]{12,80}$/.test(ref))
          return yield* Effect.fail(invalid('Invalid journal request identifier.'))
        const id = (opening ? 'opening:' : 'manual:') + ref
        let original: string | null = null
        let openingReversal = false
        let lines: Line[]
        if (reversal) {
          original = yield* guard(() => requiredText(input.id, 'journal identifier', 512))
          const row = yield* query(() =>
            env.DB.prepare('SELECT source,date FROM ledger_entries WHERE id=?')
              .bind(original)
              .first<{ source: string; date: string }>(),
          )
          if (!row || !['manual', 'opening'].includes(row.source))
            return yield* Effect.fail(
              invalid('Only manual journal entries and opening balances can be reversed here.'),
            )
          openingReversal = row.source === 'opening'
          if (date < row.date)
            return yield* Effect.fail(invalid('Choose a date on or after the original entry.'))
          lines = (yield* query(() =>
            env.DB.prepare(
              'SELECT account,-cents AS cents FROM ledger_lines WHERE entry_id=? ORDER BY position',
            )
              .bind(original)
              .all<Line>(),
          )).results
        } else lines = yield* guard(() => parseLines(input.lines, opening))
        if (opening) lines.sort((a, b) => a.account.localeCompare(b.account))
        const known = new Set((yield* accounts()).map((a) => a.code))
        if (lines.some((line) => !known.has(line.account)))
          return yield* Effect.fail(invalid('Choose an existing account for every line.'))
        const batch = yield* guard(() =>
          statements(
            env,
            { id, date, memo, actor, source: reversal ? 'reversal' : opening ? 'opening' : 'manual', lines },
            original,
            opening || openingReversal,
          ),
        )
        return yield* query(() => env.DB.batch(batch)).pipe(
          Effect.map((): SaveResult => ({ id })),
          Effect.catch((error) =>
            Effect.gen(function* () {
              if (opening) {
                const active = yield* query(() => env.DB.prepare(activeOpening).first<{ id: string }>())
                if (active) {
                  const prior = yield* query(() =>
                    env.DB.prepare(
                      'SELECT date,account,cents FROM ledger_entries e JOIN ledger_lines l ON l.entry_id=e.id WHERE e.id=? ORDER BY l.position',
                    )
                      .bind(active.id)
                      .all<Line & { date: string }>(),
                  )
                  if (
                    prior.results.length === lines.length &&
                    prior.results.every(
                      (line, i) =>
                        line.date === date &&
                        line.account === lines[i].account &&
                        line.cents === lines[i].cents,
                    )
                  )
                    return { id: active.id, replayed: true }
                  return yield* Effect.fail(
                    new HttpError(
                      409,
                      'Opening balances are already posted. Review and reverse the original entry before replacing it.',
                    ),
                  )
                }
              }
              if (
                original &&
                (yield* query(() =>
                  env.DB.prepare('SELECT id FROM finance_bank WHERE entry_id=?').bind(original).first(),
                ))
              )
                return yield* Effect.fail(
                  new HttpError(409, 'Unmatch this transaction in Banking before reversing it.'),
                )
              const conflict = yield* query(() =>
                env.DB.prepare('SELECT id FROM ledger_entries WHERE id=? OR reversal_of=?')
                  .bind(id, original)
                  .first(),
              )
              if (conflict)
                return yield* Effect.fail(
                  new HttpError(409, 'Already recorded. Refresh the journal before posting again.'),
                )
              return yield* Effect.fail(error)
            }),
          ),
        )
      })

      return LedgerService.of({ accounts, summary, journal, createAccount, save })
    }),
  )
}

// Mounted behind the workspace Finance and ledger permission checks.
export const ledgerRouteEffect = (
  request: Request,
  auth: AuthContext,
): Effect.Effect<Response, RequestError, LedgerService> =>
  Effect.gen(function* () {
    yield* guard(() => requireSameOrigin(request))
    const { pathname, searchParams } = new URL(request.url)
    const path = '/api/finance/ledger/'
    if (request.method === 'GET') {
      if (pathname === path + 'accounts') {
        const ledger = yield* LedgerService
        return json({ accounts: yield* ledger.accounts() } satisfies typeof Contracts.LedgerAccounts.Type)
      }
      if (pathname === path + 'summary') {
        const ledger = yield* LedgerService
        return json(
          (yield* ledger.summary(
            searchParams.get('from') ?? undefined,
            searchParams.get('to') ?? undefined,
          )) satisfies typeof Contracts.LedgerStatement.Type,
        )
      }
      if (pathname === path + 'journal') {
        const ledger = yield* LedgerService
        return json((yield* ledger.journal(searchParams)) satisfies typeof Contracts.LedgerJournal.Type)
      }
    } else if (request.method === 'POST') {
      const input = yield* attempt(() => readJsonObject(request))
      if (pathname === path + 'accounts') {
        const ledger = yield* LedgerService
        return json(
          (yield* ledger.createAccount(
            input,
            auth.member.id,
          )) satisfies typeof Contracts.LedgerAccountCreated.Type,
          201,
        )
      }
      if (pathname === path + 'journal' || pathname === path + 'reverse' || pathname === path + 'opening') {
        const ledger = yield* LedgerService
        const result = yield* ledger.save(auth.member.id, input, pathname.slice(path.length))
        return json(result satisfies typeof Contracts.LedgerSaved.Type, result.replayed ? 200 : 201)
      }
    } else return yield* Effect.fail(new HttpError(405, 'Use GET or POST.'))
    return yield* Effect.fail(new HttpError(404, 'Unknown ledger operation.'))
  })

export async function ledgerRoute(request: Request, env: Env, auth: AuthContext): Promise<Response> {
  return run(
    ledgerRouteEffect(request, auth).pipe(
      Effect.provide(LedgerService.layer),
      Effect.provideService(Bindings, env),
    ),
  )
}

export function ledgerSummary(env: Env, from?: string, to?: string): Promise<LedgerSummary> {
  return run(
    Effect.gen(function* () {
      const ledger = yield* LedgerService
      return yield* ledger.summary(from, to)
    }).pipe(Effect.provide(LedgerService.layer), Effect.provideService(Bindings, env)),
  )
}
