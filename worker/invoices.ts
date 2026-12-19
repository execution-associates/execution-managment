import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import * as Contracts from '../src/contracts'
import { canAccess, scopeWorkspace } from './access'
import { Bindings, attempt, query, guard, run, type RequestError } from './effects'
import { HttpError, isObject, json, readJsonObject, requiredText } from './http'
import { posting } from './ledger'
import type { AuthContext, Env } from './platform'
import { addRecords } from './records'

const today = () => new Date().toISOString().slice(0, 10)
const conflict = () =>
  new HttpError(409, 'The invoice or payment changed. Reload and check its status before retrying.')
const bad = (message: string) => new HttpError(400, message)

export const InvoiceDateSchema = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/),
    Schema.makeFilter(
      (value) =>
        value >= '1900-01-01' &&
        Number.isFinite(Date.parse(value)) &&
        new Date(value).toISOString().slice(0, 10) === value,
    ),
  ),
)
export const InvoiceCentsSchema = Schema.Number.pipe(
  Schema.check(Schema.isInt(), Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(9999999999999)),
)
export const InvoiceQuantitySchema = Schema.Number.pipe(
  Schema.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(1000000)),
)
export const InvoiceItemSchema = Schema.Struct({
  description: Schema.String,
  qty: InvoiceQuantitySchema,
  unit: InvoiceCentsSchema,
})
export const InvoiceItemsSchema = Schema.Array(InvoiceItemSchema)
const InvoiceReceiptRowSchema = Schema.Struct({
  id: Schema.String,
  invoice_id: Schema.String,
  cents: Schema.Number,
  received: Schema.String,
  stripe: Schema.NullOr(Schema.String),
  reference: Schema.String,
  reversed: Schema.NullOr(Schema.String),
})
const InvoiceHistoryRowSchema = Schema.Struct({
  revision: Schema.Number,
  action: Schema.String,
  at: Schema.String,
  actor: Schema.String,
  reason: Schema.String,
  entry_id: Schema.NullOr(Schema.String),
})
const InvoiceListRowSchema = Schema.Struct({
  id: Schema.String,
  number: Schema.Number,
  customer: Schema.String,
  due: Schema.String,
  total: Schema.Number,
  paid: Schema.Number,
  voided: Schema.NullOr(Schema.String),
  issued: Schema.NullOr(Schema.String),
})

function decodeSync<T>(schema: Schema.Codec<T, unknown, never, never>, value: unknown, message: string): T {
  try {
    return Schema.decodeUnknownSync(schema)(value)
  } catch {
    throw bad(message)
  }
}
const asDate = (s: unknown) => decodeSync(InvoiceDateSchema, s, 'Choose a valid date.')
const cents = (n: unknown) =>
  decodeSync(InvoiceCentsSchema, n, 'Enter a positive amount within the invoice limit.')
const quantity = (n: unknown) =>
  decodeSync(InvoiceQuantitySchema, n, 'Enter a whole quantity from 1 to 1,000,000.')
const optional = (s: unknown, max: number) => (s == null || s === '' ? '' : requiredText(s, 'text', max))
export type InvoiceRow = {
  id: string
  number: number
  revision: number
  contact_id: string
  deal_id: string
  customer: string
  email: string
  issuer: string
  items: string
  terms: string
  issued: string | null
  due: string
  voided: string | null
  total: number
  paid: number
}
export type InvoiceReceipt = {
  id: string
  invoice_id: string
  cents: number
  received: string
  stripe: string | null
  reference: string
  reversed: string | null
}
export type InvoiceSummary = {
  outstanding: number
  openCount: number
  overdueCount: number
  overdue: number
  dueSoon: number
  drafts: number
  aging: {
    current: number
    days1to30: number
    days31to60: number
    days61to90: number
    days91plus: number
  }
}
export type InvoiceDetail = {
  invoice: Omit<InvoiceRow, 'items'> & { items: Array<{ description: string; qty: number; unit: number }> }
  receipts: InvoiceReceipt[]
  history: Array<{
    revision: number
    action: string
    at: string
    actor: string
    reason: string
    entry_id: string | null
  }>
  payments: Array<{ id: string; cents: number; createdAt: string }>
}
export type InvoiceListRow = {
  id: string
  number: number
  customer: string
  due: string
  total: number
  paid: number
  voided: string | null
  issued: string | null
}
export type InvoiceList = {
  invoices: InvoiceListRow[]
  count: number
  summary: InvoiceSummary
}

