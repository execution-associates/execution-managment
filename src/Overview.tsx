import { ReviewDetails } from './ReviewDetails'
import { useCalendarLinks, type VisibleEvent } from './CalendarLinks'
import { Fragment, useEffect, useState, lazy, Suspense } from 'react'
import { ArrowUpRight, Check, ChevronLeft, ChevronRight, Mail, MessageSquare, Plus } from 'lucide-react'
import type { Message, PageProps, Section } from './model'
import { api, dayKey, initials, money } from './ui'
import { has, metrics, panels, type Layout, type MetricKey, type PanelKey } from './dashboard'
import { useDashboard, type DashboardLayout } from './DashboardTools'
import { waiting } from './project-health'
import './overview.css'

const DailyBrief = lazy(() => import('./DailyBrief'))
const filters = [
  ['Messages', 'Inbox'],
  ['Tasks', 'Projects'],
  ['Meetings', 'Calendar'],
] as const
type Filter = 'All' | (typeof filters)[number][0]

function useRecentMessages({ data, demo, me }: Pick<PageProps, 'data' | 'demo' | 'me'>, enabled: boolean) {
  const [result, setResult] = useState<Message[] | null>()
  useEffect(() => {
    if (demo || !enabled) return
    let active = true
    void api<{ messages: Message[] }>('mail?folder=messages&channel=all')
      .then(({ messages }) => {
        if (active) setResult(messages.slice(0, 6))
      })
      .catch(() => {
        if (active) setResult(null)
      })
    return () => {
      active = false
    }
  }, [enabled, data, demo, me.id])
  if (!enabled) return []
  const source = demo ? data.messages : result
  if (!source) return source
  const messages = source.filter((m) => m.memberId === me.id)
  if (demo) messages.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  return messages.slice(0, 6)
}

