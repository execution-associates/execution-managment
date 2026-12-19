import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import * as Contracts from '../src/contracts'
import { Bindings, attempt, query, guard, run, type RequestError } from './effects'
import { HttpError, json, readJsonObject, requiredText } from './http'
import type { AuthContext, Env } from './platform'

function day(date: Date) {
  return date.toISOString().slice(0, 10)
}
export function nextMonth(start: string, anchor: number) {
  const d = new Date(start)
  d.setUTCMonth(d.getUTCMonth() + 2, 0)
  d.setUTCDate(Math.min(d.getUTCDate(), anchor))
  return day(d)
}
const validSource = 'i.issued IS NOT NULL AND i.voided IS NULL AND s.stopped IS NULL'
const enabled = 'EXISTS(SELECT 1 FROM finance_settings WHERE id=1 AND enabled=1)'

export const RecurringDateSchema = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/),
    Schema.makeFilter((value) => Number.isFinite(Date.parse(value)) && day(new Date(value)) === value),
  ),
)
export const PaymentTermsSchema = Schema.Number.pipe(
  Schema.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(120)),
)
export const RecurringCountSchema = Schema.Number.pipe(
  Schema.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(60)),
)
export const RecurringStartSchema = Schema.Struct({
  first: RecurringDateSchema,
  terms: PaymentTermsSchema,
  count: RecurringCountSchema,
})

function decodeSync<T>(schema: Schema.Codec<T, unknown, never, never>, value: unknown, message: string): T {
  try {
    return Schema.decodeUnknownSync(schema)(value)
  } catch {
    throw new HttpError(400, message)
  }
}

export type RecurringSeries = {
  id: string
  invoice_id: string
  number: number
  customer: string
  total: number
  next_date: string
  remaining: number
  terms: number
}

type SeriesRow = { id: string; actor: string; next_date: string; anchor: number; terms: number }
const startMessage = 'Check the first draft date, number of months and payment terms.'

export class RecurringService extends Context.Service<
  RecurringService,
  {
    series(): Effect.Effect<{ series: RecurringSeries[] }, RequestError>
    command(
      auth: AuthContext,
      body: Record<string, unknown>,
    ): Effect.Effect<{ status: number; body: { ok: true } }, RequestError>
    prepare(now?: Date): Effect.Effect<void, RequestError>
  }
