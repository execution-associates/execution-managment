import { hostedDemo } from '../AIConnections'
import { useEffect, useState } from 'react'
import { api, Field } from '../ui'

const route = 'finance/invoices/recurring'
type Series = {
  id: string
  invoice_id: string
  number: number
  customer: string
  next_date: string
  remaining: number
  terms: number
  total: number
}
export default function Recurring({
  series,
  invoice,
  onChange,
}: {
  series: Series[]
  invoice?: string
  onChange: () => void
}) {
  const [error, fail] = useState(''),
    [busy, save] = useState(false)
  const today = new Date().toISOString().slice(0, 10)
  const active = invoice ? series.filter((row) => row.invoice_id === invoice) : series
  async function change(body: object) {
    save(true)
    fail('')
    try {
      await api(route, body)
      onChange()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      save(false)
    }
  }
  if (!invoice && !active.length) return null
  return (
    <details className="card inset">
      <summary>{invoice ? 'Monthly drafts' : 'Recurring invoices · ' + active.length}</summary>
      <div className="stack">
        <p>
          The host scheduler creates a draft for each month. Review the customer, dates and terms before
          issuing. No automatic emails or charges.
        </p>
        {hostedDemo && (
          <p>
            In this temporary demo you can preview a schedule. Drafts run only on a self-hosted installation
            with the scheduler running.
          </p>
        )}
        {active.map((row) => (
          <div key={row.id} className="fin-row">
            <span>
              INV-{String(row.number).padStart(5, '0')} · {row.customer}
              <br />
              <small>
                Next {row.next_date} UTC · {row.remaining} left · Due in {row.terms} days
              </small>
            </span>
            <button
              type="button"
              className="btn small"
              disabled={busy}
              onClick={() => void change({ action: 'stop', id: row.id })}
            >
              Stop monthly drafts
            </button>
          </div>
        ))}
        {invoice && !active.length && (
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              const fields = new FormData(e.currentTarget)
              void change({
                action: 'start',
                id: invoice,
                first: fields.get('first'),
                terms: Number(fields.get('terms')),
                count: Number(fields.get('count')),
              })
            }}
          >
            <Field label="First draft (UTC)">
              <input name="first" type="date" required min={today} />
            </Field>
            <Field label="Number of monthly drafts">
              <input name="count" type="number" defaultValue={12} min={1} max={60} required />
            </Field>
            <Field label="Days until due">
              <input name="terms" type="number" min={0} max={120} required defaultValue={30} />
            </Field>
            <button className="btn" disabled={busy}>
              Schedule monthly drafts
            </button>
          </form>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </details>
  )
}
export function useRecurring(admin: boolean, revision: number) {
  const [series, set] = useState<Series[]>(),
    [error, fail] = useState('')
  useEffect(() => {
    if (!admin) return
    const c = new AbortController()
    void api<{ series: Series[] }>(route, undefined, 'GET', c.signal)
      .then((r) => {
        if (!c.signal.aborted) {
          set(r.series)
          fail('')
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) fail(e.message)
      })
    return () => c.abort()
  }, [admin, revision])
  return { series: admin ? series : undefined, error }
}
