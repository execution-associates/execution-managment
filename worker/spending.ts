import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import * as Contracts from '../src/contracts'
import { scopeWorkspace } from './access'
import { Bindings, attempt, query, guard, run, type RequestError } from './effects'
import {
  digest,
  HttpError,
  isObject,
  json,
  readBody,
  readJsonObject,
  requiredText,
  requireSameOrigin,
  toHex,
} from './http'
import { posting } from './ledger'
import { usedBytes } from './storage-quota'
import type { AuthContext, Env } from './platform'

const invalid = (message: string) => new HttpError(400, message)
const stale = () =>
  new HttpError(409, 'This record changed or is already matched. Refresh and check the transaction.')
const maxReceipt = 5 * 1024 ** 2

export const TransactionDateSchema = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^[1-9]\d{3}-\d\d-\d\d$/),
    Schema.makeFilter(
      (value) => Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value,
    ),
  ),
)
export const WholeCentsSchema = Schema.Number.pipe(
  Schema.check(
    Schema.makeFilter(
      (value) => Number.isSafeInteger(value) && value !== 0 && Math.abs(value) <= 99999999999,
    ),
  ),
)
const ControlFreeSchema = Schema.String.pipe(
  Schema.check(Schema.makeFilter((value) => !/[\x00-\x1f]/.test(value))),
)
export const ExpenseIdSchema = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/)),
)
export const BankRowInputSchema = Schema.Struct({
  date: TransactionDateSchema,
  description: Schema.String,
  reference: Schema.String,
  cents: WholeCentsSchema,
})
export const StatementSchema = Schema.Struct({
  account: Schema.String,
  rows: Schema.Array(BankRowInputSchema),
})

function decodeSync<T>(schema: Schema.Codec<T, unknown, never, never>, value: unknown, message: string): T {
  try {
    return Schema.decodeUnknownSync(schema)(value)
  } catch {
    throw invalid(message)
  }
}
function date(value: unknown) {
  return decodeSync(TransactionDateSchema, value, 'Check the transaction date.')
}
function amount(value: unknown) {
  return decodeSync(WholeCentsSchema, value, 'Enter a nonzero amount in whole cents.')
}
function text(value: unknown, label: string, max: number) {
  if (typeof value === 'string' && !Schema.is(ControlFreeSchema)(value))
    throw invalid('Check the ' + label + '.')
  return requiredText(value, label, max)
}
const optional = (v: unknown, max: number) => (v == null || v === '' ? '' : text(v, 'text', max))
const offset = (url: URL) => {
  const n = Number(url.searchParams.get('offset') ?? 0)
  if (!Number.isSafeInteger(n) || n < 0) throw invalid('Check the page number.')
  return n
}

export type SpendingSummary = {
  expenseCount: number
  unmatchedCount: number
  matchedCount: number
  unmatchedCents: number
}
type ExpenseRow = {
  id: string
  vendor: string
  projectId: string | null
  memo: string
  cents: number
  category: string
  receipt: number
  date: string
  actor: string
  reason: string | null
  reversedOn: string | null
  reversedBy: string | null
}
export type ExpenseList = { rows: ExpenseRow[]; more: boolean }
type BankRow = { id: string; date: string; description: string; cents: number; reference: string }
type PreviewBankRow = { id: string; date: string; description: string; cents: number }
type BankListView = {
  id: string
  account: string
  date: string
  description: string
  reference: string
  cents: number
  entryId: string | null
  eventId: string | null
  memo: string | null
  posted: string | null
}
export type BankList = { rows: BankListView[]; more: boolean }
type MatchView = { id: string; date: string; memo: string; source: string }
export type Matches = { rows: MatchView[]; more: boolean }
export type ExpenseResult = { id: string; replayed?: boolean }
export type BankImportResult = { accepted: number[] } | { added: number; skipped: number }

const errorText = (error: RequestError) =>
  error._tag === 'InfrastructureError' || error._tag === 'DatabaseError' ? String(error.cause) : error.message

