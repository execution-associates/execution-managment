import Recurring, { useRecurring } from './Recurring'
import { useEffect, useState } from 'react'
import { FileText, Plus, Trash2, Printer, Mail, ArrowUpRight } from 'lucide-react'
import { type PageProps, type Deal } from '../model'
import ContactSelect from '../ContactSelect'
import { api, Modal, Field, CopyButton } from '../ui'
import './invoices.css'

type Props = PageProps & { canWrite: boolean; revision: number; onChange: () => void }
type Line = { description: string; qty: number; unit: number }
type Invoice = {
  id: string
  number: number
  issued: string | null
  due: string
  voided: string | null
  total: number
  paid: number
  customer: string
}
type Details = {
  invoice: Invoice & {
    revision: number
    contact_id: string
    deal_id: string
    issuer: string
    email: string
    items: Line[]
    terms: string
  }
  receipts: {
    id: string
    cents: number
    received: string
    reference: string
    stripe: string | null
    reversed: string | null
  }[]
  payments: { id: string; cents: number; createdAt: string }[]
  history: { at: string; action: string; actor: string; reason: string; revision: number }[]
}
type List = {
  invoices: Invoice[]
  count: number
  summary: { outstanding: number; overdue: number; drafts: number; openCount: number; overdueCount: number }
}
const route = 'finance/invoices'
const money = (n: number) => (n / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
const amount = (s: string) => (/^\d+(\.\d{1,2})?$/.test(s) ? Math.round(Number(s) * 100) : 0)
const date = (offset = 0) => new Date(Date.now() + 86400000 * offset).toISOString().slice(0, 10)
const code = (n: number) => 'INV-' + String(n).padStart(5, '0')
const status = (r: Invoice) =>
  r.voided
    ? 'Void'
    : !r.issued
      ? 'Draft'
      : r.total === r.paid
        ? 'Paid'
        : r.due < date()
          ? 'Overdue'
          : r.paid
            ? 'Partial'
            : 'Open'
const notes = {
  issue: 'Post sales and accounts receivable. This will lock the invoice without sending email.',
  receive: 'Record funds already received. This will not charge the customer.',
  reverse: 'Correct a payment entry. This will not send a refund. Unmatch any bank transaction first.',
  void: 'Cancel this invoice and reverse any issued amount. This cannot be undone.',
}

export default function Invoices(props: Props) {
  const [filter, setFilter] = useState('all'),
    [offset, page] = useState(0),
    [search, find] = useState('')
  const [list, setList] = useState<List>(),
    [error, warn] = useState(''),
    [loading, busy] = useState(false)
  const [id, open] = useState('')
  const recurring = useRecurring(props.me.role === 'admin', props.revision)
  useEffect(() => {
    const controller = new AbortController()
    const params = new URLSearchParams({ filter, offset: String(offset), q: search })
    busy(true)
    warn('')
    const timer = setTimeout(
      () =>
        api<List>(route + '?' + params, undefined, 'GET', controller.signal)
          .then(
            (r) => {
              if (!controller.signal.aborted) setList(r)
            },
            (e) => {
              if (!controller.signal.aborted) warn(e.message)
            },
          )
          .finally(() => {
            if (!controller.signal.aborted) busy(false)
          }),
      search ? 200 : 0,
    )
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [filter, offset, search, props.revision])
  const summary = list?.summary
  return (
    <section className="ar stack" aria-label="Invoices">
      <div className="ar-toolbar">
        <div>
          <h2>Invoices</h2>
          <p>Track balances from the first deposit to the final payment.</p>
        </div>
        {props.canWrite && (
          <button className="btn primary" onClick={() => open('new')}>
            <Plus size={16} />
            New invoice
          </button>
        )}
      </div>
      {recurring.error && <p role="alert">{recurring.error}</p>}
      {recurring.series && <Recurring series={recurring.series} onChange={props.onChange} />}
      {summary && (
        <div className="ar-stats">
          {(
            [
              ['open', 'Outstanding', money(summary.outstanding), summary.openCount + ' open'],
              ['overdue', 'Overdue', money(summary.overdue), summary.overdueCount + ' past due'],
              ['draft', 'Drafts', summary.drafts, 'Awaiting issue'],
            ] as const
          ).map(([value, label, v, sub]) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              onClick={() => {
                find('')
                setFilter(value)
                page(0)
              }}
            >
              <small>{label}</small>
              <strong>{v}</strong>
              <small>{sub}</small>
            </button>
          ))}
        </div>
      )}
      <div className="ar-toolbar">
        <input
          type="search"
          aria-label="Search invoices"
          placeholder="Find by customer, email or number"
          value={search}
          onChange={(e) => {
            find(e.target.value)
            page(0)
          }}
        />
        <select
          aria-label="Filter invoices"
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value)
            page(0)
          }}
        >
          {['all', 'draft', 'open', 'overdue', 'paid', 'void'].map((s) => (
            <option value={s} key={s}>
              {s === 'all' ? 'All invoices' : s[0].toUpperCase() + s.slice(1)}
            </option>
          ))}
        </select>
      </div>
      {error ? (
        <p role="alert">{error}</p>
      ) : list ? (
        <div className="card ar-list" aria-busy={loading}>
          {list.invoices.length === 0 ? (
            <div className="ar-blank">
              <FileText size={26} />
              <h3>{filter === 'all' && !search ? 'No invoices yet' : 'No matching invoices'}</h3>
              <p>
                {filter === 'all' && !search
                  ? 'Draft an invoice for any contact. It enters the books when issued.'
                  : 'Try a different filter or search.'}
              </p>
            </div>
          ) : (
            list.invoices.map((i) => (
              <button key={i.id} className="ar-row" onClick={() => open(i.id)}>
                <span>
                  <strong>{i.customer}</strong>
                  <small>
                    {code(i.number)} · Due {i.due}
                  </small>
                </span>
                <span className="ar-status" data-state={status(i)}>
                  {status(i)}
                </span>
                <span>
                  <strong>{money(i.total)}</strong>
                  <small>{i.issued && !i.voided ? money(i.total - i.paid) + ' open' : 'Unposted'}</small>
                </span>
                <ArrowUpRight size={16} />
              </button>
            ))
          )}
          {(offset > 0 || list.count > 30) && (
            <div className="ar-toolbar">
              <button className="btn small" disabled={!offset} onClick={() => page(offset - 30)}>
                Previous
              </button>
              <small>{list.count} invoices</small>
              <button
                className="btn small"
                disabled={offset + 30 >= list.count}
                onClick={() => page(offset + 30)}
              >
                Next
              </button>
            </div>
          )}
        </div>
      ) : (
        <p>Loading invoices…</p>
      )}
      {id && <InvoiceDialog series={recurring.series} key={id} {...props} id={id} close={() => open('')} />}
    </section>
  )
}

