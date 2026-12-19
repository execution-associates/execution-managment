import { useMemo, useState } from 'react'
import {
  Activity,
  Briefcase,
  CalendarDays,
  CreditCard,
  Mail,
  MessageSquare,
  Phone,
  type LucideIcon,
} from 'lucide-react'
import type { Stage } from './model'
import { buildTimeline, type ContactDetail, type TimelineKind } from './crm-data'
import { money } from './ui'

const icons: Record<TimelineKind, LucideIcon> = {
  deal: Briefcase,
  payment: CreditCard,
  email: Mail,
  sms: MessageSquare,
  booking: CalendarDays,
  call: Phone,
  other: Activity,
}
const SHORT = 6

function when(at: string) {
  const date = new Date(at)
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

export default function ContactActivity({
  detail,
  stages,
  error,
  openDeal,
}: {
  /** null while the server request is in flight. */
  detail: ContactDetail | null
  stages: Stage[]
  error?: string
  openDeal?: (id: string) => void
}) {
  const [all, setAll] = useState(false)
  const items = useMemo(() => (detail ? buildTimeline(detail, stages) : []), [detail, stages])
  const shown = all ? items : items.slice(0, SHORT)
  return (
    <section className="contact-activity" aria-label="Contact activity">
      <h3>Activity</h3>
      {error ? (
        <p className="label-hint" role="status">
          {error}
        </p>
      ) : !detail ? (
        <p className="label-hint" role="status">
          Loading activity…
        </p>
      ) : !items.length ? (
        <p className="label-hint">No activity yet. Deals, payments, messages, bookings and calls appear here.</p>
      ) : (
        <>
          <ol className="timeline">
            {shown.map((item) => {
              const Icon = icons[item.kind]
              return (
                <li key={item.id} className={'timeline-item ' + item.kind}>
                  <span className="timeline-icon" aria-hidden="true">
                    <Icon size={15} />
                  </span>
                  <div>
                    <b>{item.title}</b>
                    {(item.detail || item.amount !== undefined) && (
                      <span className="timeline-detail">
                        {[item.detail, item.amount !== undefined ? money(item.amount) : ''].filter(Boolean).join(' · ')}
                      </span>
                    )}
                    <small>
                      {item.kind === 'other' ? '' : item.kind[0].toUpperCase() + item.kind.slice(1) + ' · '}
                      {when(item.at)}
                      {item.dealId && openDeal && item.kind === 'deal' && (
                        <>
                          {' · '}
                          <button type="button" className="crm-link" onClick={() => openDeal(item.dealId!)}>
                            Open deal
                          </button>
                        </>
                      )}
                    </small>
                  </div>
                </li>
              )
            })}
          </ol>
          {items.length > SHORT && (
            <button type="button" className="btn small" onClick={() => setAll(!all)}>
              {all ? 'Show recent only' : 'Show all ' + items.length + ' events'}
            </button>
          )}
        </>
      )}
    </section>
  )
}