export class SpendingService extends Context.Service<
  SpendingService,
  {
    summary(): Effect.Effect<SpendingSummary, RequestError>
    expenses(auth: AuthContext, url: URL): Effect.Effect<ExpenseList, RequestError>
    banking(url: URL): Effect.Effect<BankList, RequestError>
    matches(url: URL): Effect.Effect<Matches, RequestError>
    download(id: string): Effect.Effect<Response, RequestError>
    expense(request: Request, auth: AuthContext): Effect.Effect<ExpenseResult, RequestError>
    importBank(
      actor: string,
      input: Record<string, unknown>,
      preview: boolean,
    ): Effect.Effect<BankImportResult, RequestError>
    reverse(actor: string, body: Record<string, unknown>): Effect.Effect<{ id: string }, RequestError>
    reconcile(
      actor: string,
      input: Record<string, unknown>,
      match: boolean,
    ): Effect.Effect<{ eventId: string }, RequestError>
  }
>()('crm/Finance/Spending') {
  static readonly layer = Layer.effect(
    SpendingService,
    Effect.gen(function* () {
      const env = yield* Bindings

      const summary = Effect.fn('Spending.summary')(function* () {
        const totals = yield* query(() =>
          env.DB.prepare(
            'SELECT (SELECT count(*) FROM finance_expenses e LEFT JOIN finance_expense_voids v ON v.expense_id=e.id WHERE v.id IS NULL) AS expenseCount, count(*)-count(entry_id) AS unmatchedCount,count(entry_id) AS matchedCount,coalesce(sum(CASE WHEN entry_id IS NULL THEN cents ELSE 0 END),0) AS unmatchedCents FROM finance_bank',
          ).first<SpendingSummary>(),
        )
        return totals!
      })

      const readExpense = Effect.fn('Spending.readExpense')(function* (request: Request) {
        const type = request.headers.get('content-type') ?? ''
        if (!type.toLowerCase().startsWith('multipart/form-data;'))
          return { body: yield* attempt(() => readJsonObject(request)), receipt: undefined }
        const payload = yield* attempt(() => readBody(request, maxReceipt + 16384))
        return yield* Effect.gen(function* () {
          const form = yield* attempt(() =>
            new Response(payload, { headers: { 'content-type': type } }).formData(),
          )
          const body: unknown = yield* guard(() => JSON.parse(String(form.get('expense'))))
          const file = form.get('receipt')
          if (!isObject(body) || !file || typeof file === 'string' || file.size > maxReceipt)
            return yield* Effect.fail(new HttpError(400, 'Attach a PDF, JPEG or PNG receipt up to 5 MiB.'))
          const bytes = yield* attempt(() => file.arrayBuffer())
          const head = toHex(bytes.slice(0, 8))
          const ext = head.startsWith('255044462d')
            ? 'pdf'
            : head.startsWith('ffd8ff')
              ? 'jpg'
              : head === '89504e470d0a1a0a'
                ? 'png'
                : null
          if (!ext)
            return yield* Effect.fail(new HttpError(400, 'Attach a PDF, JPEG or PNG receipt up to 5 MiB.'))
          const hash = yield* attempt(() => crypto.subtle.digest('SHA-256', bytes)).pipe(Effect.map(toHex))
          return { body, receipt: { bytes, ext, hash } }
        }).pipe(
          Effect.catch(() =>
            Effect.fail(new HttpError(400, 'Attach a PDF, JPEG or PNG receipt up to 5 MiB.')),
          ),
        )
      })

      const expense = Effect.fn('Spending.expense')(function* (request: Request, auth: AuthContext) {
        const { body, receipt } = yield* readExpense(request)
        const fields = yield* guard(() => ({
          id: decodeSync(ExpenseIdSchema, text(body.id, 'expense ID', 36), 'Use a unique expense ID.'),
          vendor: text(body.vendor, 'vendor', 140),
          memo: optional(body.memo, 400),
          category: text(body.category, 'expense category', 8),
          project: optional(body.projectId, 128),
          cents: amount(body.cents),
          day: date(body.date),
        }))
        const { id, vendor, memo, category, project, day } = fields
        const cents = fields.cents
        if (cents <= 0) return yield* Effect.fail(invalid('Enter a positive expense.'))
        const actor = auth.member.id
        const now = new Date().toISOString()
        const fingerprint = yield* attempt(() =>
          digest(JSON.stringify([actor, vendor, memo, category, project, cents, day, receipt?.hash])),
        )
        const previous = Effect.fn('Spending.previousExpense')(function* () {
          return yield* query(() =>
            env.DB.prepare('SELECT fingerprint,receipt FROM finance_expenses WHERE id=?')
              .bind(id)
              .first<{ fingerprint: string; receipt: string | null }>(),
          )
        })
        const existing = yield* previous()
        if (existing) {
          if (existing.fingerprint !== fingerprint) return yield* Effect.fail(stale())
          return { id, replayed: true }
        }
        if (
          project &&
          !scopeWorkspace(auth.state.workspace, auth.member).projects.some((p) => p.id === project)
        )
          return yield* Effect.fail(invalid('Choose an accessible project.'))
        if (
          !(yield* query(() =>
            env.DB.prepare("SELECT 1 FROM ledger_accounts WHERE code=? AND type='expense'")
              .bind(category)
              .first(),
          ))
        )
          return yield* Effect.fail(invalid('Select an expense category.'))
        const statements = yield* guard(() =>
          posting(env, {
            id,
            date: day,
            memo: vendor + (memo ? ' · ' + memo : ''),
            source: 'expense',
            actor,
            lines: [
              { account: category, cents },
              { account: '1000', cents: -cents },
            ],
          }),
        )
        const blob = receipt ? crypto.randomUUID() : null
        if (receipt) {
          const used = yield* attempt(() => usedBytes(env, actor))
          if (used + receipt.bytes.byteLength > auth.member.quotaGB * 1024 ** 3)
            return yield* Effect.fail(new HttpError(413, 'Receipt exceeds your storage quota.'))
          statements.push(
            env.DB.prepare(
              'INSERT INTO workspace_files (id,owner_id,name,media_type,size,created_at) VALUES (?,?,?,?,?,?)',
            ).bind(
              blob,
              actor,
              'receipt.' + receipt.ext,
              'application/octet-stream',
              receipt.bytes.byteLength,
              now,
            ),
          )
        }
        statements.push(
          env.DB.prepare(
            'INSERT INTO finance_expenses (id,vendor,project_id,category,cents,memo,receipt,fingerprint) VALUES (?,?,?,?,?,?,?,?)',
          ).bind(id, vendor, project || null, category, cents, memo, blob, fingerprint),
        )
        if (receipt) yield* attempt(() => env.FILES.put('finance/' + blob, receipt.bytes))
        return yield* query(() => env.DB.batch(statements)).pipe(
          Effect.map((): ExpenseResult => ({ id })),
          Effect.catch((error) =>
            Effect.gen(function* () {
              // A lost response may follow a committed batch. Never delete the winning receipt.
              const result = yield* previous()
              if (blob && result?.receipt !== blob) yield* attempt(() => env.FILES.delete('finance/' + blob))
              if (result?.fingerprint === fingerprint) return { id, replayed: true }
              if (result) return yield* Effect.fail(stale())
              return yield* Effect.fail(error)
            }),
          ),
        )
      })

      const download = Effect.fn('Spending.download')(function* (id: string) {
        const file = yield* query(() =>
          env.DB.prepare(
            'SELECT f.id,f.name FROM finance_expenses e JOIN workspace_files f ON e.receipt=f.id WHERE e.id=?',
          )
            .bind(id)
            .first<{ id: string; name: string }>(),
        )
        if (!file) return yield* Effect.fail(new HttpError(404, 'Receipt unavailable.'))
        const result = yield* attempt(() => env.FILES.get('finance/' + file.id))
        if (!result) return yield* Effect.fail(new HttpError(404, 'Receipt unavailable.'))
        return new Response(result.body, {
          headers: {
            'cache-control': 'private, no-store',
            'content-type': 'application/octet-stream',
            'content-disposition': 'attachment; filename="' + file.name + '"',
            'content-security-policy': "default-src 'none'; sandbox",
            'x-content-type-options': 'nosniff',
          },
        })
      })

      const reverse = Effect.fn('Spending.reverse')(function* (actor: string, body: Record<string, unknown>) {
        const { original, day, reason } = yield* guard(() => ({
          original: text(body.id, 'expense ID', 36),
          day: date(body.date),
          reason: text(body.reason, 'reason', 300),
        }))
        const row = yield* query(() =>
          env.DB.prepare(
            'SELECT e.category,e.cents,e.vendor,l.date FROM finance_expenses e JOIN ledger_entries l ON l.id=e.id LEFT JOIN finance_expense_voids v ON v.expense_id=e.id WHERE e.id=? AND v.id IS NULL',
          )
            .bind(original)
            .first<{ category: string; cents: number; vendor: string; date: string }>(),
        )
        if (!row) return yield* Effect.fail(stale())
        if (day < row.date)
          return yield* Effect.fail(invalid('Choose a reversal date on or after the purchase date.'))
        const id = crypto.randomUUID()
        const statements = yield* guard(() =>
          posting(env, {
            id,
            date: day,
            memo: 'Reversal · ' + row.vendor + ' · ' + reason,
            source: 'expense_void',
            actor,
            lines: [
              { account: row.category, cents: -row.cents },
              { account: '1000', cents: row.cents },
            ],
          }),
        )
        // The NOT NULL constraint rolls back both entries if the expense was matched concurrently.
        statements.push(
          env.DB.prepare(
            'INSERT INTO finance_expense_voids (id,expense_id,reason) VALUES (?,CASE WHEN NOT EXISTS (SELECT 1 FROM finance_bank WHERE entry_id=?) THEN ? END,?)',
          ).bind(id, original, original, reason),
        )
        yield* query(() => env.DB.batch(statements)).pipe(
          Effect.mapError((error) =>
            /constraint/i.test(errorText(error))
              ? new HttpError(409, 'Already reversed or matched. Unmatch in Banking before reversing.')
              : error,
          ),
        )
        return { id }
      })

      const expenses = Effect.fn('Spending.expenses')(function* (auth: AuthContext, url: URL) {
        const q = yield* guard(() => optional(url.searchParams.get('q'), 140))
        const page = yield* guard(() => offset(url))
        const result = yield* query(() =>
          env.DB.prepare(
            "SELECT e.id,e.vendor,e.project_id AS projectId,e.memo,e.cents,a.name AS category,e.receipt IS NOT NULL AS receipt,l.date,l.actor,v.reason,r.date AS reversedOn,r.actor AS reversedBy FROM finance_expenses e JOIN ledger_accounts a ON e.category=a.code JOIN ledger_entries l ON e.id=l.id LEFT JOIN finance_expense_voids v ON v.expense_id=e.id LEFT JOIN ledger_entries r ON r.id=v.id WHERE instr(lower(e.vendor||' '||e.memo||' '||a.name),lower(?))>0 ORDER BY l.date DESC,l.created_at DESC,e.id LIMIT 51 OFFSET ?",
          )
            .bind(q, page)
            .all<ExpenseRow>(),
        )
        const visible = new Set(scopeWorkspace(auth.state.workspace, auth.member).projects.map((p) => p.id))
        return {
          rows: result.results.slice(0, 50).map((r) => ({
            ...r,
            projectId: r.projectId && visible.has(r.projectId) ? r.projectId : null,
          })),
          more: result.results.length > 50,
        }
      })

      const importBank = Effect.fn('Spending.importBank')(function* (
        actor: string,
        input: Record<string, unknown>,
        preview: boolean,
      ) {
        const account = yield* guard(() => text(input.account, 'account nickname', 60).normalize('NFC'))
        if (!Array.isArray(input.rows) || input.rows.length < 1 || input.rows.length > 2000)
          return yield* Effect.fail(invalid('Import up to 2,000 rows at once.'))
        const rows = yield* Effect.forEach(
          input.rows,
          (raw) =>
            Effect.gen(function* () {
              if (!isObject(raw)) return yield* Effect.fail(invalid('Check statement rows.'))
              const fields = yield* guard(() => ({
                day: date(raw.date),
                description: text(raw.description, 'description', 320),
                reference: optional(raw.reference, 128),
                cents: amount(raw.cents),
              }))
              const id = yield* attempt(() =>
                digest(
                  JSON.stringify([
                    account.toLowerCase(),
                    fields.reference || [fields.day, fields.description, fields.cents],
                  ]),
                ),
              )
              return {
                id,
                date: fields.day,
                description: fields.description,
                cents: fields.cents,
                reference: fields.reference,
              }
            }),
          { concurrency: 'unbounded' },
        )
        const seen = new Map<string, BankRow>()
        const indexes: number[] = []
        for (const [i, row] of rows.entries()) {
          const other = seen.get(row.id)
          if (
            other &&
            (other.cents !== row.cents || other.date !== row.date || other.description !== row.description)
          )
            return yield* Effect.fail(
              invalid('A transaction reference has conflicting details. Check row ' + (i + 2) + '.'),
            )
          if (!other) {
            seen.set(row.id, row)
            indexes.push(i)
          }
        }
        const unique = Array.from(seen.values())
        if (preview) {
          const found = yield* query(() =>
            env.DB.prepare(
              'SELECT id,cents,date,description FROM finance_bank WHERE id IN (SELECT value FROM json_each(?))',
            )
              .bind(JSON.stringify([...seen.keys()]))
              .all<PreviewBankRow>(),
          )
          for (const row of found.results) {
            const proposed = seen.get(row.id)!
            if (
              row.cents !== proposed.cents ||
              row.date !== proposed.date ||
              row.description !== proposed.description
            )
              return yield* Effect.fail(
                invalid('Reference already imported with different details. Check the statement.'),
              )
            seen.delete(row.id)
          }
          return { accepted: indexes.filter((i) => seen.has(rows[i].id)) }
        }
        const now = new Date().toISOString()
        const statements: D1PreparedStatement[] = []
        for (let i = 0; i < unique.length; i += 100) {
          // If a reference changes between preview and import, deliberately fail the cents check and roll back.
          statements.push(
            env.DB.prepare(
              "INSERT INTO finance_bank(id,account,date,description,reference,cents,actor,imported_at) SELECT value->>'id',?,value->>'date',value->>'description',value->>'reference',value->>'cents',?,? FROM json_each(?) WHERE 1 ON CONFLICT(id) DO UPDATE SET cents=0 WHERE finance_bank.cents<>excluded.cents OR finance_bank.date<>excluded.date OR finance_bank.description<>excluded.description",
            ).bind(account, actor, now, JSON.stringify(unique.slice(i, i + 100))),
          )
        }
        const result = yield* query(() => env.DB.batch(statements)).pipe(
          Effect.mapError((error) => (/constraint/i.test(errorText(error)) ? stale() : error)),
        )
        const added = result.reduce((n, r) => n + r.meta.changes, 0)
        return { added, skipped: rows.length - added }
      })

      const eligible =
        "l.source<>'opening' AND l.reversal_of IS NULL AND (l.source<>'invoice' OR EXISTS (SELECT 1 FROM finance_receipts p WHERE p.id=l.id AND p.reversed IS NULL)) AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.reversal_of=l.id) AND NOT EXISTS (SELECT 1 FROM finance_expense_voids v WHERE v.expense_id=l.id OR v.id=l.id)"
      const cash = "(SELECT sum(cents) FROM ledger_lines WHERE account='1000' AND entry_id=l.id)"

      const matches = Effect.fn('Spending.matches')(function* (url: URL) {
        const id = yield* guard(() => text(url.searchParams.get('id'), 'transaction ID', 64))
        const page = yield* guard(() => offset(url))
        const result = yield* query(() =>
          env.DB.prepare(
            'SELECT l.id,l.date,l.memo,l.source FROM ledger_entries l JOIN finance_bank b ON b.id=? WHERE b.entry_id IS NULL AND ' +
              eligible +
              ' AND ' +
              cash +
              '=b.cents AND NOT EXISTS(SELECT 1 FROM finance_bank WHERE entry_id=l.id) ORDER BY abs(julianday(l.date)-julianday(b.date)),l.id LIMIT 51 OFFSET ?',
          )
            .bind(id, page)
            .all<MatchView>(),
        )
        return { rows: result.results.slice(0, 50), more: result.results.length > 50 }
      })

      const reconcile = Effect.fn('Spending.reconcile')(function* (
        actor: string,
        input: Record<string, unknown>,
        match: boolean,
      ) {
        const fields = yield* guard(() => ({
          id: text(input.id, 'transaction ID', 64),
          entry: text(input.entryId, 'entry ID', 512),
          eventRef: match ? '' : text(input.eventId, 'match event', 36),
        }))
        const { id, entry } = fields
        const event = crypto.randomUUID()
        const update = match
          ? env.DB.prepare(
              'UPDATE finance_bank SET entry_id=?,last_event=? WHERE id=? AND entry_id IS NULL AND EXISTS(SELECT 1 FROM ledger_entries l WHERE l.id=? AND ' +
                eligible +
                ' AND ' +
                cash +
                '=finance_bank.cents) AND NOT EXISTS(SELECT 1 FROM finance_bank WHERE entry_id=?)',
            ).bind(entry, event, id, entry, entry)
          : env.DB.prepare(
              'UPDATE finance_bank SET entry_id=NULL,last_event=? WHERE id=? AND entry_id=? AND last_event=?',
            ).bind(event, id, entry, fields.eventRef)
        const log = env.DB.prepare(
          'INSERT INTO finance_reconciliations(id,bank_id,entry_id,action,actor,at) SELECT last_event,id,?,?,?,? FROM finance_bank WHERE id=? AND last_event=?',
        ).bind(entry, match ? 'match' : 'unmatch', actor, new Date().toISOString(), id, event)
        const [result] = yield* query(() => env.DB.batch([update, log]))
        if (!result.meta.changes) return yield* Effect.fail(stale())
        return { eventId: event }
      })

      const banking = Effect.fn('Spending.banking')(function* (url: URL) {
        const state = url.searchParams.get('state')
        const where =
          state === 'matched' ? 'b.entry_id IS NOT NULL' : state === 'unmatched' ? 'b.entry_id IS NULL' : '1'
        const q = yield* guard(() => optional(url.searchParams.get('q'), 140))
        const page = yield* guard(() => offset(url))
        const result = yield* query(() =>
          env.DB.prepare(
            'SELECT b.id,b.account,b.date,b.description,b.reference,b.cents,b.entry_id AS entryId,b.last_event AS eventId,l.memo,l.date AS posted FROM finance_bank b LEFT JOIN ledger_entries l ON l.id=b.entry_id WHERE ' +
              where +
              " AND instr(lower(b.description||' '||b.account||' '||b.reference),lower(?))>0 ORDER BY b.date DESC,b.id LIMIT 51 OFFSET ?",
          )
            .bind(q, page)
            .all<BankListView>(),
        )
        return { rows: result.results.slice(0, 50), more: result.results.length > 50 }
      })

      return SpendingService.of({
        summary,
        expenses,
        banking,
        matches,
        download,
        expense,
        importBank,
        reverse,
        reconcile,
      })
    }),
  )
}