const blank = () => ({ description: '', qty: '1', price: '' })
function InvoiceDialog({
  series,
  id,
  close,
  data,
  notify,
  canWrite,
  onChange,
  me,
  demo,
}: Props & { series: ReturnType<typeof useRecurring>['series']; id: string; close: () => void }) {
  const [details, set] = useState<Details>(),
    [error, warn] = useState(''),
    [pending, busy] = useState(false)
  const [action, act] = useState<'edit' | 'review' | keyof typeof notes>(id === 'new' ? 'edit' : 'review')
  const [key] = useState(() => (id === 'new' ? crypto.randomUUID() : id))
  const [contact, select] = useState(''),
    [deal, link] = useState(''),
    [deals, options] = useState<Deal[]>([]),
    [more, hasMore] = useState(false),
    [dealError, setDealError] = useState('')
  const [items, update] = useState([blank()]),
    [stripe, match] = useState(''),
    [receipt, correct] = useState('')
  const i = details?.invoice
  const total = items.reduce((n, line) => n + Number(line.qty) * amount(line.price), 0)
  const balance = i ? i.total - i.paid : 0
  const pipeline = me.role === 'admin' || me.access.includes('Pipeline')
  const fetchDetails = (signal?: AbortSignal) =>
    api<Details>(route + '?id=' + encodeURIComponent(key), undefined, 'GET', signal)
  useEffect(() => {
    if (id === 'new') return
    const controller = new AbortController()
    fetchDetails(controller.signal).then(
      (r) => set(r),
      (e) => {
        if (!controller.signal.aborted) warn(e.message)
      },
    )
    return () => controller.abort()
  }, [id])
  useEffect(() => {
    options([])
    hasMore(false)
    setDealError('')
    if (!contact || !pipeline || action !== 'edit') return
    const controller = new AbortController()
    api<{ deals: Deal[]; total: number }>(
      'deals?limit=100&contactId=' + encodeURIComponent(contact),
      undefined,
      'GET',
      controller.signal,
    ).then(
      (r) => {
        if (!controller.signal.aborted) {
          options(r.deals)
          hasMore(r.deals.length < r.total)
        }
      },
      () => {
        if (!controller.signal.aborted) setDealError('Could not load linked deals.')
      },
    )
    return () => controller.abort()
  }, [contact, action, pipeline])
  function edit() {
    if (i) {
      select(i.contact_id)
      link(i.deal_id)
      update(
        i.items.map((l) => ({
          description: l.description,
          price: (l.unit / 100).toFixed(2),
          qty: String(l.qty),
        })),
      )
    }
    act('edit')
  }
  function begin(a: keyof typeof notes) {
    match('')
    warn('')
    act(a)
  }
  async function submit(form: HTMLFormElement) {
    if (pending || action === 'review' || !canWrite) return
    const body = Object.fromEntries(new FormData(form))
    busy(true)
    warn('')
    try {
      await api(route, {
        ...body,
        id: key,
        revision: i?.revision,
        action: action === 'edit' ? (i ? 'edit' : 'create') : action,
        ...(action === 'edit'
          ? {
              contactId: contact,
              dealId: deal,
              items: items.map((l) => ({
                description: l.description,
                qty: Number(l.qty),
                unit: amount(l.price),
              })),
            }
          : {}),
        ...(action === 'receive'
          ? {
              stripe,
              cents: stripe
                ? details?.payments.find((p) => p.id === stripe)?.cents
                : amount(String(body.amount)),
            }
          : {}),
        ...(action === 'reverse' ? { receipt } : {}),
      })
      notify(
        {
          edit: 'Draft saved',
          issue: 'Invoice issued',
          receive: 'Payment recorded',
          reverse: 'Payment corrected',
          void: 'Invoice voided',
        }[action],
      )
      onChange()
      try {
        set(await fetchDetails())
        act('review')
      } catch {
        close()
        notify('Changes saved. Reopen the invoice to see them.')
      }
    } catch (e) {
      warn((e as Error).message)
    } finally {
      busy(false)
    }
  }
  const recipient = i?.email && /^[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}$/.test(i.email) ? i.email : ''
  const reminder = i
    ? 'Hello,\n\nThe outstanding balance for ' +
      code(i.number) +
      ' is ' +
      money(balance) +
      ', due ' +
      i.due +
      '. Please let us know if you have any questions.\n\nThank you,\n' +
      i.issuer
    : ''
  return (
    <Modal
      wide
      title={i ? code(i.number) : id === 'new' ? 'New invoice' : 'Invoice'}
      onClose={() => {
        if (!pending) close()
      }}
    >
      <div className="ar stack">
        {action === 'edit' && canWrite ? (
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              void submit(e.currentTarget)
            }}
          >
            <fieldset disabled={pending} className="ar-fieldset stack">
              <div className="ar-grid">
                <ContactSelect
                  data={data}
                  value={contact}
                  demo={demo}
                  empty="Choose a contact"
                  onChange={(v) => {
                    select(v)
                    link('')
                  }}
                />
                <Field label="Linked deal (optional)">
                  <select
                    value={deal}
                    disabled={!contact || !pipeline}
                    onChange={(e) => link(e.target.value)}
                  >
                    <option value="">No linked deal</option>
                    {deal && !deals.some((d) => d.id === deal) && <option value={deal}>Current deal</option>}
                    {deals.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.title}
                      </option>
                    ))}
                  </select>
                </Field>
                {more && (
                  <button
                    className="btn small"
                    type="button"
                    onClick={async () => {
                      try {
                        const next = await api<{ deals: Deal[]; total: number }>(
                          'deals?limit=100&offset=' +
                            deals.length +
                            '&contactId=' +
                            encodeURIComponent(contact),
                        )
                        options((prev) => (prev === deals ? [...prev, ...next.deals] : prev))
                        hasMore(deals.length + next.deals.length < next.total)
                      } catch {
                        setDealError('Could not load more deals.')
                      }
                    }}
                  >
                    Load more deals
                  </button>
                )}
                {dealError && <small>{dealError}</small>}
                <Field label="From">
                  <input
                    name="issuer"
                    required
                    maxLength={200}
                    defaultValue={i?.issuer || data.company}
                    placeholder="Business name"
                  />
                </Field>
                <Field label="Due date">
                  <input name="due" required type="date" defaultValue={i?.due ?? date(30)} />
                </Field>
              </div>
              {items.map((line, n) => (
                <div className="ar-line" key={n}>
                  {(['description', 'qty', 'price'] as const).map((k) => (
                    <Field
                      key={k}
                      label={{ description: 'Description', qty: 'Qty', price: 'Unit price ($)' }[k]}
                    >
                      <input
                        value={line[k]}
                        required
                        type={k === 'description' ? 'text' : 'number'}
                        min={k === 'qty' ? 1 : 0.01}
                        maxLength={240}
                        step={k === 'price' ? '0.01' : '1'}
                        onChange={(e) =>
                          update(items.map((v, j) => (n === j ? { ...line, [k]: e.target.value } : v)))
                        }
                      />
                    </Field>
                  ))}
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={'Remove line ' + (n + 1)}
                    disabled={items.length === 1}
                    onClick={() => update(items.filter((_, j) => j !== n))}
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              ))}
              <div className="ar-toolbar">
                <button
                  type="button"
                  className="btn small"
                  disabled={items.length >= 50}
                  onClick={() => update([...items, blank()])}
                >
                  <Plus size={14} />
                  Add line
                </button>
                <strong>{money(total)} USD</strong>
              </div>
              <Field label="Notes and payment instructions">
                <textarea
                  name="terms"
                  maxLength={1500}
                  defaultValue={i?.terms}
                  rows={3}
                  placeholder="Optional instructions for the customer"
                />
              </Field>
              <div className="actions">
                <button type="button" className="btn" onClick={() => (i ? act('review') : close())}>
                  Cancel
                </button>
                <button className="btn primary" disabled={!contact || !total}>
                  Save draft
                </button>
              </div>
            </fieldset>
          </form>
        ) : i && details ? (
          <>
            <article className="ar-sheet">
              <header className="ar-toolbar">
                <h3>{i.issuer}</h3>
                <span>
                  {code(i.number)} · {status(i)}
                </span>
              </header>
              <div className="ar-toolbar">
                <span>
                  <small>Bill to</small>
                  {i.customer}
                  <small>{i.email}</small>
                </span>
                <span>
                  {i.issued && <small>Issued {i.issued}</small>}Due {i.due}
                  {i.voided && <small>Voided {i.voided}</small>}
                </span>
              </div>
              {i.items.map((l, n) => (
                <div className="ar-toolbar ar-item" key={n}>
                  <span>
                    {l.description}
                    <small>
                      {l.qty} × {money(l.unit)}
                    </small>
                  </span>
                  <strong>{money(l.qty * l.unit)}</strong>
                </div>
              ))}
              <div className="ar-totals">
                <div>
                  Invoice total <strong>{money(i.total)}</strong>
                </div>
                {i.issued && !i.voided && (
                  <>
                    <div>
                      Paid <strong>{money(i.paid)}</strong>
                    </div>
                    <div>
                      Balance due <strong>{money(balance)}</strong>
                    </div>
                  </>
                )}
              </div>
              {i.terms && <p>{i.terms}</p>}
            </article>
            {action === 'review' ? (
              <>
                <div className="actions">
                  {canWrite &&
                    !i.voided &&
                    (!i.issued ? (
                      <>
                        <button className="btn" onClick={edit}>
                          Edit draft
                        </button>
                        <button className="btn primary" onClick={() => begin('issue')}>
                          Issue invoice
                        </button>
                      </>
                    ) : (
                      balance > 0 && (
                        <button className="btn primary" onClick={() => begin('receive')}>
                          Record payment
                        </button>
                      )
                    ))}
                  <button className="btn" onClick={() => window.print()}>
                    <Printer size={16} />
                    Print / PDF
                  </button>
                  {canWrite && !i.voided && !i.paid && (
                    <button className="btn" onClick={() => begin('void')}>
                      Void
                    </button>
                  )}
                </div>
                {canWrite &&
                  series &&
                  i.issued &&
                  !i.voided &&
                  !details.history.some((h) => h.action === 'recurring') && (
                    <Recurring invoice={i.id} series={series} onChange={onChange} />
                  )}
                {canWrite && i.issued && !i.voided && balance > 0 && (
                  <div className="actions">
                    {recipient && (
                      <a
                        className="btn small"
                        href={
                          'mailto:' +
                          recipient +
                          '?subject=' +
                          encodeURIComponent('Invoice ' + code(i.number)) +
                          '&body=' +
                          encodeURIComponent(reminder)
                        }
                      >
                        <Mail size={14} />
                        Draft reminder
                      </a>
                    )}
                    <CopyButton label="Copy reminder" value={reminder} />
                    <small>Attach the PDF in your email app.</small>
                  </div>
                )}
                {details.receipts.map((r) => (
                  <div key={r.id} className="ar-toolbar ar-item">
                    <span>
                      {r.reference} · {money(r.cents)}
                      <small>
                        {r.received} {r.stripe || ''} {r.reversed ? ' · Reversed ' + r.reversed : ''}
                      </small>
                    </span>
                    {canWrite && !r.reversed && (
                      <button
                        className="btn small"
                        onClick={() => {
                          correct(r.id)
                          begin('reverse')
                        }}
                      >
                        Correct payment
                      </button>
                    )}
                  </div>
                ))}
                <details>
                  <summary>Activity</summary>
                  {details.history.map((h) => (
                    <p key={h.revision}>
                      {h.at.slice(0, 10)} · {data.members.find((m) => m.id === h.actor)?.name || h.actor} ·{' '}
                      {h.action} {h.reason}
                    </p>
                  ))}
                </details>
              </>
            ) : (
              action !== 'edit' &&
              canWrite && (
                <form
                  className="stack"
                  onSubmit={(e) => {
                    e.preventDefault()
                    void submit(e.currentTarget)
                  }}
                >
                  <fieldset className="ar-fieldset stack" disabled={pending}>
                    <p>{notes[action]}</p>
                    {action === 'receive' && (
                      <>
                        <Field label="Payment source">
                          <select value={stripe} onChange={(e) => match(e.target.value)}>
                            <option value="">Manual payment</option>
                            {details.payments.map((p) => (
                              <option value={p.id} key={p.id}>
                                Stripe · {money(p.cents)} · {p.id}
                              </option>
                            ))}
                          </select>
                        </Field>
                        {!stripe && (
                          <div className="ar-grid">
                            <Field label="Amount received ($)">
                              <input
                                name="amount"
                                type="number"
                                min="0.01"
                                step="0.01"
                                max={balance / 100}
                                defaultValue={(balance / 100).toFixed(2)}
                                required
                              />
                            </Field>
                            <Field label="Method or reference">
                              <input
                                required
                                name="reference"
                                maxLength={140}
                                placeholder="Bank transfer, check number…"
                              />
                            </Field>
                          </div>
                        )}
                      </>
                    )}
                    <Field
                      label={
                        action === 'receive'
                          ? 'Date received (UTC)'
                          : action === 'issue'
                            ? 'Issue date (UTC)'
                            : 'Effective date (UTC)'
                      }
                    >
                      <input
                        name="date"
                        type="date"
                        max={action === 'issue' ? [date(), i.due].sort()[0] : date()}
                        min={i.issued || undefined}
                        defaultValue={
                          action === 'receive' || (action === 'issue' && i.due < date()) ? '' : date()
                        }
                        required
                      />
                    </Field>
                    {(action === 'void' || action === 'reverse') && (
                      <Field label="Reason">
                        <input required name="reason" maxLength={300} />
                      </Field>
                    )}
                    <div className="actions">
                      <button type="button" className="btn" onClick={() => act('review')}>
                        Cancel
                      </button>
                      <button className="btn primary">
                        {
                          {
                            issue: 'Confirm issue',
                            receive: 'Save payment',
                            reverse: 'Reverse payment',
                            void: 'Confirm void',
                          }[action]
                        }
                      </button>
                    </div>
                  </fieldset>
                </form>
              )
            )}
          </>
        ) : (
          !error && <p>Loading invoice…</p>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  )
}