const path = '/api/finance/invoices'
const open = 'issued IS NOT NULL AND voided IS NULL AND paid<total'

const errorText = (error: RequestError) =>
  error._tag === 'InfrastructureError' || error._tag === 'DatabaseError' ? String(error.cause) : error.message

export class InvoicesService extends Context.Service<
  InvoicesService,
  {
    summary(): Effect.Effect<InvoiceSummary, RequestError>
    list(url: URL): Effect.Effect<InvoiceList, RequestError>
    detail(auth: AuthContext, id: string): Effect.Effect<InvoiceDetail, RequestError>
    command(auth: AuthContext, input: Record<string, unknown>): Effect.Effect<{ id: string }, RequestError>
  }
>()('crm/Finance/Invoices') {
  static readonly layer = Layer.effect(
    InvoicesService,
    Effect.gen(function* () {
      const env = yield* Bindings

      const summary = Effect.fn('Invoices.summary')(function* () {
        const r = yield* query(() =>
          env.DB.prepare(
            `WITH balances AS (
 SELECT total-paid AS owed, CAST(julianday(?)-julianday(due) AS INTEGER) AS days
 FROM finance_invoices WHERE ${open})
 SELECT coalesce(sum(owed),0) outstanding, count(*) openCount,
 count(*) FILTER (WHERE days>0) overdueCount,
 coalesce(sum(owed) FILTER (WHERE days>0),0) overdue,
 coalesce(sum(owed) FILTER (WHERE days BETWEEN -7 AND 0),0) dueSoon,
 coalesce(sum(owed) FILTER (WHERE days<=0),0) current,
 coalesce(sum(owed) FILTER (WHERE days BETWEEN 1 AND 30),0) days1to30,
 coalesce(sum(owed) FILTER (WHERE days BETWEEN 31 AND 60),0) days31to60,
 coalesce(sum(owed) FILTER (WHERE days BETWEEN 61 AND 90),0) days61to90,
 coalesce(sum(owed) FILTER (WHERE days>90),0) days91plus,
 (SELECT count(*) FROM finance_invoices WHERE issued IS NULL AND voided IS NULL) drafts
 FROM balances`,
          )
            .bind(today())
            .first<Record<string, number>>(),
        )
        const { current, days1to30, days31to60, days61to90, days91plus, ...rest } = r!
        return {
          outstanding: rest.outstanding,
          openCount: rest.openCount,
          overdueCount: rest.overdueCount,
          overdue: rest.overdue,
          dueSoon: rest.dueSoon,
          drafts: rest.drafts,
          aging: { current, days1to30, days31to60, days61to90, days91plus },
        }
      })

      const load = Effect.fn('Invoices.load')(function* (id: string) {
        const row = yield* query(() =>
          env.DB.prepare('SELECT * FROM finance_invoices WHERE id=?').bind(id).first<InvoiceRow>(),
        )
        if (!row) return yield* Effect.fail(new HttpError(404, 'Invoice unavailable.'))
        return row
      })

      const detail = Effect.fn('Invoices.detail')(function* (auth: AuthContext, row: InvoiceRow) {
        const [receipts, history, links] = yield* query(() =>
          env.DB.batch<{ stripe: string }>([
            env.DB.prepare('SELECT * FROM finance_receipts WHERE invoice_id=? ORDER BY rowid DESC').bind(
              row.id,
            ),
            env.DB.prepare(
              'SELECT revision,action,at,actor,reason,entry_id FROM finance_invoice_history WHERE invoice_id=? ORDER BY revision DESC LIMIT 100',
            ).bind(row.id),
            env.DB.prepare(
              'SELECT stripe FROM finance_receipts WHERE stripe IN (SELECT value FROM json_each(?)) AND reversed IS NULL',
            ).bind(JSON.stringify(auth.state.workspace.payments.map((p) => p.id))),
          ]),
        )
        const used = new Set(links.results.map((r) => r.stripe))
        const ws = auth.state.workspace
        const payments = scopeWorkspace(ws, auth.member)
          .payments.filter(
            (p) =>
              p.status === 'paid' &&
              p.contactId === row.contact_id &&
              (!row.deal_id || p.dealId === row.deal_id) &&
              !used.has(p.id) &&
              Math.round(p.amount * 100) <= row.total - row.paid,
          )
          .map((p) => ({ id: p.id, cents: Math.round(p.amount * 100), createdAt: p.createdAt }))
        const decoded = yield* guard(() => {
          const items = Schema.decodeUnknownSync(InvoiceItemsSchema)(JSON.parse(row.items))
          const receiptRows = Schema.decodeUnknownSync(Schema.Array(InvoiceReceiptRowSchema))(
            receipts.results,
          )
          const historyRows = Schema.decodeUnknownSync(Schema.Array(InvoiceHistoryRowSchema))(history.results)
          return {
            items: items.map((item) => ({ ...item })),
            receipts: receiptRows.map((item): InvoiceReceipt => ({ ...item })),
            history: historyRows.map((item): InvoiceDetail['history'][number] => ({ ...item })),
          }
        })
        return {
          invoice: { ...row, items: decoded.items },
          receipts: decoded.receipts,
          history: decoded.history,
          payments,
        }
      })

      const list = Effect.fn('Invoices.list')(function* (url: URL) {
        const filter = url.searchParams.get('filter')
        const condition =
          filter === 'open'
            ? open
            : filter === 'overdue'
              ? open + " AND due<date('now')"
              : filter === 'draft'
                ? 'issued IS NULL AND voided IS NULL'
                : filter === 'paid'
                  ? 'paid=total AND voided IS NULL'
                  : filter === 'void'
                    ? 'voided IS NOT NULL'
                    : '1'
        const q = (url.searchParams.get('q') || '').trim().toLowerCase().slice(0, 100)
        const offset = Math.max(0, Math.floor(Number(url.searchParams.get('offset')) || 0))
        const where =
          condition +
          " AND (instr(lower(customer),?)>0 OR instr(lower(email),?)>0 OR instr(printf('inv-%05d',number),?)>0)"
        const [rows, count] = yield* query(() =>
          env.DB.batch<{ n: number }>([
            env.DB.prepare(
              'SELECT id,number,customer,due,total,paid,voided,issued FROM finance_invoices WHERE ' +
                where +
                ' ORDER BY number DESC LIMIT 30 OFFSET ?',
            ).bind(q, q, q, Math.min(10000000, offset)),
            env.DB.prepare('SELECT count(*) n FROM finance_invoices WHERE ' + where).bind(q, q, q),
          ]),
        )
        return {
          invoices: yield* guard(() =>
            Schema.decodeUnknownSync(Schema.Array(InvoiceListRowSchema))(rows.results).map(
              (item): InvoiceListRow => ({ ...item }),
            ),
          ),
          count: count.results[0].n,
          summary: yield* summary(),
        }
      })

      const command = Effect.fn('Invoices.command')(function* (
        auth: AuthContext,
        input: Record<string, unknown>,
      ) {
        const id = yield* guard(() => requiredText(input.id, 'invoice ID', 100))
        if (id === 'new' || !/^[a-zA-Z0-9_-]+$/.test(id))
          return yield* Effect.fail(bad('Invalid invoice ID.'))
        const action = yield* guard(() => requiredText(input.action, 'invoice action', 24))
        const change = crypto.randomUUID()
        const actor = auth.member.id
        const now = new Date().toISOString()
        const revision = input.revision
        const batch: D1PreparedStatement[] = []
        const ws = auth.state.workspace
        let entry: string | null = null
        let reason = ''
        const row = action === 'create' ? null : yield* load(id)
        if (row && (revision !== row.revision || row.voided)) return yield* Effect.fail(conflict())
        const update = (fields: string, ...args: (string | number)[]) => {
          batch.push(
            env.DB.prepare(
              'UPDATE finance_invoices SET ' +
                fields +
                ',revision=revision+1,last_change=? WHERE id=? AND revision=?',
            ).bind(...args, change, id, revision),
          )
        }
        const book = (date: string, debit: string, credit: string, value: number, memo: string) =>
          Effect.gen(function* () {
            entry = change
            const statements = yield* guard(() =>
              posting(env, {
                id: entry!,
                actor,
                date,
                source: 'invoice',
                memo: memo + ' · INV-' + String(row!.number).padStart(5, '0'),
                lines: [
                  { account: debit, cents: value },
                  { account: credit, cents: -value },
                ],
              }),
            )
            batch.push(...statements)
          })
        if (action === 'create' || action === 'edit') {
          if (row?.issued) return yield* Effect.fail(conflict())
          const contactId = yield* guard(() => requiredText(input.contactId, 'contact', 100))
          const dealId = yield* guard(() => optional(input.dealId, 100))
          yield* addRecords(env, ws, [contactId], dealId ? [dealId] : [])
          const contact = ws.contacts.find((c) => c.id === contactId)
          if (!contact) return yield* Effect.fail(new HttpError(400, 'Choose an existing contact.'))
          const retainingDeal = row && row.deal_id === dealId && row.contact_id === contactId
          if (
            dealId &&
            !(retainingDeal ? ws : scopeWorkspace(ws, auth.member)).deals.some(
              (d) => d.id === dealId && d.contactId === contactId,
            )
          )
            return yield* Effect.fail(bad('Choose a deal belonging to this contact.'))
          const rawItems = input.items
          if (!Array.isArray(rawItems) || !rawItems.length || rawItems.length > 50)
            return yield* Effect.fail(new HttpError(400, 'Add 1 to 50 invoice lines.'))
          const computed = yield* guard(() => {
            let total = 0
            const items = rawItems.map((item: unknown) => {
              if (!isObject(item)) throw new HttpError(400, 'Enter a whole quantity from 1 to 1,000,000.')
              const line = {
                description: requiredText(item.description, 'line description', 240),
                qty: quantity(item.qty),
                unit: cents(item.unit),
              }
              total = cents(total + line.qty * line.unit)
              return line
            })
            return { items, total }
          })
          const args = yield* guard(() => [
            contactId,
            dealId,
            [contact.name, contact.company].filter(Boolean).join(' · '),
            contact.email,
            requiredText(input.issuer, 'business name', 200),
            JSON.stringify(computed.items),
            optional(input.terms, 1500),
            asDate(input.due),
            computed.total,
          ])
          if (row)
            update(
              'contact_id=?,deal_id=?,customer=?,email=?,issuer=?,items=?,terms=?,due=?,total=?',
              ...args,
            )
          else
            batch.push(
              env.DB.prepare(
                'INSERT INTO finance_invoices(id,revision,contact_id,deal_id,customer,email,issuer,items,terms,due,total,last_change) VALUES (?,1,?,?,?,?,?,?,?,?,?,?)',
              ).bind(id, ...args, change),
            )
        } else if (row) {
          const date = yield* guard(() => asDate(input.date))
          if (date > today() || (row.issued && date < row.issued))
            return yield* Effect.fail(bad('Choose a date from issue through today (UTC).'))
          if (action === 'issue') {
            if (row.issued) return yield* Effect.fail(conflict())
            if (date > row.due)
              return yield* Effect.fail(bad('Choose an issue date on or before the due date.'))
            yield* addRecords(env, ws, [row.contact_id], row.deal_id ? [row.deal_id] : [])
            const c = ws.contacts.find((c) => c.id === row.contact_id)
            if (
              !c ||
              c.email !== row.email ||
              [c.name, c.company].filter(Boolean).join(' · ') !== row.customer ||
              (row.deal_id && !ws.deals.some((d) => d.id === row.deal_id && d.contactId === row.contact_id))
            )
              return yield* Effect.fail(
                bad('The contact or linked deal changed. Edit the draft and confirm the billing details.'),
              )
            update('issued=?', date)
            yield* book(date, '1100', '4000', row.total, 'Invoice issued')
          } else if (action === 'void') {
            if (row.paid) return yield* Effect.fail(bad('Reverse any recorded payments first.'))
            const latest = yield* query(() =>
              env.DB.prepare('SELECT max(reversed) FROM finance_receipts WHERE invoice_id=?')
                .bind(id)
                .first<string>('max(reversed)'),
            )
            if (latest && latest > date)
              return yield* Effect.fail(bad('Void on or after the last payment correction.'))
            reason = yield* guard(() => requiredText(input.reason, 'reason', 300))
            update('voided=?', date)
            if (row.issued) yield* book(date, '4000', '1100', row.total, 'Invoice voided')
          } else if (action === 'receive' && row.issued) {
            const stripe = yield* guard(() => optional(input.stripe, 256))
            const value = yield* guard(() => cents(input.cents))
            if (stripe) {
              const payment = scopeWorkspace(ws, auth.member).payments.find(
                (p) =>
                  p.id === stripe &&
                  p.status === 'paid' &&
                  p.contactId === row.contact_id &&
                  (!row.deal_id || p.dealId === row.deal_id),
              )
              if (
                !payment ||
                Math.round(payment.amount * 100) !== value ||
                date < payment.createdAt.slice(0, 10)
              )
                return yield* Effect.fail(bad('Choose a matching paid checkout and its actual payment date.'))
            }
            if (value > row.total - row.paid)
              return yield* Effect.fail(bad('Amount exceeds the open balance.'))
            const reference = stripe
              ? 'Stripe'
              : yield* guard(() => requiredText(input.reference, 'payment method or reference', 140))
            update('paid=paid+?', value)
            batch.push(
              env.DB.prepare(
                'INSERT INTO finance_receipts(id,invoice_id,cents,received,stripe,reference) VALUES(?,?,?,?,?,?)',
              ).bind(change, id, value, date, stripe || null, reference),
            )
            yield* book(date, '1000', '1100', value, stripe ? 'Stripe payment' : 'Payment received')
          } else if (action === 'reverse' && row.issued) {
            const receiptId = yield* guard(() => requiredText(input.receipt, 'receipt', 100))
            const receipt = yield* query(() =>
              env.DB.prepare(
                'SELECT * FROM finance_receipts WHERE invoice_id=? AND id=? AND reversed IS NULL',
              )
                .bind(id, receiptId)
                .first<InvoiceReceipt>(),
            )
            if (!receipt || receipt.received > date)
              return yield* Effect.fail(
                new HttpError(400, 'Choose an active payment on or before the correction date.'),
              )
            reason = yield* guard(() => requiredText(input.reason, 'reason', 300))
            update(
              'paid=CASE WHEN EXISTS (SELECT 1 FROM finance_bank WHERE entry_id=?) THEN NULL ELSE paid-? END',
              receipt.id,
              receipt.cents,
            )
            batch.push(
              env.DB.prepare('UPDATE finance_receipts SET reversed=? WHERE id=?').bind(date, receipt.id),
            )
            yield* book(date, '1100', '1000', receipt.cents, 'Payment correction')
          } else return yield* Effect.fail(bad('Choose an available invoice action.'))
        }
        // A missing optimistic write or changed CRM snapshot fails NOT NULL, rolling back the entire journal and receipt batch.
        batch.push(
          env.DB.prepare(
            `INSERT INTO finance_invoice_history(invoice_id,revision,actor,action,at,reason,entry_id)
 VALUES(?,(SELECT revision FROM finance_invoices WHERE id=? AND last_change=? AND EXISTS(SELECT 1 FROM workspace_state WHERE id=1 AND revision=?)),?,?,?,?,?)`,
          ).bind(id, id, change, auth.state.revision, actor, action, now, reason, entry),
        )
        yield* query(() => env.DB.batch(batch)).pipe(
          Effect.mapError((error) => (/constraint|unique/i.test(errorText(error)) ? conflict() : error)),
        )
        return { id }
      })

      return InvoicesService.of({
        summary,
        list,
        detail: Effect.fn('Invoices.detailById')(function* (auth: AuthContext, id: string) {
          return yield* detail(auth, yield* load(id))
        }),
        command,
      })
    }),
  )
}

