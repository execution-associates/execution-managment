import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import {
  canManage,
  financeEligible,
  roles,
  type FinanceRole,
  type FinanceStatus,
} from '../src/finance/access'
import * as Contracts from '../src/contracts'
import { FinanceRole as FinanceRoleSchema } from '../src/contracts'
import type { Member } from '../src/model'
import { Bindings, Session, attempt, query, guard, type RequestError } from './effects'
import { HttpError, json, readJsonObject, requireSameOrigin } from './http'
import { InvoicesService, invoicesRouteEffect, type InvoiceSummary } from './invoices'
import { LedgerService, ledgerRouteEffect, type LedgerSummary } from './ledger'
import { RecurringService, recurringRouteEffect } from './recurring'
import { SpendingService, spendingRouteEffect, type SpendingSummary } from './spending'
import type { AuthContext, Env } from './platform'

type Policy = { version: number; enabled: number; grants: string }
export type FinancePolicy = { version: number; enabled: number; grants: Record<string, FinanceRole> }
export type FinanceSummary = {
  started: boolean
  currency: 'USD'
  unit: 'cents'
  books: Omit<LedgerSummary, 'accounts'>
  invoices: InvoiceSummary
  banking: SpendingSummary
  asOf: string
}

export const FinanceDateSchema = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/),
    Schema.makeFilter(
      (value) => Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value,
    ),
  ),
)
export const FinanceGrantsSchema = Schema.Record(Schema.String, FinanceRoleSchema)

function optionalDate(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined
  try {
    return Schema.decodeUnknownSync(FinanceDateSchema)(v)
  } catch {
    throw new HttpError(400, 'Use a calendar date in YYYY-MM-DD format.')
  }
}
function roleFor(member: Member, settings: FinancePolicy): FinanceRole | null {
  if (!settings.enabled || !financeEligible(member)) return null
  if (member.role === 'admin') return 'books'
  const role = settings.grants[member.id]
  return Object.hasOwn(settings.grants, member.id) && Object.hasOwn(roles, role) ? role : null
}
const denied = () => new HttpError(403, 'Finance is off or you do not have access to this action.')

const financePolicy = Effect.fn('Finance.policy')(function* (env: Env) {
  const row = yield* query(() =>
    env.DB.prepare('SELECT version, enabled, grants FROM finance_settings WHERE id=1').first<Policy>(),
  )
  if (!row) return yield* Effect.fail(new HttpError(503, 'Apply the Finance migrations to get started.'))
  const grants = yield* guard(() => Schema.decodeUnknownSync(FinanceGrantsSchema)(JSON.parse(row.grants)))
  return { ...row, grants }
})

export class FinanceService extends Context.Service<
  FinanceService,
  {
    policy(): Effect.Effect<FinancePolicy, RequestError>
    roleFor(member: Member): Effect.Effect<FinanceRole | null, RequestError>
    status(member: Member): Effect.Effect<FinanceStatus, RequestError>
    configure(auth: AuthContext, body: Record<string, unknown>): Effect.Effect<FinanceStatus, RequestError>
  }
>()('crm/Finance/Service') {
  static readonly layer = Layer.effect(
    FinanceService,
    Effect.gen(function* () {
      const env = yield* Bindings
      const policy = Effect.fn('Finance.servicePolicy')(function* () {
        return yield* financePolicy(env)
      })
      const roleForEffect = Effect.fn('Finance.roleFor')(function* (member: Member) {
        return roleFor(member, yield* policy())
      })
      const status = Effect.fn('Finance.status')(function* (member: Member) {
        const p = yield* policy()
        const result: FinanceStatus = { role: roleFor(member, p) }
        if (member.role === 'admin' && member.active) {
          result.version = p.version
          result.grants = p.grants
          if (p.enabled)
            result.history = (yield* query(() =>
              env.DB.prepare(
                'SELECT actor,action,subject,changed_at FROM finance_access_log ORDER BY version DESC LIMIT 12',
              ).all<NonNullable<FinanceStatus['history']>[number]>(),
            )).results
        }
        return result
      })
      const configure = Effect.fn('Finance.configure')(function* (
        auth: AuthContext,
        body: Record<string, unknown>,
      ) {
        const { member, state } = auth
        if (!member.active || member.role !== 'admin') return yield* Effect.fail(denied())
        const p = yield* policy()
        const stale = () => new HttpError(409, 'Finance settings changed. Refresh and try again.')
        if (body.version !== p.version) return yield* Effect.fail(stale())
        let enabled = p.enabled
        let subject: string | null = null
        let action: string
        const grants = new Map<string, FinanceRole>(Object.entries(p.grants))
        if (body.action === 'enable' && !enabled) {
          enabled = 1
          action = 'enable'
        } else if (body.action === 'disable' && enabled) {
          enabled = 0
          grants.clear()
          action = 'disable'
        } else if (
          body.action === 'grant' &&
          enabled &&
          typeof body.memberId === 'string' &&
          typeof body.role === 'string' &&
          (body.role === 'none' || Object.hasOwn(roles, body.role))
        ) {
          subject = body.memberId
          action = body.role
          const target = state.workspace.members.find((m) => m.id === subject)
          if (action === 'none') grants.delete(subject)
          else {
            if (!target || target.role === 'admin' || !financeEligible(target))
              return yield* Effect.fail(
                new HttpError(400, 'Choose an active teammate with Contacts and Payments access.'),
              )
            const role = yield* guard(() => Schema.decodeUnknownSync(FinanceRoleSchema)(body.role))
            grants.set(subject, role)
          }
        } else return yield* Effect.fail(new HttpError(400, 'Choose a valid Finance action.'))
        const id = crypto.randomUUID()
        const [changed] = yield* query(() =>
          env.DB.batch([
            env.DB.prepare(
              'UPDATE finance_settings SET enabled=?,grants=?,version=version+1,change_id=? WHERE id=1 AND version=? AND EXISTS(SELECT 1 FROM workspace_state WHERE id=1 AND revision=?)',
            ).bind(enabled, JSON.stringify(Object.fromEntries(grants)), id, p.version, state.revision),
            env.DB.prepare(
              'INSERT INTO finance_access_log (id,version,actor,action,subject,changed_at) SELECT change_id,version,?,?,?,? FROM finance_settings WHERE id=1 AND change_id=?',
            ).bind(member.id, action, subject, new Date().toISOString(), id),
            ...(action === 'disable'
              ? [
                  env.DB.prepare(
                    'UPDATE finance_series SET stopped=?,stopped_by=? WHERE stopped IS NULL AND EXISTS(SELECT 1 FROM finance_settings WHERE id=1 AND change_id=?)',
                  ).bind(new Date().toISOString(), member.id, id),
                ]
              : []),
          ]),
        )
        if (changed.meta.changes !== 1) return yield* Effect.fail(stale())
        return yield* status(member)
      })
      return FinanceService.of({ policy, roleFor: roleForEffect, status, configure })
    }),
  )
}

