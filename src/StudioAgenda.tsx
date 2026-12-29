import { useEffect, useState } from 'react'
import { api } from './ui'

interface Receipt {
  id: string
  recipient: string
  sendAt: string
  agendaDate: string
  timeZone: string
  calendar: boolean
  tasks: boolean
  status: 'review' | 'scheduled' | 'sending' | 'sent' | 'failed' | 'uncertain' | 'canceled'
  providerId: string | null
  error: string | null
}

interface Review {
  review: Receipt
  subject: string
  body: string
}

const path = 'assistant/agenda'
const statusLabel: Record<Receipt['status'], string> = {
  review: 'Review',
  scheduled: 'Scheduled',
  sending: 'Sending',
  sent: 'Accepted by email provider',
  failed: 'Failed',
  uncertain: 'Delivery could not be confirmed',
  canceled: 'Canceled',
}

function sendTime(receipt: Receipt) {
  return (
    new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: receipt.timeZone,
    }).format(new Date(receipt.sendAt)) +
    ' (' +
    receipt.timeZone +
    ')'
  )
}

export function StudioAgenda({ timeZone, request }: { timeZone?: string; request?: { day: string } }) {
  const [open, setOpen] = useState(false)
  const [zone, setZone] = useState(timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')
  const [sendLocal, setSendLocal] = useState('')
  const [agendaDate, setAgendaDate] = useState('')
  const [review, setReview] = useState<Review | null>(null)
  const [receipts, setReceipts] = useState<Receipt[]>([])
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    if (!request) return
    setOpen(true)
    setReview(null)
    setAgendaDate(request.day)
    setSendLocal('')
    setNotice('')
    setError('')
  }, [request])
  const recordReceipt = (receipt: Receipt) =>
    setReceipts((rows) => [receipt, ...rows.filter((row) => row.id !== receipt.id)])

  useEffect(() => {
    if (!open || busy) return
    const controller = new AbortController()
    const refresh = () => {
      void api<{ receipts: Receipt[] }>(path, undefined, 'GET', controller.signal)
        .then((result) => {
          if (!controller.signal.aborted) setReceipts(result.receipts)
        })
        .catch((reason: Error) => {
          if (!controller.signal.aborted) setError(reason.message)
        })
    }
    refresh()
    const timer = window.setInterval(refresh, 30_000)
    return () => {
      window.clearInterval(timer)
      controller.abort()
    }
  }, [open, busy])

  async function act(action: () => Promise<void>) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await action()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not update your agenda.')
    } finally {
      setBusy(false)
    }
  }

  async function update(action: 'approve' | 'cancel', id: string) {
    const { receipt } = await api<{ receipt: Receipt }>(path, { action, id })
    recordReceipt(receipt)
    if (action === 'approve') setReview(null)
    setNotice(
      receipt.status === 'scheduled'
        ? 'Schedule saved for ' + sendTime(receipt)
        : statusLabel[receipt.status] + ' · ' + sendTime(receipt),
    )
  }

  return (
    <div className="studio-box">
      <button type="button" className="btn small" aria-expanded={open} onClick={() => setOpen(!open)}>
        Personal agenda email
      </button>
      {open && (
        <>
          {review ? (
            <div className="studio-step">
              <h3>Review personal agenda email</h3>
              <p>To {review.review.recipient}</p>
              <p>Send once on {sendTime(review.review)}</p>
              <p>Agenda date {review.review.agendaDate}</p>
              <p>
                The CRM refreshes{' '}
                {review.review.calendar && review.review.tasks
                  ? 'your calendar and open tasks'
                  : review.review.calendar
                    ? 'your calendar'
                    : 'your open tasks'}{' '}
                at send time.
              </p>
              <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{review.body}</pre>
              <div className="actions">
                <button
                  type="button"
                  className="btn primary"
                  disabled={busy}
                  onClick={() => void act(() => update('approve', review.review.id))}
                >
                  Schedule email
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      try {
                        await api(path, { action: 'cancel', id: review.review.id })
                      } finally {
                        setReview(null)
                      }
                    })
                  }
                >
                  Discard review
                </button>
              </div>
            </div>
          ) : (
            <form
              className="studio-step"
              onSubmit={(event) => {
                event.preventDefault()
                void act(async () =>
                  setReview(
                    await api<Review>(path, {
                      action: 'review',
                      agendaDate,
                      sendLocal,
                      timeZone: zone.trim(),
                    }),
                  ),
                )
              }}
            >
              <label>
                Agenda date
                <input
                  type="date"
                  required
                  value={agendaDate}
                  onChange={(event) => setAgendaDate(event.target.value)}
                />
              </label>
              <label>
                Send date and time
                <input
                  type="datetime-local"
                  required
                  value={sendLocal}
                  onChange={(event) => setSendLocal(event.target.value)}
                />
              </label>
              <label>
                Time zone
                <input
                  value={zone}
                  required
                  maxLength={100}
                  onChange={(event) => setZone(event.target.value)}
                />
              </label>
              <div className="actions">
                <button type="submit" className="btn" disabled={busy}>
                  Review email
                </button>
              </div>
            </form>
          )}
          {notice && <p role="status">{notice}</p>}
          {error && (
            <p className="studio-error" role="alert">
              {error}
            </p>
          )}
          {receipts.length > 0 && (
            <div className="studio-step">
              <h3>Agenda emails</h3>
              <ul>
                {receipts.map((receipt) => (
                  <li key={receipt.id}>
                    <p>
                      {statusLabel[receipt.status]} · {receipt.agendaDate} agenda · {sendTime(receipt)}
                    </p>
                    {receipt.error && receipt.status !== 'uncertain' && <p>{receipt.error}</p>}
                    {receipt.providerId && <p>Email receipt {receipt.providerId}</p>}
                    {receipt.status === 'scheduled' && (
                      <button
                        className="btn small"
                        type="button"
                        disabled={busy}
                        onClick={() => void act(() => update('cancel', receipt.id))}
                      >
                        Cancel scheduled email
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  )
}
