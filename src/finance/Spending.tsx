import { useEffect, useState, type FormEvent } from 'react'
import { ArrowLeft, ArrowRight, CheckCircle2, FileDown, Landmark, Receipt, Upload } from 'lucide-react'
import type { PageProps } from '../model'
import { api, dayKey, Modal, sessionFetch } from '../ui'
import { bankCsv, usdCents, type BankInput } from './bank-csv'
import './spending.css'

type Props = PageProps & {
  mode: 'expenses' | 'banking'
  canWrite: boolean
  revision: number
  onChange: () => void
}
type Row = {
  id: string
  date: string
  cents: number
  vendor?: string
  category?: string
  projectId?: string
  memo?: string
  receipt?: number
  reason?: string
  reversedOn?: string
  account?: string
  description?: string
  reference?: string
  eventId?: string
  entryId?: string
  posted?: string
}
type List<T> = { rows: T[]; more: boolean }
type Candidate = { id: string; date: string; source: string; memo: string }
type Account = { name: string; type: string; code: string }
type Action = { kind: 'expense' | 'import' } | { kind: 'reverse' | 'match' | 'unmatch'; row: Row }
type Preview = { account: string; rows: BankInput[]; accepted: Set<number> }
const path = 'finance/spending/'
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const money = (cents: number) => usd.format(cents / 100)
const message = (e: unknown) => (e instanceof Error ? e.message : 'Unable to load these records.')
const today = () => dayKey(new Date())
const titles = {
  expense: 'Record expense',
  import: 'Import bank statement',
  match: 'Match transaction',
  unmatch: 'Unmatch transaction',
  reverse: 'Reverse expense',
}

function Pages({ offset, more, change }: { offset: number; more: boolean; change: (n: number) => void }) {
  if (!offset && !more) return null
  return (
    <div className="sp-controls">
      <button type="button" className="btn small" disabled={!offset} onClick={() => change(offset - 50)}>
        <ArrowLeft size={14} />
        Previous
      </button>
      <small>Page {offset / 50 + 1}</small>
      <button type="button" className="btn small" disabled={!more} onClick={() => change(offset + 50)}>
        Next
        <ArrowRight size={14} />
      </button>
    </div>
  )
}

