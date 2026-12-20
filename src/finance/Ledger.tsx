import { useEffect, useState, type FormEvent } from 'react'
import { Effect } from 'effect'
import { BookOpen, Download, Plus, RotateCcw, X } from 'lucide-react'
import { http, run } from '../client'
import {
  LedgerAccountCreated,
  LedgerAccounts,
  LedgerJournal,
  LedgerSaved,
  LedgerStatement,
  type LedgerEntry,
} from '../contracts'
import { Modal } from '../ui'
import { openingExample, readOpeningBalances } from './opening-balances'
import './ledger.css'

type Statement = LedgerStatement
type Account = Pick<Statement['accounts'][number], 'code' | 'name' | 'type'>
type Entry = LedgerEntry
type Journal = LedgerJournal
type Props = { mode: 'journal' | 'reports'; canWrite: boolean; revision: number; onChange: () => void }
const base = 'finance/ledger/'
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const money = (n: number) => usd.format(n === 0 ? 0 : n / 100)
const today = () => new Date().toISOString().slice(0, 10)

function csv(name: string, rows: (number | string)[][]) {
  const text = rows
    .map((row) =>
      row
        .map((value) => {
          if (typeof value === 'number') return (value / 100).toFixed(2)
          const safe = /^\s*[=+@\-\t\r\n]/.test(value) ? "'" + value : value
          return '"' + safe.replaceAll('"', '""') + '"'
        })
        .join(','),
    )
    .join('\r\n')
  const url = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.download = name + '.csv'
  link.href = url
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1500)
}

function statements(s: Statement) {
  type Row = [string, number, boolean?]
  const group = (type: Account['type']): Row[] =>
    s.accounts
      .filter((a) => a.type === type)
      .map((a) => [a.name, type === 'income' || type === 'expense' ? a.movement : a.balance])
  const sheets: { title: string; rows: Row[] }[] = [
    {
      title: 'Profit & loss',
      rows: [
        ...group('income'),
        ['Total income', s.income, true],
        ...group('expense'),
        ['Total expenses', s.expenses, true],
        ['Net profit', s.profit, true],
      ],
    },
    {
      title: 'Cash movement',
      rows: [
        ['Opening cash', s.openingCash],
        ['Cash in', s.cashIn],
        ['Cash out', -s.cashOut],
        ['Net change', s.cashIn - s.cashOut, true],
        ['Closing cash', s.cash, true],
      ],
    },
    {
      title: 'Balance sheet',
      rows: [
        ...group('asset'),
        ['Total assets', s.assets, true],
        ...group('liability'),
        ['Total liabilities', s.liabilities, true],
        ...group('equity'),
        ['Accumulated earnings', s.earnings],
        ['Total equity', s.equity, true],
        ['Liabilities + equity', s.liabilities + s.equity, true],
      ],
    },
  ]
  return sheets
}

