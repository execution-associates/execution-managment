import { lazy, Suspense, useEffect, useState } from 'react'
import {
  ArrowUpRight,
  BookOpen,
  ChartNoAxesCombined,
  CircleDollarSign,
  FileText,
  Landmark,
  LayoutGrid,
  ReceiptText,
  RefreshCw,
  UsersRound,
  ArrowRight,
} from 'lucide-react'
import type { PageProps } from '../model'
import { api, PageHeader, CopyButton } from '../ui'
import { Payments } from '../Settings'
import { roles, canManage, financeEligible, type FinanceRole } from './access'
import type { FinanceControl } from './useFinance'
import './finance.css'

const Ledger = lazy(() => import('./Ledger'))
const Invoices = lazy(() => import('./Invoices'))
const Spending = lazy(() => import('./Spending'))
const tabs = {
  home: ['Overview', LayoutGrid],
  invoices: ['Invoices', FileText],
  payments: ['Payments', CircleDollarSign],
  expenses: ['Expenses', ReceiptText],
  banking: ['Banking', Landmark],
  journal: ['Journal', BookOpen],
  reports: ['Reports', ChartNoAxesCombined],
  access: ['Access', UsersRound],
} as const
type Tab = keyof typeof tabs
type Summary = {
  started: boolean
  books: {
    from: string
    to: string
    income: number
    expenses: number
    profit: number
    cash: number
    cashIn: number
    cashOut: number
    receivables: number
  }
  invoices: {
    outstanding: number
    overdue: number
    overdueCount: number
    openCount: number
    drafts: number
    dueSoon: number
    aging: Record<string, number>
  }
  banking: { unmatchedCount: number; matchedCount: number; expenseCount: number }
}
const usd = (v: number) => (v / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
const prompt =
  'Use my personal CRM MCP finance_summary tool for this month and the prior month. If it is unavailable, explain how an admin can grant it. Show cash movement, income and expenses, then flag overdue invoices and unmatched bank records. Treat invoice and bank totals as current only. All amounts are USD cents. Explain what you cannot tell from the data. Do not infer missing records, send messages or make changes.'
function Overview({
  visit,
  revision,
  role,
}: {
  visit: (tab: Tab) => void
  revision: number
  role: FinanceRole
}) {
  const [range, period] = useState('month')
  const [data, set] = useState<Summary>()
  const [error, fail] = useState('')
  const today = new Date().toISOString().slice(0, 10)
  const from =
    range === 'month' ? today.slice(0, 7) + '-01' : range === 'year' ? today.slice(0, 4) + '-01-01' : ''
  useEffect(() => {
    const cancel = new AbortController()
    set(undefined)
    fail('')
    void api<Summary>(
      'finance/summary?to=' + today + (from ? '&from=' + from : ''),
      undefined,
      'GET',
      cancel.signal,
    )
      .then((v) => {
        if (!cancel.signal.aborted) set(v)
      })
      .catch((e) => {
        if (!cancel.signal.aborted) fail(e.message)
      })
    return () => cancel.abort()
  }, [revision, from, today])
  if (error) return <p role="alert">{error}</p>
  if (!data) return <p role="status">Loading balances…</p>
  const { books: b, invoices: i, banking: k } = data
  const aging = [
    ['Current', i.aging.current],
    ['1–30 days', i.aging.days1to30],
    ['31–60 days', i.aging.days31to60],
    ['61–90 days', i.aging.days61to90],
    ['91+ days', i.aging.days91plus],
  ] as const
  const metrics = [
    ['Book cash', usd(b.cash), 'Ending balance', 'banking'],
    ['Income', usd(b.income), 'Earned in period', 'reports'],
    ['Expenses', usd(b.expenses), 'Posted in period', 'expenses'],
    ['Net income', usd(b.profit), 'Income less expenses', 'reports'],
  ] as const
  const actions = [
    ['Draft invoices', i.drafts, 'invoices'],
    ['Due within 7 days', usd(i.dueSoon), 'invoices'],
    ['Overdue', usd(i.overdue), 'invoices'],
    ['Unmatched bank rows', k.unmatchedCount, 'banking'],
  ] as const
  return (
    <div className="stack fin-summary">
      {!data.started && role !== 'read' && (
        <article className="card inset stack">
          <h2>Start your books</h2>
          <p>
            Use invoices and expenses as you go, or bring over an opening balance from your previous system.
            Your existing checkouts won’t be posted automatically.
          </p>
          <div className="actions">
            {canManage(role, 'invoices') && (
              <button className="btn primary" onClick={() => visit('invoices')}>
                Start with an invoice
              </button>
            )}
            {canManage(role, 'ledger') && (
              <button className="btn" onClick={() => visit('journal')}>
                Bring over balances
              </button>
            )}
            {canManage(role, 'spending') && (
              <button className="btn" onClick={() => visit('banking')}>
                Bring a bank statement
              </button>
            )}
          </div>
        </article>
      )}
      <div className="fin-row">
        <h2>On the books</h2>
        <select aria-label="Finance period" value={range} onChange={(e) => period(e.target.value)}>
          <option value="month">Month to date</option>
          <option value="year">Year to date</option>
          <option value="all">All time</option>
        </select>
      </div>
      <div className="fin-stats">
        {metrics.map(([label, value, help, tab]) => (
          <button key={label} onClick={() => visit(tab)}>
            <span>
              {label} <ArrowUpRight size={16} />
            </span>
            <strong>{value}</strong>
            <small>{help}</small>
          </button>
        ))}
      </div>
      <div className="fin-pair">
        <article className="card inset stack">
          <div className="fin-row">
            <h2>Cash movement</h2>
            <button className="btn small" onClick={() => visit('reports')}>
              View reports
            </button>
          </div>
          <strong className="fin-figure">{usd(b.cashIn - b.cashOut)}</strong>
          {(
            [
              ['Cash in', b.cashIn],
              ['Cash out', b.cashOut],
            ] as const
          ).map(([name, n]) => (
            <div key={name}>
              <div className="fin-row">
                <span>{name}</span>
                <b>{usd(n)}</b>
              </div>
              <div className="fin-meter">
                <div
                  style={{
                    width: (100 * n) / Math.max(b.cashIn, b.cashOut, 1) + '%',
                    background: name === 'Cash in' ? 'var(--success)' : 'var(--gold)',
                  }}
                />
              </div>
            </div>
          ))}
          <p>
            Through {today} UTC. Only recorded ledger entries count. Match paid checkouts to invoices before
            relying on these totals.
          </p>
        </article>
        <article className="card inset stack">
          <div className="fin-row">
            <h2>Today’s checklist</h2>
            <span className="fin-caption">Live balances</span>
          </div>
          <div className="fin-actions">
            {actions.map(([title, value, tab]) => (
              <button key={title} onClick={() => visit(tab)}>
                <span>{title}</span>
                <b>{value}</b>
                <ArrowRight size={16} />
              </button>
            ))}
          </div>
        </article>
      </div>
      <article className="card inset stack">
        <div className="fin-row">
          <h2>Outstanding invoices</h2>
          <b>
            {usd(i.outstanding)} · {i.openCount} open
          </b>
        </div>
        <div className="fin-aging">
          {aging.map(([label, n]) => (
            <div key={label}>
              <small>{label}</small>
              <strong>{usd(n)}</strong>
            </div>
          ))}
        </div>
        {b.receivables !== i.outstanding && (
          <p role="status">
            The receivables account differs from open invoices by {usd(b.receivables - i.outstanding)}. Check
            opening balances and manual journal entries.
          </p>
        )}
      </article>
      <div className="card inset stack">
        <details>
          <summary>Moving from another accounting system?</summary>
          <p>
            Pick one cutover date and keep a backup. Use Journal → Import opening balances to preview your
            trial balance CSV. Decide whether to bring over individual unpaid invoices or carry a single
            receivables balance. Counting both would overstate what customers owe. Import statements under
            Banking and reconcile before switching.
          </p>
          <a
            className="link"
            href="https://github.com/execution-associates/execution-managment/blob/main/docs/finance.md"
            target="_blank"
            rel="noreferrer"
          >
            Read the migration guide ↗
          </a>
        </details>
        <details>
          <summary>Review totals with your AI</summary>
          <p>
            In Team → MCP access, grant Finance totals to an assistant using a personal key. It can see
            summaries only. This prompt contains no business data.
          </p>
          <p>{prompt}</p>
          <CopyButton value={prompt} label="Copy finance review prompt" />
        </details>
      </div>
    </div>
  )
}
function Access({ control, data }: { control: FinanceControl; data: PageProps['data'] }) {
  const [error, fail] = useState(''),
    [busy, working] = useState(false)
  const grants = control.data?.grants ?? {}
  const members = data.members.filter(
    (m) => m.role !== 'admin' && (financeEligible(m) || Object.hasOwn(grants, m.id)),
  )
  const label = (id: string) => data.members.find((m) => m.id === id)?.name ?? 'Former member'
  async function change(memberId: string, role: FinanceRole | 'none') {
    working(true)
    fail('')
    try {
      await control.update({ action: 'grant', memberId, role })
    } catch (e) {
      fail((e as Error).message)
    } finally {
      working(false)
    }
  }
  return (
    <div className="stack fin-summary">
      <section className="card inset stack">
        <h2>Finance access</h2>
        <p>
          Admins have full access. Every Finance role can view all books, bank descriptions, invoices and
          receipts. Choose who can also change records. Full bookkeeping includes journal entries and account
          setup.
        </p>
        <p>
          Only active teammates with both Contacts and Payments are eligible. Manage those permissions in
          Team. Personal AI access to totals requires a separate grant in Team → MCP access.
        </p>
        {error && <p role="alert">{error}</p>}
        {members.length === 0 && <p>No eligible teammates yet.</p>}
        {members.map((m) => (
          <label className="fin-row" key={m.id}>
            <span>
              {m.name} {!financeEligible(m) && ' · inactive access'}
            </span>
            <select
              value={grants[m.id] ?? 'none'}
              disabled={busy}
              onChange={(e) => void change(m.id, e.target.value as FinanceRole | 'none')}
            >
              <option value="none">No access</option>
              {Object.entries(roles).map(([value, title]) => (
                <option key={value} value={value} disabled={!financeEligible(m)}>
                  {title}
                </option>
              ))}
            </select>
          </label>
        ))}
      </section>
      <section className="card inset stack">
        <h2>Recent permission changes</h2>
        {control.data?.history?.map((row) => (
          <div key={row.changed_at} className="fin-row">
            <span>
              {label(row.actor)} ·{' '}
              {row.subject
                ? label(row.subject) + ' → ' + (roles[row.action as FinanceRole] ?? 'No access')
                : row.action === 'enable'
                  ? 'Enabled Finance'
                  : 'Disabled Finance'}
            </span>
            <small>{new Date(row.changed_at).toLocaleString()}</small>
          </div>
        ))}
        <p>To turn off Finance, open Create → Module marketplace → Finance. Records are preserved.</p>
      </section>
    </div>
  )
}
export default function Finance({
  control,
  openId,
  ...props
}: PageProps & { control: FinanceControl; openId?: string }) {
  const requested = openId?.startsWith('finance:') ? openId.slice(8) : openId ? 'payments' : 'home'
  const admin = props.me.role === 'admin'
  const [tab, visit] = useState<Tab>(
    requested && Object.hasOwn(tabs, requested) && (requested !== 'access' || admin)
      ? (requested as Tab)
      : 'home',
  )
  const [revision, bump] = useState(0)
  const onChange = () => bump((n) => n + 1)
  const role = control.data?.role
  if (!role) return null
  const shared = { revision, onChange }
  return (
    <div className="fin-shell stack">
      <div className="fin-header">
        <PageHeader
          title="Finance"
          description={'USD · ' + (admin ? 'Administrator' : roles[role])}
          actions={
            <button
              className="btn small"
              onClick={() => {
                void control.reload()
                onChange()
              }}
            >
              <RefreshCw size={15} />
              Refresh books
            </button>
          }
        />
        <nav className="fin-nav" aria-label="Finance sections">
          {(Object.keys(tabs) as Tab[]).map((t) => {
            const [label, Icon] = tabs[t]
            return t === 'access' && !admin ? null : (
              <button key={t} onClick={() => visit(t)} aria-current={t === tab ? 'page' : undefined}>
                <Icon size={16} />
                {label}
              </button>
            )
          })}
        </nav>
      </div>
      <Suspense fallback={<p role="status">Opening {tabs[tab][0]}…</p>}>
        {tab === 'home' && <Overview visit={visit} revision={revision} role={role} />}
        {tab === 'access' && admin && <Access control={control} data={props.data} />}
        {tab === 'payments' && (
          <Payments {...props} openId={openId?.startsWith('finance:') ? undefined : openId} />
        )}
        {tab === 'invoices' && <Invoices {...props} {...shared} canWrite={canManage(role, 'invoices')} />}
        {(tab === 'expenses' || tab === 'banking') && (
          <Spending key={tab} {...props} {...shared} mode={tab} canWrite={canManage(role, 'spending')} />
        )}
        {(tab === 'journal' || tab === 'reports') && (
          <Ledger key={tab} {...shared} mode={tab} canWrite={canManage(role, 'ledger')} />
        )}
      </Suspense>
    </div>
  )
}