export default function Overview({
  data,
  go,
  me,
  save,
  create,
  website,
  setup,
  demo,
  theme,
  fileCount,
  contactCount,
  dealTotals,
  voice,
  notify,
  openImport,
  dashboard,
  previewLayout,
}: PageProps & {
  create: () => void
  setup: () => void
  website: () => void
  theme: 'light' | 'dark'
  voice?: () => void
  openImport?: () => void
  dashboard?: DashboardLayout
  previewLayout?: Layout
}) {
  const { layout, controls, checklist } = useDashboard({
    data,
    me,
    go,
    demo,
    contactCount,
    voice,
    notify,
    openImport,
    dashboard,
    previewLayout,
  })
  const [brief, setBrief] = useState(false)
  const [offset, setOffset] = useState(0)
  const [selectedFilter, setFilter] = useState<Filter>('All')
  const dark = theme === 'dark'
  const visible = (section: Section) =>
    panels.some(([id, , belongsTo]) => belongsTo === section && layout.panels.includes(id))
  const today = new Date()
  const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset)
  const nextDate = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1)
  const active = data.stages.filter((s) => s.outcome === 'open')
  const totals = active.map((s) => {
    if (dealTotals) return { ...s, count: dealTotals[s.id]?.count ?? 0, total: dealTotals[s.id]?.value ?? 0 }
    const deals = data.deals.filter((d) => d.stageId === s.id)
    return { ...s, count: deals.length, total: deals.reduce((sum, d) => sum + d.value, 0) }
  })
  const sum = totals.reduce((n, s) => n + s.total, 0)
  const open = totals.reduce((n, s) => n + s.count, 0)
  const tasks = data.tasks
    .filter((t) => t.assigneeId === me.id && !t.done)
    .sort((a, b) => (a.due || 'z').localeCompare(b.due || 'z'))
  const links = useCalendarLinks(
    me.id,
    !demo && has(me, 'Calendar') && (visible('Calendar') || layout.metrics.includes('meetings')),
    new Date(+date - 86400000),
    new Date(+nextDate + 86400000),
  )
  const combined: VisibleEvent[] = [...data.events, ...links.events]
  const eventsOn = (start: Date, end: Date) =>
    combined.filter(
      (e) =>
        (e.shared || e.memberId === me.id) &&
        Date.parse(e.start) < end.getTime() &&
        Date.parse(e.end) > start.getTime(),
    )
  const events = eventsOn(date, nextDate).sort((a, b) => a.start.localeCompare(b.start))
  const paid = data.payments.filter((x) => x.status === 'paid')
  const day = dayKey(today)
  const overdue = tasks.filter((t) => t.due && t.due < day).length
  const meetings =
    offset === 0
      ? events.length
      : eventsOn(
          new Date(today.getFullYear(), today.getMonth(), today.getDate()),
          new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1),
        ).length
  const openTasks = data.tasks.filter((t) => !t.done).length
  const time = (iso: string) =>
    new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  const can = (s: Section) => has(me, s)
  const messages = useRecentMessages({ data, demo, me }, visible('Inbox'))
  const available = layout.panels.flatMap((key) => {
    const section = panels.find(([id]) => id === key)?.[2]
    return filters.filter(([, belongsTo]) => section === belongsTo)
  })
  const showLinks = !filters.some(([, section]) => can(section)) && !can('Pipeline')
  const otherSections = (['Contacts', 'Files', 'Payments', 'Social', 'Workflows'] as const).filter(can)
  const choices: Filter[] = ['All', ...available.map(([name]) => name)]
  const filter = choices.includes(selectedFilter) ? selectedFilter : 'All'
  const items: Record<MetricKey, { value: string | number; caption: string }> = {
    pipeline: {
      value: money(sum),
      caption: open + ' open deal' + (open === 1 ? '' : 's'),
    },
    payments: {
      value: money(paid.reduce((n, p) => n + p.amount, 0)),
      caption: paid.length + ' completed',
    },
    projects: {
      value: data.projects.length,
      caption: openTasks + ' open task' + (openTasks === 1 ? '' : 's'),
    },
    tasks: {
      value: tasks.length,
      caption:
        (overdue ? overdue + ' overdue Â· ' : '') + tasks.filter((t) => t.due === day).length + ' due today',
    },
    contacts: {
      value: (contactCount ?? data.contacts.length).toLocaleString('en-US'),
      caption: 'All contacts',
    },
    meetings: { value: meetings, caption: 'Personal and team events' },
    files: { value: fileCount ?? data.files.length, caption: 'Available in Files' },
    social: {
      value: data.posts.filter((p) => p.status === 'scheduled').length,
      caption: 'On your social calendar',
    },
  }
  const selectedDay =
    offset === 0
      ? 'Today'
      : date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
  const dateControls = (
    <div className="actions">
      {offset !== 0 && (
        <button className="sub-link" onClick={() => setOffset(0)}>
          Today
        </button>
      )}
      <button className="icon-btn" aria-label="Previous day" onClick={() => setOffset(offset - 1)}>
        <ChevronLeft size={16} />
      </button>
      <button className="icon-btn" aria-label="Next day" onClick={() => setOffset(offset + 1)}>
        <ChevronRight size={16} />
      </button>
    </div>
  )
  const agenda = events.map((event, index) => (
    <button key={event.id} onClick={() => go('Calendar', event.id)} className="agenda-line">
      <span>{event.allDay ? 'All day' : time(event.start)}</span>
      <i style={{ background: ['#ca8751', '#8d9f94', '#948597'][index % 3] }} />
      <div className="overview-copy">
        <b>{event.title}</b>
        <small>
          {event.source || (event.shared ? 'Team' : 'Personal')}
          {!event.allDay && (
            <>
              {' '}
              Â· {time(event.start)} â€“ {time(event.end)}
            </>
          )}
        </small>
      </div>
    </button>
  ))
  const taskById = new Map(data.tasks.map((t) => [t.id, t]))
  const taskRows = tasks.slice(0, 5).map((task) => (
    <div key={task.id} className="task-line">
      <button
        className="check-task"
        aria-label={'Complete ' + task.title}
        disabled={waiting(task, taskById)}
        title={waiting(task, taskById) ? 'Open Projects to review what is blocking this work' : undefined}
        onClick={() =>
          save(
            { tasks: data.tasks.map((t) => (t.id === task.id ? { ...t, done: true } : t)) },
            'Task completed',
          )
        }
      >
        <Check size={13} />
      </button>
      <button
        className="overview-copy"
        style={{ textAlign: 'left' }}
        onClick={() => go('Projects', 'task:' + task.id)}
      >
        <b>{task.title}</b>
        <small>
          {waiting(task, taskById) ? 'Waiting Â· ' : ''}
          {task.milestone ? 'Milestone Â· ' : ''}
          {data.projects.find((p) => p.id === task.projectId)?.name}
        </small>
      </button>
      {dark && <span className="queue-kind">Task</span>}
      <time className={task.due && task.due < day ? 'task-overdue' : undefined}>
        {task.due && task.due < day ? 'Overdue Â· ' : ''}
        {task.due === day ? 'Today' : task.due || 'No due date'}
      </time>
    </div>
  ))
  const previews = messages?.map((message) => {
    const sms = message.channel === 'sms'
    const sent = message.direction === 'sent'
    const address = sent ? message.to : message.from
    const email = address.match(/<([^<>]+)>/)?.[1] || address
    const contact =
      can('Contacts') &&
      data.contacts.find((c) =>
        sms
          ? c.phone && c.phone.replace(/\D/g, '') === address.replace(/\D/g, '')
          : c.email && c.email.toLowerCase() === email.toLowerCase(),
      )
    const name = (contact && contact.name) || address.split('<')[0].replace(/^"|"$/g, '').trim() || email
    const date = new Date(message.createdAt)
    const Icon = sms ? MessageSquare : Mail
    return (
      <button className="overview-message" key={message.id} onClick={() => go('Inbox', message.id)}>
        <span className={sms ? 'overview-avatar sms' : 'overview-avatar'} aria-hidden="true">
          {sms && !contact ? (
            <Icon size={17} />
          ) : (
            <>
              {initials(name.split('@')[0])}
              <Icon size={16} className="channel-icon" />
            </>
          )}
        </span>
        <div className="overview-copy">
          <b>
            {sent && 'To '}
            {name}
          </b>
          <small>
            {sms ? message.body.slice(0, 140) || 'Text message' : message.subject || '(No subject)'}
          </small>
        </div>
        {dark && <span className="queue-kind">{sms ? 'Text' : 'Email'}</span>}
        {Number.isFinite(date.getTime()) && (
          <time dateTime={message.createdAt}>
            {dayKey(date) === dayKey(today)
              ? time(message.createdAt)
              : date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
          </time>
        )}
      </button>
    )
  })
  const inboxLink = (
    <button className="sub-link" onClick={() => go('Inbox')}>
      {dark ? 'Open inbox' : 'View all messages'} <ArrowUpRight size={14} />
    </button>
  )
  const projectsLink = (
    <button className="sub-link" onClick={() => go('Projects')}>
      View projects <ArrowUpRight size={14} />
    </button>
  )
  const emptyMessages =
    messages === null ? 'Unable to load messages.' : messages ? 'No messages yet.' : 'Loading messagesâ€¦'
  const agendaEmpty = (
    <div className="empty">
      {links.warning
        ? 'Calendar incomplete.'
        : links.pending
          ? 'Checking calendars...'
          : 'Your calendar is clear.'}
      <button className="btn small" onClick={() => go('Calendar')}>
        Open calendar
      </button>
    </div>
  )
  const showSchedule = visible('Calendar') && (filter === 'All' || filter === 'Meetings')
  const scheduleHeading = offset === 0 ? 'Todayâ€™s agenda' : selectedDay
  const hasQueueItems =
    (visible('Projects') && tasks.length) || (visible('Calendar') && events.length) || previews?.length
  const queueRows = { Tasks: taskRows.slice(0, 2), Meetings: agenda, Messages: previews?.slice(0, 3) }
  const queue = dark && available.length > 0 && (
    <section className="overview-block overview-queue">
      <div className="dash-head">
        <h2>Up next</h2>
        <div className="queue-links">
          {visible('Projects') && projectsLink}
          {visible('Inbox') && inboxLink}
        </div>
      </div>
      <div className="queue-bar">
        <div className="queue-filters" role="group" aria-label="Filter upcoming work">
          {choices.map((name) => (
            <button key={name} aria-pressed={filter === name} onClick={() => setFilter(name)}>
              {name}
            </button>
          ))}
        </div>
        {showSchedule && (
          <div className="queue-date">
            {selectedDay}
            {dateControls}
          </div>
        )}
      </div>
      {filter === 'All' && (
        <>
          {available.map(([name]) => (
            <Fragment key={name}>{queueRows[name]}</Fragment>
          ))}
          {!hasQueueItems && !links.warning && !links.pending && (
            <div className="empty">{visible('Inbox') && !messages ? emptyMessages : 'Youâ€™re caught up.'}</div>
          )}
        </>
      )}
      {filter === 'Messages' && (previews?.length ? previews : <div className="empty">{emptyMessages}</div>)}
      {filter === 'Tasks' &&
        visible('Projects') &&
        (tasks.length ? taskRows : <div className="empty">Youâ€™re caught up.</div>)}
      {filter === 'Meetings' && visible('Calendar') && (events.length ? agenda : agendaEmpty)}
    </section>
  )
  const cards: Record<PanelKey, React.ReactNode> = {
    agenda: (
      <section className="overview-block">
        <div className="dash-head">
          <h2>{scheduleHeading}</h2>
          {dateControls}
        </div>
        {agenda.length ? agenda : agendaEmpty}
      </section>
    ),
    inbox: (
      <section className="overview-block">
        <div className="dash-head">
          <h2>Inbox</h2>
          {inboxLink}
        </div>
        {previews?.length ? previews.slice(0, 3) : <div className="empty">{emptyMessages}</div>}
      </section>
    ),
    sales: (
      <section className="overview-block overview-sales">
        <div className="dash-head">
          <h2>Sales pipeline</h2>
          <button className="sub-link" onClick={() => go('Pipeline')}>
            View board <ArrowUpRight size={14} />
          </button>
        </div>
        {open > 0 ? (
          <>
            <div className="stage-ribbon">
              {totals
                .filter((s) => s.count)
                .map((s) => (
                  <span
                    key={s.id}
                    title={s.name + ' Â· ' + money(s.total)}
                    style={{ backgroundColor: s.color, flex: sum ? s.total : s.count }}
                  />
                ))}
            </div>
            {totals
              .filter((s) => s.count || active.length <= 5)
              .map((s) => (
                <button className="stage-line" key={s.id} onClick={() => go('Pipeline', s.id)}>
                  <span className="dot" style={{ background: s.color }} />
                  {s.name}
                  <small>
                    {s.count} {s.count === 1 ? 'deal' : 'deals'}
                  </small>
                  <b>{money(s.total)}</b>
                </button>
              ))}
          </>
        ) : (
          <div className="empty">
            Your open deals will appear here.
            <button className="btn small" onClick={() => go('Pipeline')}>
              Open pipeline
            </button>
          </div>
        )}
      </section>
    ),
    todo: (
      <section className="overview-block">
        <div className="dash-head">
          <h2>My tasks</h2>
          {projectsLink}
        </div>
        {tasks.length ? taskRows : <div className="empty">Youâ€™re caught up.</div>}
      </section>
    ),
  }
  return (
    <div className="overview">
      <div className="welcome">
        <div className="welcome-inner">
          <div className="date-label">
            {today.toLocaleDateString('en-US', { weekday: 'long' })}
            <span aria-hidden="true">/</span>
            {today.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
          </div>
          <h1>
            {dark ? (
              <>
                Today<em>.</em>
              </>
            ) : (
              <>
                Good {today.getHours() < 12 ? 'morning' : today.getHours() < 18 ? 'afternoon' : 'evening'},{' '}
                <em>{me.name.split(' ')[0]}.</em>
              </>
            )}
          </h1>
          <div className="welcome-bottom">
            {(['Projects', 'Pipeline', 'Payments', 'Social'] as Section[]).some(can) && (
              <button aria-haspopup="dialog" onClick={() => setBrief(true)}>
                Daily brief <ArrowUpRight size={16} />
              </button>
            )}
            {brief && (
              <Suspense fallback={null}>
                <DailyBrief
                  data={data}
                  me={me}
                  demo={demo}
                  save={save}
                  go={go}
                  onClose={() => setBrief(false)}
                />
              </Suspense>
            )}
            {me.role === 'admin' && (
              <button onClick={() => go('Settings', 'ai')}>
                Connect AI <ArrowUpRight size={16} />
              </button>
            )}
            {me.role === 'admin' && (
              <button onClick={website}>
                Website builder <ArrowUpRight size={16} />
              </button>
            )}
            {me.role === 'admin' && (!data.pipelines.length || data.proposal) && (
              <button onClick={setup}>
                {data.proposal ? 'Review setup' : 'Open setup'} <ArrowUpRight size={16} />
              </button>
            )}
            {can('Calendar') && (
              <button onClick={() => go('Calendar')}>
                View calendar <ArrowUpRight size={16} />
              </button>
            )}
            {controls}
          </div>
          <div className="metrics">
            {layout.metrics.map((key) => {
              const [, label, section] = metrics.find(([id]) => id === key)!
              const x = items[key]
              return (
                <button key={key} className="metric" onClick={() => go(section)}>
                  <span>
                    {label}
                    <ArrowUpRight className="metric-arrow" size={15} />
                  </span>
                  <strong>{x.value}</strong>
                  <small>{x.caption}</small>
                </button>
              )
            })}
          </div>
        </div>
      </div>
      <div className="overview-body">
        {links.warning && visible('Calendar') && <p role="alert">{links.warning}</p>}
        {!demo && <ReviewDetails data={data} me={me} go={go} />}
        {checklist}
        {layout.panels[0] !== 'sales' && queue}
        <div className="overview-grid">
          {layout.panels
            .filter((id) => !dark || id === 'sales')
            .map((id) => (
              <Fragment key={id}>{cards[id]}</Fragment>
            ))}
        </div>
        {layout.panels[0] === 'sales' && queue}
        {showLinks &&
          (otherSections.length ? (
            <section className="overview-block">
              <div className="dash-head">
                <h2>Your workspace</h2>
              </div>
              <div className="actions">
                {otherSections.map((section) => (
                  <button className="btn" key={section} onClick={() => go(section)}>
                    Open {section === 'Social' ? 'social calendar' : section.toLowerCase()}{' '}
                    <ArrowUpRight size={14} />
                  </button>
                ))}
              </div>
            </section>
          ) : (
            <p>Ask your administrator to assign workspace access.</p>
          ))}
        {can('Contacts') && (
          <button className="btn mobile-create" onClick={create}>
            <Plus size={15} /> Create
          </button>
        )}
      </div>
    </div>
  )
}