export const financeSummaryEffect = (args: {
  from?: unknown
  to?: unknown
}): Effect.Effect<
  FinanceSummary,
  RequestError,
  Bindings | LedgerService | InvoicesService | SpendingService
> =>
  Effect.gen(function* () {
    const env = yield* Bindings
    const ledger = yield* LedgerService
    const invoices = yield* InvoicesService
    const spending = yield* SpendingService
    const from = yield* guard(() => optionalDate(args.from))
    const to = yield* guard(() => optionalDate(args.to))
    if (from && to && from > to)
      return yield* Effect.fail(new HttpError(400, 'Choose a start date on or before the end date.'))
    const [books, invoiceTotals, banking, started] = yield* Effect.all(
      [
        ledger.summary(from, to),
        invoices.summary(),
        spending.summary(),
        query(() =>
          env.DB.prepare('SELECT EXISTS(SELECT 1 FROM ledger_entries) AS posted').first<number>('posted'),
        ),
      ],
      { concurrency: 'unbounded' },
    )
    const { accounts: _privateAccounts, ...totals } = books
    return {
      started: Boolean(started),
      currency: 'USD',
      unit: 'cents',
      books: totals,
      invoices: invoiceTotals,
      banking,
      asOf: new Date().toISOString(),
    }
  })

const layers = Layer.mergeAll(
  LedgerService.layer,
  InvoicesService.layer,
  SpendingService.layer,
  RecurringService.layer,
  FinanceService.layer,
)

export const financeRouteEffect = (
  request: Request,
  auth: AuthContext,
): Effect.Effect<
  Response,
  RequestError,
  Bindings | FinanceService | LedgerService | InvoicesService | SpendingService | RecurringService
> =>
  Effect.gen(function* () {
    yield* guard(() => requireSameOrigin(request))
    const { pathname, searchParams } = new URL(request.url)
    const read = request.method === 'GET'
    const finance = yield* FinanceService
    if (pathname === '/api/finance/status') {
      if (read)
        return json((yield* finance.status(auth.member)) satisfies typeof Contracts.FinanceStatus.Type)
      if (request.method === 'POST') {
        const body = yield* attempt(() => readJsonObject(request, 2048))
        return json((yield* finance.configure(auth, body)) satisfies typeof Contracts.FinanceStatus.Type)
      }
      return yield* Effect.fail(new HttpError(405, 'Use GET or POST.'))
    }
    const role = yield* finance.roleFor(auth.member)
    if (!role) return yield* Effect.fail(denied())
    if (pathname === '/api/finance/summary' && read)
      return json(
        (yield* financeSummaryEffect({
          from: searchParams.get('from'),
          to: searchParams.get('to'),
        })) satisfies typeof Contracts.FinanceSummary.Type,
      )
    if (pathname === '/api/finance/invoices/recurring') return yield* recurringRouteEffect(request, auth)
    const area = pathname.split('/')[3]
    if (area !== 'ledger' && area !== 'invoices' && area !== 'spending')
      return yield* Effect.fail(new HttpError(404, 'Unknown Finance route.'))
    if (!read && !canManage(role, area)) return yield* Effect.fail(denied())
    if (area === 'ledger') return yield* ledgerRouteEffect(request, auth)
    if (area === 'invoices') return yield* invoicesRouteEffect(request, auth)
    return yield* spendingRouteEffect(request, auth)
  })

export function financeEffect(request: Request): Effect.Effect<Response, RequestError, Bindings | Session> {
  return Effect.gen(function* () {
    const auth = yield* Session
    return yield* financeRouteEffect(request, auth).pipe(Effect.provide(layers))
  })
}

export const financeRole = (member: Member) =>
  Effect.flatMap(FinanceService, (finance) => finance.roleFor(member)).pipe(
    Effect.provide(FinanceService.layer),
  )

export const financeSummary = (args: { from?: unknown; to?: unknown }) =>
  financeSummaryEffect(args).pipe(Effect.provide(layers))