export const invoicesRouteEffect = (
  request: Request,
  auth: AuthContext,
): Effect.Effect<Response, RequestError, InvoicesService> =>
  Effect.gen(function* () {
    if (!canAccess(auth.member, 'Contacts') || !canAccess(auth.member, 'Payments'))
      return yield* Effect.fail(new HttpError(403, 'Invoices require Contacts and Payments access.'))
    const url = new URL(request.url)
    const invoices = yield* InvoicesService
    if (request.method === 'GET' && url.pathname === path + '/summary')
      return json((yield* invoices.summary()) satisfies typeof Contracts.InvoiceSummary.Type)
    if (url.pathname !== path) return yield* Effect.fail(new HttpError(404, 'Invoice page unavailable.'))
    if (request.method === 'GET') {
      const id = url.searchParams.get('id')
      if (id) return json((yield* invoices.detail(auth, id)) satisfies typeof Contracts.InvoiceDetail.Type)
      return json((yield* invoices.list(url)) satisfies typeof Contracts.InvoiceList.Type)
    }
    if (request.method !== 'POST') return yield* Effect.fail(new HttpError(405, 'Use GET or POST.'))
    const input = yield* attempt(() => readJsonObject(request, 40000))
    return json((yield* invoices.command(auth, input)) satisfies typeof Contracts.IdResult.Type)
  })

export function invoicesRoute(request: Request, env: Env, auth: AuthContext): Promise<Response> {
  return run(
    invoicesRouteEffect(request, auth).pipe(
      Effect.provide(InvoicesService.layer),
      Effect.provideService(Bindings, env),
    ),
  )
}

export function invoiceSummary(env: Env): Promise<InvoiceSummary> {
  return run(
    Effect.gen(function* () {
      const invoices = yield* InvoicesService
      return yield* invoices.summary()
    }).pipe(Effect.provide(InvoicesService.layer), Effect.provideService(Bindings, env)),
  )
}