>()('crm/Finance/Recurring') {
  static readonly layer = Layer.effect(
    RecurringService,
    Effect.gen(function* () {
      const env = yield* Bindings

      const series = Effect.fn('Recurring.series')(function* () {
        const rows = yield* query(() =>
          env.DB.prepare(
            'SELECT s.id,s.invoice_id,i.number,i.customer,i.total,s.next_date,s.remaining,s.terms FROM finance_series s JOIN finance_invoices i ON i.id=s.invoice_id WHERE ' +
              validSource +
              ' ORDER BY s.next_date,i.number',
          ).all<RecurringSeries>(),
        )
        return { series: rows.results }
      })

      const command = Effect.fn('Recurring.command')(function* (
        auth: AuthContext,
        body: Record<string, unknown>,
      ) {
        const id = yield* guard(() => requiredText(body.id, 'invoice or schedule ID', 100))
        const now = new Date()
        if (body.action === 'stop') {
          const change = yield* query(() =>
            env.DB.prepare('UPDATE finance_series SET stopped=?,stopped_by=? WHERE id=? AND stopped IS NULL')
              .bind(now.toISOString(), auth.member.id, id)
              .run(),
          )
          if (change.meta.changes !== 1)
            return yield* Effect.fail(new HttpError(409, 'This schedule is no longer active.'))
          return { status: 200, body: { ok: true as const } }
        }
        const start = yield* guard(() => {
          if (body.action !== 'start') throw new HttpError(400, startMessage)
          const first = decodeSync(RecurringDateSchema, body.first, startMessage)
          if (first < day(now) || first.slice(0, 4) > '9900') throw new HttpError(400, startMessage)
          const terms = decodeSync(PaymentTermsSchema, body.terms, startMessage)
          const count = decodeSync(RecurringCountSchema, body.count, startMessage)
          return { first, terms, count }
        })
        const saved = yield* query(() =>
          env.DB.prepare(
            `INSERT INTO finance_series(id,invoice_id,next_date,anchor,terms,remaining,actor,created)
 SELECT ?,i.id,?,?,?,?,?,? FROM finance_invoices i WHERE i.id=? AND i.issued IS NOT NULL AND i.voided IS NULL
 AND NOT EXISTS(SELECT 1 FROM finance_invoice_history h WHERE h.invoice_id=i.id AND h.action='recurring')
 AND ${enabled} ON CONFLICT DO NOTHING`,
          )
            .bind(
              crypto.randomUUID(),
              start.first,
              Number(start.first.slice(8)),
              start.terms,
              start.count,
              auth.member.id,
              now.toISOString(),
              id,
            )
            .run(),
        )
        if (!saved.meta.changes)
          return yield* Effect.fail(
            new HttpError(409, 'Choose an issued original invoice without an active schedule.'),
          )
        return { status: 201, body: { ok: true as const } }
      })

      // One due draft per series per run. Advancing and copying share a transaction.
      // Recheck the date, source and opt-in at the write, including concurrent cron runs.
      const prepare = Effect.fn('Recurring.prepare')(function* (now = new Date()) {
        const rows = yield* query(() =>
          env.DB.prepare(
            `SELECT s.id,s.actor,s.next_date,s.anchor,s.terms FROM finance_series s
 JOIN finance_invoices i ON i.id=s.invoice_id WHERE ${enabled} AND ${validSource} AND s.remaining>0 AND s.next_date<=? ORDER BY s.next_date LIMIT 10`,
          )
            .bind(day(now))
            .all<SeriesRow>(),
        )
        for (const row of rows.results) {
          const key = crypto.randomUUID()
          const due = new Date(row.next_date)
          due.setUTCDate(due.getUTCDate() + row.terms)
          yield* query(() =>
            env.DB.batch([
              env.DB.prepare(
                `UPDATE finance_series SET last_run=?,next_date=?,remaining=remaining-1, stopped=CASE WHEN remaining=1 THEN ? ELSE NULL END
    WHERE id=? AND stopped IS NULL AND remaining>0 AND next_date=? AND ${enabled}
    AND EXISTS(SELECT 1 FROM finance_invoices i WHERE i.id=finance_series.invoice_id AND i.issued IS NOT NULL AND i.voided IS NULL)`,
              ).bind(key, nextMonth(row.next_date, row.anchor), now.toISOString(), row.id, row.next_date),
              env.DB.prepare(
                `INSERT INTO finance_invoices(id,revision,contact_id,deal_id,customer,email,issuer,items,terms,due,total,last_change)
   SELECT ?,1,i.contact_id,i.deal_id,i.customer,i.email,i.issuer,i.items,i.terms,?,i.total,?
   FROM finance_series s JOIN finance_invoices i ON s.invoice_id=i.id WHERE s.id=? AND s.last_run=?`,
              ).bind(key, day(due), key, row.id, key),
              env.DB.prepare(
                `INSERT INTO finance_invoice_history(invoice_id,revision,actor,action,at,reason,entry_id)
   SELECT id,1,?,'recurring',?,?,NULL FROM finance_invoices WHERE id=? AND last_change=?`,
              ).bind(
                row.actor,
                now.toISOString(),
                'Monthly draft ' + row.next_date + ' · ' + row.id,
                key,
                key,
              ),
            ]),
          )
        }
      })

      return RecurringService.of({ series, command, prepare })
    }),
  )
}

export const recurringRouteEffect = (
  request: Request,
  auth: AuthContext,
): Effect.Effect<Response, RequestError, RecurringService> =>
  Effect.gen(function* () {
    if (auth.member.role !== 'admin')
      return yield* Effect.fail(new HttpError(403, 'Only admins manage recurring drafts.'))
    const recurring = yield* RecurringService
    if (request.method === 'GET')
      return json((yield* recurring.series()) satisfies typeof Contracts.RecurringList.Type)
    if (request.method !== 'POST') return yield* Effect.fail(new HttpError(405, 'Use GET or POST.'))
    const body = yield* attempt(() => readJsonObject(request, 2048))
    const result = yield* recurring.command(auth, body)
    return json(result.body satisfies typeof Contracts.Ok.Type, result.status)
  })

export function recurringRoute(request: Request, env: Env, auth: AuthContext): Promise<Response> {
  return run(
    recurringRouteEffect(request, auth).pipe(
      Effect.provide(RecurringService.layer),
      Effect.provideService(Bindings, env),
    ),
  )
}

export function prepareMonthlyDraftsEffect(now = new Date()): Effect.Effect<void, RequestError, Bindings> {
  return Effect.gen(function* () {
    const recurring = yield* RecurringService
    yield* recurring.prepare(now)
  }).pipe(Effect.provide(RecurringService.layer))
}

export function prepareMonthlyDrafts(env: Env, now = new Date()): Promise<void> {
  return run(prepareMonthlyDraftsEffect(now).pipe(Effect.provideService(Bindings, env)))
}