export const spendingRouteEffect = (
  request: Request,
  auth: AuthContext,
): Effect.Effect<Response, RequestError, SpendingService> =>
  Effect.gen(function* () {
    yield* guard(() => requireSameOrigin(request))
    const url = new URL(request.url)
    const path = url.pathname.slice('/api/finance/spending/'.length)
    const spending = yield* SpendingService
    if (request.method === 'GET') {
      if (path === 'summary') return json(yield* spending.summary())
      if (path === 'expenses')
        return json((yield* spending.expenses(auth, url)) satisfies typeof Contracts.SpendingList.Type)
      if (path === 'banking')
        return json((yield* spending.banking(url)) satisfies typeof Contracts.SpendingList.Type)
      if (path === 'matches')
        return json((yield* spending.matches(url)) satisfies typeof Contracts.SpendingCandidates.Type)
      if (/^receipt\/[a-f0-9-]{36}$/.test(path)) return yield* spending.download(path.slice(8))
    } else if (request.method === 'POST') {
      if (path === 'expenses')
        return json((yield* spending.expense(request, auth)) satisfies typeof Contracts.ReplayedId.Type)
      const input = yield* attempt(() => readJsonObject(request, 600000))
      if (path === 'preview' || path === 'import') {
        const result = yield* spending.importBank(auth.member.id, input, path === 'preview')
        if ('accepted' in result) return json(result satisfies typeof Contracts.SpendingAccepted.Type)
        return json(result satisfies typeof Contracts.SpendingImported.Type)
      }
      if (path === 'void')
        return json((yield* spending.reverse(auth.member.id, input)) satisfies typeof Contracts.IdResult.Type)
      if (path === 'match' || path === 'unmatch')
        return json(
          (yield* spending.reconcile(
            auth.member.id,
            input,
            path === 'match',
          )) satisfies typeof Contracts.SpendingReconciled.Type,
        )
    } else return yield* Effect.fail(new HttpError(405, 'Use GET or POST.'))
    return yield* Effect.fail(new HttpError(404, 'Unknown Finance action.'))
  })

export function spendingRoute(request: Request, env: Env, auth: AuthContext): Promise<Response> {
  return run(
    spendingRouteEffect(request, auth).pipe(
      Effect.provide(SpendingService.layer),
      Effect.provideService(Bindings, env),
    ),
  )
}

export function spendingSummary(env: Env): Promise<SpendingSummary> {
  return run(
    Effect.gen(function* () {
      const spending = yield* SpendingService
      return yield* spending.summary()
    }).pipe(Effect.provide(SpendingService.layer), Effect.provideService(Bindings, env)),
  )
}