function EntryDialog({
  action,
  close,
  done,
  data,
}: {
  action: Action
  close: () => void
  done: (msg: string) => void
  data: PageProps['data']
}) {
  const [id] = useState(() => crypto.randomUUID())
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const [accounts, setAccounts] = useState<Account[]>([])
  const [preview, setPreview] = useState<Preview>()
  const [options, setOptions] = useState<List<Candidate>>()
  const [offset, page] = useState(0)
  const row = 'row' in action ? action.row : undefined
  const { kind } = action
  useEffect(() => {
    let active = true
    if (kind === 'expense')
      api<{ accounts: Account[] }>('finance/ledger/accounts')
        .then((result) => {
          if (active) setAccounts(result.accounts.filter((a) => a.type === 'expense'))
        })
        .catch((e) => {
          if (active) setError(message(e))
        })
    if (kind === 'match') {
      setOptions(undefined)
      api<List<Candidate>>(path + 'matches?id=' + row!.id + '&offset=' + offset)
        .then((r) => {
          if (active) setOptions(r)
        })
        .catch((e) => {
          if (active) setError(message(e))
        })
    }
    return () => {
      active = false
    }
  }, [kind, row, offset])

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    const fields = new FormData(e.currentTarget)
    const value = (name: string) => String(fields.get(name) ?? '').trim()
    setBusy(true)
    setError('')
    try {
      if (kind === 'expense') {
        const expense = {
          id,
          vendor: value('vendor'),
          date: value('date'),
          category: value('category'),
          projectId: value('projectId'),
          memo: value('memo'),
          cents: usdCents(value('amount')),
        }
        if (expense.cents <= 0) throw new Error('Enter a positive amount.')
        const receipt = fields.get('receipt')
        if (receipt instanceof File && receipt.size) {
          if (receipt.size > 5 * 1024 ** 2) throw new Error('Choose a receipt up to 5 MiB.')
          const body = new FormData()
          body.append('expense', JSON.stringify(expense))
          body.append('receipt', receipt)
          const result = await sessionFetch('/api/' + path + 'expenses', { method: 'POST', body })
          if (!result.ok) {
            const details = (await result.json().catch(() => ({}))) as { error?: string }
            throw new Error(details.error || 'Unable to save the receipt.')
          }
        } else await api(path + 'expenses', expense)
        done('Expense posted to the ledger.')
      } else if (kind === 'import') {
        if (!preview) {
          const file = fields.get('statement')
          if (!(file instanceof File) || !file.size || file.size > 1000000)
            throw new Error('Choose a CSV up to 1 MB.')
          const account = value('account'),
            rows = bankCsv(await file.text())
          const { accepted } = await api<{ accepted: number[] }>(path + 'preview', { account, rows })
          setPreview({ account, rows, accepted: new Set(accepted) })
        } else {
          const { added, skipped } = await api<{ added: number; skipped: number }>(path + 'import', {
            account: preview.account,
            rows: preview.rows,
          })
          done(added + ' imported · ' + skipped + ' duplicates skipped.')
        }
      } else if (kind === 'reverse') {
        await api(path + 'void', { id: row!.id, date: value('date'), reason: value('reason') })
        done('Expense reversed. The original and reversal remain in the journal.')
      } else {
        await api(path + kind, {
          id: row!.id,
          entryId: kind === 'match' ? value('entryId') : row!.entryId,
          eventId: row!.eventId,
        })
        done(kind === 'match' ? 'Transaction matched.' : 'Transaction unmatched.')
      }
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title={titles[kind]}
      wide={kind === 'import' && !!preview}
      onClose={() => {
        if (!busy) close()
      }}
    >
      <form className="sp-area stack" onSubmit={submit}>
        {row && (
          <div className="sp-highlight">
            <div>
              <strong>{row.vendor || row.description}</strong>
              <small>
                {row.date} · {row.account || row.category}
              </small>
            </div>
            <b>{money(row.cents)}</b>
          </div>
        )}
        {kind === 'expense' && (
          <>
            <label className="field">
              Vendor
              <input name="vendor" maxLength={140} required placeholder="Who did you pay?" />
            </label>
            <div className="sp-columns">
              <label className="field">
                Payment date
                <input name="date" type="date" required defaultValue={today()} />
              </label>
              <label className="field">
                Amount (USD)
                <input name="amount" inputMode="decimal" placeholder="0.00" required />
              </label>
            </div>
            <label className="field">
              Expense category
              <select name="category" required defaultValue="">
                <option value="" disabled>
                  Choose category
                </option>
                {accounts.map((a) => (
                  <option value={a.code} key={a.code}>
                    {a.name} · {a.code}
                  </option>
                ))}
              </select>
            </label>
            {!!data.projects.length && (
              <label className="field">
                Project (optional)
                <select name="projectId">
                  <option value="">No project</option>
                  {data.projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="field">
              Memo (optional)
              <input name="memo" maxLength={400} />
            </label>
            <label className="field">
              Receipt (optional)
              <input type="file" name="receipt" accept="image/jpeg,image/png,application/pdf" />
            </label>
            <small>
              PDF, JPEG or PNG up to 5 MiB. Anyone with Finance access can download this receipt. This records
              a payment you already made from Cash.
            </small>
          </>
        )}
        {kind === 'reverse' && (
          <>
            <small>
              Record a balancing entry for this mistake. To correct the amount, add the replacement expense
              separately.
            </small>
            <label className="field">
              Reversal date
              <input
                type="date"
                name="date"
                min={row!.date}
                defaultValue={row!.date > today() ? row!.date : today()}
                required
              />
            </label>
            <label className="field">
              Reason
              <input name="reason" required maxLength={300} />
            </label>
          </>
        )}
        {kind === 'import' && !preview && (
          <>
            <label className="field">
              Account nickname
              <input name="account" required maxLength={60} placeholder="Operating checking" />
            </label>
            <small>Use the same nickname each time for duplicate detection. Leave account numbers out.</small>
            <label className="field">
              Statement CSV
              <input name="statement" type="file" accept=".csv,text/csv" required />
            </label>
            <small>
              Up to 2,000 rows. Include Date (YYYY-MM-DD or MM/DD/YYYY), Description and signed Amount in USD,
              or separate Debit and Credit columns. Include a stable Reference to distinguish identical
              purchases.
            </small>
            <a
              className="link"
              href={
                'data:text/csv;charset=utf-8,' +
                encodeURIComponent(
                  'Date,Description,Amount,Reference\n2026-01-02,Office supplies,-18.50,tx-101\n2026-01-03,Customer payment,250.00,tx-102\n',
                )
              }
              download="statement-example.csv"
            >
              Download example CSV
            </a>
          </>
        )}
        {preview && (
          <>
            <div className="sp-highlight">
              <div>
                <strong>{preview.account}</strong>
                <small>
                  {preview.accepted.size} new · {preview.rows.length - preview.accepted.size} duplicates
                </small>
              </div>
              <button
                type="button"
                className="btn small"
                disabled={busy}
                onClick={() => setPreview(undefined)}
              >
                Start over
              </button>
            </div>
            <small>
              Duplicates are skipped by reference, or by matching date, description and amount without a
              reference. Importing adds statement rows only. Match them to cash entries after import.
            </small>
            <div className="sp-preview">
              {preview.rows.map((r, i) => (
                <div className="sp-item" key={i}>
                  <div>
                    <strong>{r.description}</strong>
                    <small>
                      {r.date} · {r.reference || 'No reference'}
                    </small>
                  </div>
                  <b>{money(r.cents)}</b>
                  <small>{preview.accepted.has(i) ? 'New' : 'Skip duplicate'}</small>
                </div>
              ))}
            </div>
          </>
        )}
        {kind === 'match' && (
          <>
            <small>
              Unmatched Cash entries with the same signed amount, nearest dates first. Choose the
              corresponding payment.
            </small>
            {!options && !error && <small>Finding matches…</small>}
            {options && !options.rows.length && (
              <p>No match yet. Record the expense, invoice payment or journal entry first.</p>
            )}
            <div className="sp-preview">
              {options?.rows.map((r) => (
                <label className="sp-option" key={r.id}>
                  <input type="radio" name="entryId" value={r.id} required />
                  <span>
                    {r.memo}
                    <small>
                      {r.date} · {r.source}
                    </small>
                  </span>
                </label>
              ))}
            </div>
            {options && <Pages offset={offset} more={options.more} change={page} />}
          </>
        )}
        {kind === 'unmatch' && (
          <p>
            Remove the match to {row!.memo} ({row!.posted})? The journal entry will remain.
          </p>
        )}
        {error && (
          <p className="sp-error" role="alert">
            {error}
          </p>
        )}
        <div className="sp-controls">
          <button type="button" className="btn" onClick={close} disabled={busy}>
            Cancel
          </button>
          <button
            className="btn primary"
            disabled={
              busy ||
              (kind === 'match' && !options?.rows.length) ||
              (kind === 'import' && !!preview && !preview.accepted.size) ||
              (kind === 'expense' && !accounts.length)
            }
          >
            {busy
              ? 'Working…'
              : kind === 'import'
                ? preview
                  ? 'Import ' + preview.accepted.size + ' new rows'
                  : 'Preview statement'
                : titles[kind]}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export default function Spending({ mode, canWrite, revision, onChange, data, notify }: Props) {
  const bank = mode === 'banking'
  const [action, edit] = useState<Action>()
  const [offset, page] = useState(0)
  const [state, filter] = useState('all')
  const [query, search] = useState('')
  const [result, set] = useState<List<Row>>()
  const [error, setError] = useState('')
  const [reload, refresh] = useState(0)
  useEffect(() => {
    page(0)
    filter('all')
    search('')
    edit(undefined)
  }, [mode])
  useEffect(() => {
    const controller = new AbortController()
    set(undefined)
    setError('')
    const timer = setTimeout(
      () => {
        api<List<Row>>(
          path + mode + '?' + new URLSearchParams({ offset: String(offset), state, q: query.trim() }),
          undefined,
          'GET',
          controller.signal,
        )
          .then((r) => {
            if (!controller.signal.aborted) set(r)
          })
          .catch((e) => {
            if (!controller.signal.aborted) setError(message(e))
          })
      },
      query ? 250 : 0,
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [mode, offset, state, query, revision, reload])
  const projects = new Map(data.projects.map((p) => [p.id, p.name]))
  return (
    <section className="sp-area card inset stack">
      <div className="sp-top">
        <div>
          <h2>{bank ? 'Bank reconciliation' : 'Paid expenses'}</h2>
          <small>
            {bank
              ? 'Match statement rows to the Cash account. Matching never creates a second payment.'
              : 'Track spending by vendor and project. Receipts stay with the transaction.'}
          </small>
        </div>
        {canWrite && (
          <button className="btn primary" onClick={() => edit({ kind: bank ? 'import' : 'expense' })}>
            {bank ? <Upload size={16} /> : <Receipt size={16} />}
            {bank ? 'Import statement' : 'Record expense'}
          </button>
        )}
      </div>
      <div className="sp-controls">
        <input
          aria-label={bank ? 'Search bank transactions' : 'Search expenses'}
          placeholder={bank ? 'Description, account or reference' : 'Vendor, category or memo'}
          type="search"
          value={query}
          maxLength={140}
          onChange={(e) => {
            page(0)
            search(e.target.value)
          }}
        />
        {bank && (
          <select
            aria-label="Match status"
            value={state}
            onChange={(e) => {
              page(0)
              filter(e.target.value)
            }}
          >
            <option value="all">All transactions</option>
            <option value="unmatched">Unmatched</option>
            <option value="matched">Matched</option>
          </select>
        )}
      </div>
      {error ? (
        <p role="alert" className="sp-error">
          {error}
        </p>
      ) : !result ? (
        <small>Loading…</small>
      ) : !result.rows.length ? (
        <div className="sp-empty">
          {bank ? <Landmark size={30} /> : <Receipt size={30} />}
          <h3>
            {query || state !== 'all'
              ? 'No matching transactions'
              : bank
                ? 'Start with a bank statement'
                : 'No expenses recorded'}
          </h3>
          <small>
            {canWrite &&
              (bank
                ? 'Import a CSV, review duplicates and choose each matching cash entry.'
                : 'Record a purchase to update the journal and expense reports.')}
          </small>
        </div>
      ) : (
        <div>
          {result.rows.map((r) => (
            <div className="sp-item" key={r.id}>
              <div>
                <strong>{r.vendor || r.description}</strong>
                <small>
                  {[r.date, r.category || r.account, r.projectId && projects.get(r.projectId), r.reference]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
                {r.memo && (
                  <small>
                    {r.entryId ? 'Matched · ' + r.posted + ' · ' : ''}
                    {r.memo}
                  </small>
                )}
                {r.reason && (
                  <small>
                    Reversed {r.reversedOn} · {r.reason}
                  </small>
                )}
              </div>
              <b className={r.reason ? 'sp-reversed' : r.cents > 0 && bank ? 'sp-in' : ''}>
                {money(r.cents)}
              </b>
              <div className="sp-controls">
                {!!r.receipt && (
                  <a className="btn small" href={'/api/finance/spending/receipt/' + r.id} download>
                    <FileDown size={14} />
                    Receipt
                  </a>
                )}
                {r.entryId && (
                  <small className="sp-in">
                    <CheckCircle2 size={13} /> Matched
                  </small>
                )}
                {bank && !r.entryId && !canWrite && <small>Unmatched</small>}
                {canWrite &&
                  (bank ? (
                    <button
                      className="btn small"
                      onClick={() => edit({ kind: r.entryId ? 'unmatch' : 'match', row: r })}
                    >
                      {r.entryId ? 'Unmatch' : 'Find match'}
                    </button>
                  ) : (
                    !r.reason && (
                      <button className="btn small" onClick={() => edit({ kind: 'reverse', row: r })}>
                        Reverse
                      </button>
                    )
                  ))}
              </div>
            </div>
          ))}
        </div>
      )}
      {result && <Pages offset={offset} more={result.more} change={page} />}
      {action && canWrite && (
        <EntryDialog
          data={data}
          action={action}
          close={() => edit(undefined)}
          done={(msg) => {
            edit(undefined)
            notify(msg)
            page(0)
            search('')
            filter('all')
            refresh((n) => n + 1)
            onChange()
          }}
        />
      )}
    </section>
  )
}
