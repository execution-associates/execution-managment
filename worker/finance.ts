import { recurringRoute } from './recurring'
import {
  canManage,
  financeEligible,
  roles,
  type FinanceRole,
  type FinanceStatus,
} from '../src/finance/access'
import type { Member } from '../src/model'
import type { AuthContext, Env } from './platform'
import { HttpError, json, readJsonObject, requireSameOrigin } from './http'
import { ledgerRoute, ledgerSummary } from './ledger'
import { invoicesRoute, invoiceSummary } from './invoices'
import { spendingRoute, spendingSummary } from './spending'

type Policy = { version: number; enabled: number; grants: string }
async function policy(env: Env) {
  const row = await env.DB.prepare(
    'SELECT version, enabled, grants FROM finance_settings WHERE id=1',
  ).first<Policy>()
  if (!row) throw new HttpError(503, 'Apply the Finance migrations to get started.')
  return { ...row, grants: JSON.parse(row.grants) as Record<string, FinanceRole> }
}
function roleFor(member: Member, settings: Awaited<ReturnType<typeof policy>>): FinanceRole | null {
  if (!settings.enabled || !financeEligible(member)) return null
  if (member.role === 'admin') return 'books'
  const role = settings.grants[member.id]
  return Object.hasOwn(settings.grants, member.id) && Object.hasOwn(roles, role) ? role : null
}
export async function financeRole(env: Env, member: Member) {
  return roleFor(member, await policy(env))
}
const denied = () => new HttpError(403, 'Finance is off or you do not have access to this action.')
async function status(env: Env, member: Member) {
  const p = await policy(env)
  const result: FinanceStatus = { role: roleFor(member, p) }
  if (member.role === 'admin' && member.active) {
    result.version = p.version
    result.grants = p.grants
    if (p.enabled)
      result.history = (
        await env.DB.prepare(
          'SELECT actor,action,subject,changed_at FROM finance_access_log ORDER BY version DESC LIMIT 12',
        ).all<NonNullable<FinanceStatus['history']>[number]>()
      ).results
  }
  return json(result)
}
async function configure(request: Request, env: Env, auth: AuthContext) {
  const { member, state } = auth
  if (!member.active || member.role !== 'admin') throw denied()
  const body = await readJsonObject(request, 2048)
  const p = await policy(env)
  const stale = () => new HttpError(409, 'Finance settings changed. Refresh and try again.')
  if (body.version !== p.version) throw stale()
  let enabled = p.enabled,
    subject: string | null = null,
    action: string
  const grants = new Map(Object.entries(p.grants))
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
        throw new HttpError(400, 'Choose an active teammate with Contacts and Payments access.')
      grants.set(subject, action as FinanceRole)
    }
  } else throw new HttpError(400, 'Choose a valid Finance action.')
  const id = crypto.randomUUID()
  const [changed] = await env.DB.batch([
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
  ])
  if (changed.meta.changes !== 1) throw stale()
  return status(env, member)
}
function date(v: unknown) {
  if (v === undefined || v === null) return undefined
  if (
    typeof v !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(v) ||
    !Number.isFinite(Date.parse(v)) ||
    new Date(v).toISOString().slice(0, 10) !== v
  )
    throw new HttpError(400, 'Use a calendar date in YYYY-MM-DD format.')
  return v
}
export async function financeSummary(env: Env, args: { from?: unknown; to?: unknown }) {
  const from = date(args.from),
    to = date(args.to)
  if (from && to && from > to) throw new HttpError(400, 'Choose a start date on or before the end date.')
  const [books, invoices, banking, started] = await Promise.all([
    ledgerSummary(env, from, to),
    invoiceSummary(env),
    spendingSummary(env),
    env.DB.prepare('SELECT EXISTS(SELECT 1 FROM ledger_entries) AS posted').first<number>('posted'),
  ])
  const { accounts: _privateAccounts, ...totals } = books
  return {
    started: Boolean(started),
    currency: 'USD',
    unit: 'cents',
    books: totals,
    invoices,
    banking,
    asOf: new Date().toISOString(),
  }
}
export async function financeRoute(request: Request, env: Env, auth: AuthContext) {
  requireSameOrigin(request)
  const { pathname, searchParams } = new URL(request.url)
  const read = request.method === 'GET'
  if (pathname === '/api/finance/status') {
    if (read) return status(env, auth.member)
    if (request.method === 'POST') return configure(request, env, auth)
    throw new HttpError(405, 'Use GET or POST.')
  }
  const role = await financeRole(env, auth.member)
  if (!role) throw denied()
  if (pathname === '/api/finance/summary' && read)
    return json(await financeSummary(env, { from: searchParams.get('from'), to: searchParams.get('to') }))
  if (pathname === '/api/finance/invoices/recurring') return recurringRoute(request, env, auth)
  const routes = { ledger: ledgerRoute, invoices: invoicesRoute, spending: spendingRoute }
  const area = pathname.split('/')[3] as keyof typeof routes
  if (!Object.hasOwn(routes, area)) throw new HttpError(404, 'Unknown Finance route.')
  if (!read && !canManage(role, area)) throw denied()
  return routes[area](request, env, auth)
}