function Reports({ data }: { data: Statement }) {
  const sheets = statements(data)
  const start = data.from === '1000-01-01' ? '' : data.from
  const exportReports = () =>
    csv('financial-reports-' + (start || 'opening') + '-to-' + data.to, [
      ['Statement', 'Account or total', 'USD', 'From', 'Through'],
      ...sheets.flatMap((sheet) =>
        sheet.rows.map(([label, value]) => [
          sheet.title,
          label,
          value,
          sheet.title === 'Balance sheet' ? '' : start,
          data.to,
        ]),
      ),
      [],
      ['Code', 'Account', 'Type', 'Debits (USD)', 'Credits (USD)', 'Closing balance (USD)'],
      ...data.accounts.map((a) => [a.code, a.name, a.type, a.debit, a.credit, a.balance]),
    ])
  return (
    <>
      <div className="lg-bar">
        <p className="lg-note">
          Posted entries in USD. Balances include earlier activity. Cash movement uses account 1000.
        </p>
        <button className="btn" onClick={exportReports}>
          <Download />
          Export reports CSV
        </button>
      </div>
      <div className="lg-sheets">
        {sheets.map((sheet) => (
          <section className="card inset" key={sheet.title}>
            <h2>{sheet.title}</h2>
            <p className="lg-note">
              {sheet.title === 'Balance sheet'
                ? 'As of ' + data.to
                : start
                  ? start + ' – ' + data.to
                  : 'Through ' + data.to}
            </p>
            <dl>
              {sheet.rows.map(([label, value, strong], i) => (
                <div key={i} className={strong ? 'lg-total' : ''}>
                  <dt>{label}</dt>
                  <dd>{money(value)}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <section className="card table-card">
        <div className="inset">
          <h2>Account activity</h2>
          <p className="lg-note">
            Debits and credits for the period, with each account’s closing balance in its normal sign.
          </p>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Code</th>
                <th>Account</th>
                <th>Type</th>
                <th>Debits</th>
                <th>Credits</th>
                <th>Closing balance</th>
              </tr>
            </thead>
            <tbody>
              {data.accounts.map((a) => (
                <tr key={a.code}>
                  <td>{a.code}</td>
                  <td>{a.name}</td>
                  <td>{a.type}</td>
                  <td>{money(a.debit)}</td>
                  <td>{money(a.credit)}</td>
                  <td>{money(a.balance)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  )
}

function OpeningImport({
  accounts,
  close,
  done,
}: {
  accounts: Account[]
  close: () => void
  done: (date: string, replayed: boolean) => void
}) {
  const [date, setDate] = useState(today)
  const [requestId] = useState(() => crypto.randomUUID())
  const [preview, show] = useState<ReturnType<typeof readOpeningBalances>>()
  const [confirmed, review] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, warn] = useState('')
  const balanced = Boolean(preview && preview.debit === preview.credit)
  async function read(file?: File) {
    review(false)
    show(undefined)
    warn('')
    if (!file) return
    setBusy(true)
    try {
      if (file.size > 65536) throw new Error('Use a balances CSV of 64 KB or less.')
      show(readOpeningBalances(await file.text(), accounts))
    } catch (err) {
      warn((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy || !preview || !balanced || !confirmed || !date) return
    setBusy(true)
    warn('')
    try {
      const { replayed } = await run(
        http.post(LedgerSaved, base + 'opening', {
          requestId,
          date,
          confirmed,
          lines: preview.lines.map(({ account, cents }) => ({ account, cents })),
        }),
      )
      done(date, Boolean(replayed))
    } catch (err) {
      warn((err as Error).message)
      setBusy(false)
    }
  }
  return (
    <Modal
      title="Import opening balances"
      wide
      onClose={() => {
        if (!busy) close()
      }}
    >
      <form className="stack lg-editor" onSubmit={submit}>
        <p>
          Post one journal entry for 2–200 existing accounts. Use each account code once. Enter a debit or
          credit in USD and leave the other column blank or zero.
        </p>
        <div className="lg-bar">
          <button
            type="button"
            className="btn small"
            onClick={() => csv('opening-balances-example', openingExample)}
          >
            <Download />
            Download example CSV
          </button>
          <span className="lg-note">Code, Debit, Credit · 64 KB maximum</span>
        </div>
        <div className="form-grid">
          <label className="field">
            Balances CSV
            <input
              disabled={busy}
              required
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => void read(e.target.files?.[0])}
            />
          </label>
          <label className="field">
            Opening date
            <input
              type="date"
              required
              min="1000-01-01"
              max="9999-12-31"
              value={date}
              disabled={busy}
              onChange={(e) => {
                setDate(e.target.value)
                review(false)
              }}
            />
          </label>
        </div>
        {preview && (
          <>
            <div className="card table-wrap lg-preview">
              <table aria-label="Opening balance preview">
                <thead>
                  <tr>
                    <th>Account</th>
                    <th>Debit</th>
                    <th>Credit</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.lines.map((line) => (
                    <tr key={line.account}>
                      <td>
                        {line.account} · {line.name}
                      </td>
                      <td>{line.cents > 0 ? money(line.cents) : '—'}</td>
                      <td>{line.cents < 0 ? money(-line.cents) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="lg-bar" role="status">
              <b>
                {preview.lines.length} accounts · {date}
              </b>
              <span>Debits {money(preview.debit)}</span>
              <span>Credits {money(preview.credit)}</span>
            </div>
            {balanced ? (
              <span className="lg-good">Balanced</span>
            ) : (
              <div role="alert">
                Debits and credits differ by {money(Math.abs(preview.debit - preview.credit))}. Correct the
                CSV and select it again.
              </div>
            )}
          </>
        )}
        <p className="lg-note">
          This adds to existing ledger balances. It does not create invoices or transactions in your bank.
          Reverse the original entry before replacing an import.
        </p>
        {error && <p role="alert">{error}</p>}
        <label className="check">
          <input
            type="checkbox"
            required
            disabled={busy || !balanced || !date}
            checked={confirmed}
            onChange={(e) => review(e.target.checked)}
          />{' '}
          I reviewed these balances and the opening date.
        </label>
        <div className="lg-bar lg-end">
          <button type="button" className="btn" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={busy || !balanced || !confirmed || !date}>
            Post opening balances
          </button>
        </div>
      </form>
    </Modal>
  )
}

function cents(value: string) {
  if (!value) return 0
  if (!/^(?:\d{1,12}|\d{0,12}\.\d\d?)$/.test(value)) return NaN
  const [whole, decimal = ''] = value.split('.')
  return Number(whole) * 100 + Number(decimal.padEnd(2, '0'))
}
const blank = () => ({ account: '', debit: '', credit: '' })
type Editor = 'account' | 'manual' | Entry
function LedgerEditor({
  edit,
  accounts,
  close,
  done,
}: {
  edit: Editor
  accounts: Account[]
  close: () => void
  done: () => void
}) {
  const [lines, set] = useState([blank(), blank()])
  const [requestId] = useState(() => crypto.randomUUID())
  const [error, warn] = useState('')
  const [saving, save] = useState(false)
  const reversal = typeof edit === 'object' ? edit : null
  const action = edit === 'manual' ? 'Post entry' : reversal ? 'Reverse entry' : 'Add account'
  const debit = lines.reduce((s, l) => s + cents(l.debit), 0)
  const credit = lines.reduce((s, l) => s + cents(l.credit), 0)
  const balanced =
    debit === credit &&
    debit > 0 &&
    lines.every((l) => l.account && cents(l.debit) > 0 !== cents(l.credit) > 0) &&
    new Set(lines.map((l) => l.account)).size >= 2
  function update(i: number, patch: Partial<ReturnType<typeof blank>>) {
    set(lines.map((l, j) => (i === j ? { ...l, ...patch } : l)))
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (saving || (edit === 'manual' && !balanced)) return
    const input = Object.fromEntries(new FormData(e.currentTarget))
    save(true)
    warn('')
    try {
      if (edit === 'account')
        await run(http.post(LedgerAccountCreated, base + 'accounts', input))
      else if (reversal)
        await run(http.post(LedgerSaved, base + 'reverse', { ...input, id: reversal.id, requestId }))
      else
        await run(
          http.post(LedgerSaved, base + 'journal', {
            ...input,
            requestId,
            lines: lines.map((l) => ({
              account: l.account,
              cents: cents(l.debit) - cents(l.credit),
            })),
          }),
        )
      done()
    } catch (err) {
      warn((err as Error).message)
      save(false)
    }
  }
  return (
    <Modal
      title={edit === 'manual' ? 'New journal entry' : action}
      wide={edit === 'manual'}
      onClose={() => {
        if (!saving) close()
      }}
    >
      <form className="stack lg-editor" onSubmit={submit}>
        {edit === 'account' ? (
          <>
            <label className="field">
              Account code
              <input
                name="code"
                required
                inputMode="numeric"
                pattern="[0-9]{4,8}"
                placeholder="4 to 8 digits"
              />
            </label>
            <label className="field">
              Account name
              <input name="name" required maxLength={80} />
            </label>
            <label className="field">
              Account type
              <select name="type" required defaultValue="">
                <option value="">Choose type</option>
                {['asset', 'liability', 'equity', 'income', 'expense'].map((t) => (
                  <option key={t} value={t}>
                    {t[0].toUpperCase() + t.slice(1)}
                  </option>
                ))}
              </select>
            </label>
            <p className="lg-note">
              Codes and types are permanent. Only account 1000 is used for cash reconciliation.
            </p>
          </>
        ) : (
          <>
            {reversal && (
              <p>
                Reverse “{reversal.memo}” from {reversal.date} by posting the opposite lines. The original
                stays in the journal.
              </p>
            )}
            <label className="field">
              Posting date
              <input
                type="date"
                name="date"
                required
                min={reversal?.date}
                defaultValue={reversal && reversal.date > today() ? reversal.date : today()}
              />
            </label>
            <label className="field">
              {reversal ? 'Reason for reversal' : 'Memo'}
              <input name="memo" maxLength={500} required />
            </label>
            {!reversal && (
              <>
                {lines.map((line, i) => (
                  <div key={i} className="lg-line">
                    <label className="field">
                      Account {i + 1}
                      <select
                        required
                        value={line.account}
                        onChange={(e) => update(i, { account: e.target.value })}
                      >
                        <option value="">Choose account</option>
                        {accounts.map((a) => (
                          <option key={a.code} value={a.code}>
                            {a.code} · {a.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      Debit (USD)
                      <input
                        inputMode="decimal"
                        placeholder="0.00"
                        value={line.debit}
                        onChange={(e) => update(i, { debit: e.target.value, credit: '' })}
                      />
                    </label>
                    <label className="field">
                      Credit (USD)
                      <input
                        inputMode="decimal"
                        placeholder="0.00"
                        value={line.credit}
                        onChange={(e) => update(i, { credit: e.target.value, debit: '' })}
                      />
                    </label>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={'Remove line ' + (i + 1)}
                      disabled={lines.length <= 2}
                      onClick={() => set(lines.filter((_, j) => j !== i))}
                    >
                      <X />
                    </button>
                  </div>
                ))}
                <div className="lg-bar">
                  <button
                    type="button"
                    className="btn small"
                    disabled={lines.length >= 50}
                    onClick={() => set([...lines, blank()])}
                  >
                    <Plus />
                    Add line
                  </button>
                  <span role="status" className={balanced ? 'lg-good' : 'lg-note'}>
                    {!Number.isFinite(debit + credit)
                      ? 'Enter dollars with up to two decimal places.'
                      : balanced
                        ? 'Balanced · ' + money(debit)
                        : debit === credit
                          ? 'Choose at least two accounts and enter one amount per line.'
                          : 'Difference · ' + money(Math.abs(debit - credit))}
                  </span>
                </div>
                <p className="lg-note">
                  Manual entries only change the books. For customer balances, use Invoices. Correct posted
                  entries with a reversal.
                </p>
              </>
            )}
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="lg-bar lg-end">
          <button type="button" className="btn" disabled={saving} onClick={close}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={saving || (edit === 'manual' && !balanced)}>
            {saving ? 'Saving…' : action}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export default function Ledger({ mode, canWrite, revision, onChange }: Props) {
  const report = mode === 'reports'
  const [from, start] = useState(report ? today().slice(0, 4) + '-01-01' : '')
  const [to, end] = useState(report ? today() : '')
  const [offset, page] = useState(0)
  const [account, filter] = useState('')
  const [status, setStatus] = useState<{
    summary?: Statement
    accounts?: Account[]
    journal?: Journal
    error?: string
  }>({})
  const [editor, edit] = useState<Editor | 'opening' | null>(null)
  const [notice, setNotice] = useState('')
  const [nonce, reload] = useState(0)
  useEffect(() => {
    const ctrl = new AbortController()
    const params = new URLSearchParams()
    if (from) params.set('from', from)
    if (to) params.set('to', to)
    setStatus({})
    async function refresh() {
      if (report) {
        const summary = await run(
          http.get(LedgerStatement, base + 'summary?' + params, ctrl.signal),
        )
        if (!ctrl.signal.aborted) setStatus({ summary })
      } else {
        params.set('offset', String(offset))
        params.set('account', account)
        const result = await run(
          Effect.all({
            accounts: http
              .get(LedgerAccounts, base + 'accounts', ctrl.signal)
              .pipe(Effect.map((value) => value.accounts)),
            journal: http.get(LedgerJournal, base + 'journal?' + params, ctrl.signal),
          }, { concurrency: 'unbounded' }),
        )
        if (!ctrl.signal.aborted) setStatus(result)
      }
    }
    void refresh().catch((err) => {
      if (!ctrl.signal.aborted) setStatus({ error: err.message })
    })
    return () => ctrl.abort()
  }, [from, to, report, offset, account, revision, nonce])
  const { accounts, journal, summary, error } = status
  const names = new Map(accounts?.map((a) => [a.code, a.name]))
  const [exporting, progress] = useState<number>()
  const [exportError, exportFail] = useState('')
  async function download() {
    if (!journal || exporting !== undefined) return
    progress(0)
    exportFail('')
    const params = new URLSearchParams({ account, through: String(journal.through), export: '1' })
    if (from) params.set('from', from)
    if (to) params.set('to', to)
    const entries: Entry[] = []
    try {
      let lineCount = 0
      for (;;) {
        params.set('offset', String(entries.length))
        const batch = await run(http.get(LedgerJournal, base + 'journal?' + params))
        lineCount += batch.entries.reduce((n, e) => n + e.lines.length, 0)
        if (lineCount > 25000)
          throw new Error('Select a shorter date range to export up to 25,000 journal lines at a time.')
        entries.push(...batch.entries)
        progress(entries.length)
        if (!batch.more) break
      }
      csv('journal-' + (from || 'start') + '-' + (to || 'latest'), [
        [
          'Date',
          'Entry',
          'Memo',
          'Source',
          'Author ID',
          'Recorded',
          'Reverses',
          'Reversed by',
          'Account',
          'Name',
          'Debit USD',
          'Credit USD',
        ],
        ...entries.flatMap((e) =>
          e.lines.map((l) => [
            e.date,
            e.id,
            e.memo,
            e.source,
            e.actor,
            e.created_at,
            e.reversal_of ?? '',
            e.reversed_by ?? '',
            l.account,
            names.get(l.account) ?? '',
            Math.max(l.cents, 0),
            Math.max(-l.cents, 0),
          ]),
        ),
      ])
    } catch (e) {
      exportFail((e as Error).message)
    } finally {
      progress(undefined)
    }
  }
  function done() {
    edit(null)
    page(0)
    reload((n) => n + 1)
    onChange()
  }
  return (
    <div className="lg-root stack">
      <div className="lg-bar">
        <div className="lg-bar">
          <label className="field">
            From
            <input
              type="date"
              value={from}
              onChange={(e) => {
                start(e.target.value)
                page(0)
              }}
            />
          </label>
          <label className="field">
            Through
            <input
              type="date"
              value={to}
              onChange={(e) => {
                end(e.target.value)
                page(0)
              }}
            />
          </label>
          {!report && (
            <label className="field">
              Filter by account
              <select
                value={account}
                onChange={(e) => {
                  filter(e.target.value)
                  page(0)
                }}
              >
                <option value="">All accounts</option>
                {accounts?.map((a) => (
                  <option key={a.code} value={a.code}>
                    {a.code} · {a.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            className="btn small"
            onClick={() => {
              start(today().slice(0, 7) + '-01')
              end(today())
              page(0)
            }}
          >
            This month
          </button>
          <button
            className="btn small"
            onClick={() => {
              start('')
              end(report ? today() : '')
              page(0)
              filter('')
            }}
          >
            All dates
          </button>
        </div>
        {!report && canWrite && accounts && (
          <div className="lg-bar">
            <button className="btn" onClick={() => edit('account')}>
              Add account
            </button>
            <button
              className="btn"
              onClick={() => {
                setNotice('')
                edit('opening')
              }}
            >
              Import opening balances
            </button>
            <button className="btn primary" onClick={() => edit('manual')}>
              <Plus />
              New journal entry
            </button>
          </div>
        )}
      </div>
      {notice && (
        <div className="lg-bar" role="status">
          <span className="lg-good">{notice}</span>
          <button className="link" onClick={() => setNotice('')}>
            Dismiss
          </button>
        </div>
      )}
      {error ? (
        <div role="alert">
          {error}{' '}
          <button className="link" onClick={() => reload((n) => n + 1)}>
            Retry
          </button>
        </div>
      ) : report ? (
        summary ? (
          <Reports data={summary} />
        ) : (
          <p role="status">Loading reports…</p>
        )
      ) : accounts && journal ? (
        <>
          <details className="card lg-chart">
            <summary>Chart of accounts · {accounts.length}</summary>
            <div className="lg-accounts">
              {accounts.map((a) => (
                <button
                  key={a.code}
                  onClick={() => {
                    filter(a.code)
                    page(0)
                  }}
                >
                  <span>
                    {a.code} · {a.name}
                  </span>
                  <small>{a.type}</small>
                </button>
              ))}
            </div>
          </details>
          <div className="lg-bar">
            <h2>General journal</h2>
            <button
              className="btn small"
              disabled={!journal.entries.length || exporting !== undefined}
              onClick={download}
            >
              <Download />
              {exporting !== undefined ? 'Exporting ' + exporting + ' entries…' : 'Export filtered CSV'}
            </button>
          </div>
          {exportError && <p role="alert">{exportError}</p>}
          <div className="card">
            {!journal.entries.length && (
              <div className="empty">
                <BookOpen />
                No entries for these filters.
              </div>
            )}
            {journal.entries.map((entry) => (
              <details key={entry.id} className="lg-entry">
                <summary>
                  <span>
                    {entry.date} · {entry.source}
                    {entry.reversed_by ? ' · reversed' : ''}
                  </span>
                  <strong>{entry.memo}</strong>
                  <b>{money(entry.lines.reduce((total, line) => total + Math.max(0, line.cents), 0))}</b>
                </summary>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Account</th>
                        <th>Debit</th>
                        <th>Credit</th>
                      </tr>
                    </thead>
                    <tbody>
                      {entry.lines.map((line, i) => (
                        <tr key={i}>
                          <td>
                            {line.account} · {names.get(line.account)}
                          </td>
                          <td>{line.cents > 0 ? money(line.cents) : '—'}</td>
                          <td>{line.cents < 0 ? money(-line.cents) : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="lg-bar lg-audit">
                  <p className="lg-note">
                    Entry {entry.id} · Recorded by {entry.actor} on{' '}
                    {new Date(entry.created_at).toLocaleString()}
                    {entry.reversal_of ? ' · Reverses ' + entry.reversal_of : ''}
                    {entry.reversed_by ? ' · Reversed by ' + entry.reversed_by : ''}
                  </p>
                  {canWrite && ['manual', 'opening'].includes(entry.source) && !entry.reversed_by && (
                    <button className="btn small" onClick={() => edit(entry)}>
                      <RotateCcw />
                      Reverse entry
                    </button>
                  )}
                </div>
              </details>
            ))}
          </div>
          {(offset > 0 || journal.more) && (
            <div className="lg-bar">
              <button className="btn" disabled={!offset} onClick={() => page(offset - 25)}>
                Previous
              </button>
              <span>Page {offset / 25 + 1}</span>
              <button className="btn" disabled={!journal.more} onClick={() => page(offset + 25)}>
                Next
              </button>
            </div>
          )}
        </>
      ) : (
        <p role="status">Loading journal…</p>
      )}
      {canWrite && editor === 'opening' && accounts && (
        <OpeningImport
          accounts={accounts}
          close={() => edit(null)}
          done={(date, replayed) => {
            start(date)
            end(date)
            filter('')
            setNotice(
              replayed
                ? 'These opening balances were already posted. No duplicate was created.'
                : 'Opening balances posted for ' + date + '.',
            )
            done()
          }}
        />
      )}
      {canWrite && editor && editor !== 'opening' && accounts && (
        <LedgerEditor edit={editor} accounts={accounts} close={() => edit(null)} done={done} />
      )}
    </div>
  )
}
