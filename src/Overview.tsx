import { useEffect, useState } from 'react'
import { ArrowUpRight, Check, ChevronLeft, ChevronRight, Mail, MessageSquare, Plus } from 'lucide-react'
import type { Message, PageProps, Section } from './model'
import { api, dayKey, initials, money } from './ui'
import './overview.css'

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
}: PageProps & { create: () => void; setup: () => void; website: () => void; theme: 'light' | 'dark' }) {
  const [offset, setOffset] = useState(0)
  const [selectedFilter, setFilter] = useState<Filter>('All')
  const dark = theme === 'dark'
  const today = new Date()
  const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset)
  const nextDate = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1)
  const active = data.stages.filter((s) => s.outcome === 'open')
  const totals = active.map((s) => {
    const deals = data.deals.filter((d) => d.stageId === s.id)
    return { ...s, count: deals.length, total: deals.reduce((sum, d) => sum + d.value, 0) }
  })
  const sum = totals.reduce((n, s) => n + s.total, 0)
  const open = totals.reduce((n, s) => n + s.count, 0)
  const tasks = data.tasks
    .filter((t) => t.assigneeId === me.id && !t.done)
    .sort((a, b) => (a.due || 'z').localeCompare(b.due || 'z'))
  const events = data.events
    .filter(
      (e) =>
        (e.shared || e.memberId === me.id) &&
        Date.parse(e.start) < nextDate.getTime() &&
        Date.parse(e.end) > date.getTime(),
    )
    .sort((a, b) => a.start.localeCompare(b.start))
  const paid = data.payments.filter((x) => x.status === 'paid')
  const openTasks = data.tasks.filter((t) => !t.done).length
  const time = (iso: string) =>
    new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  const can = (s: Section) => me.role === 'admin' || me.access.includes(s)
  const messages = useRecentMessages({ data, demo, me }, can('Inbox'))
  const available = filters.filter(([, section]) => can(section))
  const showLinks = available.length === 0 && !can('Pipeline')
  const otherSections = (['Contacts', 'Files', 'Payments', 'Social', 'Workflows'] as const).filter(can)
  const choices: Filter[] = ['All', ...available.map(([name]) => name)]
  const filter = choices.includes(selectedFilter) ? selectedFilter : 'All'
  const items = [
    {
      label: 'Open pipeline',
      value: money(sum),
      caption: open + ' open deal' + (open === 1 ? '' : 's'),
      section: 'Pipeline',
    },
    {
      label: 'Payments received',
      value: money(paid.reduce((n, p) => n + p.amount, 0)),
      caption: paid.length + ' completed',
      section: 'Payments',
    },
    {
      label: 'Projects',
      value: data.projects.length,
      caption: openTasks + ' open task' + (openTasks === 1 ? '' : 's'),
      section: 'Projects',
    },
    {
      label: 'My tasks',
      value: tasks.length,
      caption: tasks.filter((t) => t.due === dayKey(today)).length + ' due today',
      section: 'Projects',
    },
  ] as const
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
      <span>{time(event.start)}</span>
      <i style={{ background: ['#ca8751', '#8d9f94', '#948597'][index % 3] }} />
      <div className="overview-copy">
        <b>{event.title}</b>
        <small>
          {event.shared ? 'Team' : 'Personal'} · {time(event.start)} – {time(event.end)}
        </small>
      </div>
    </button>
  ))
  const taskRows = tasks.slice(0, 5).map((task) => (
    <div key={task.id} className="task-line">
      <button
        className="check-task"
        aria-label={'Complete ' + task.title}
        onClick={() =>
          save(
            { tasks: data.tasks.map((t) => (t.id === task.id ? { ...t, done: true } : t)) },
            'Task completed',
          )
        }
      >
        <Check size={13} />
      </button>
      <button className="overview-copy" style={{ textAlign: 'left' }} onClick={() => go('Projects', 'task:' + task.id)}>
        <b>{task.title}</b>
        <small>{data.projects.find((p) => p.id === task.projectId)?.name}</small>
      </button>
      {dark && <span className="queue-kind">Task</span>}
      <time>{task.due === dayKey(today) ? 'Today' : task.due || 'No due date'}</time>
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
    messages === null ? 'Unable to load messages.' : messages ? 'No messages yet.' : 'Loading messages…'
  const agendaEmpty = (
    <div className="empty">
      Your calendar is clear.
      <button className="btn small" onClick={() => go('Calendar')}>
        Open calendar
      </button>
    </div>
  )
  const showSchedule = can('Calendar') && (filter === 'All' || filter === 'Meetings')
  const scheduleHeading = offset === 0 ? 'Today’s agenda' : selectedDay
  const hasQueueItems =
    (can('Projects') && tasks.length) || (can('Calendar') && events.length) || previews?.length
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
          </div>
          <div className="metrics">
            {items
              .filter((x) => can(x.section))
              .map((x) => (
                <button key={x.label} className="metric" onClick={() => go(x.section)}>
                  <span>
                    {x.label}
                    <ArrowUpRight className="metric-arrow" size={15} />
                  </span>
                  <strong>{x.value}</strong>
                  <small>{x.caption}</small>
                </button>
              ))}
          </div>
        </div>
      </div>
      <div className="overview-body">
        {dark && available.length > 0 && (
          <section className="overview-block overview-queue">
            <div className="dash-head">
              <h2>Up next</h2>
              <div className="queue-links">
                {can('Projects') && projectsLink}
                {can('Inbox') && inboxLink}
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
                {can('Projects') && taskRows.slice(0, 2)}
                {can('Calendar') && agenda}
                {previews?.slice(0, 3)}
                {!hasQueueItems && (
                  <div className="empty">
                    {can('Inbox') && !messages ? emptyMessages : 'You’re caught up.'}
                  </div>
                )}
              </>
            )}
            {filter === 'Messages' &&
              (previews?.length ? previews : <div className="empty">{emptyMessages}</div>)}
            {filter === 'Tasks' &&
              can('Projects') &&
              (tasks.length ? taskRows : <div className="empty">You’re caught up.</div>)}
            {filter === 'Meetings' && can('Calendar') && (events.length ? agenda : agendaEmpty)}
          </section>
        )}
        <div className="overview-grid">
          {!dark && can('Calendar') && (
            <section className="overview-block">
              <div className="dash-head">
                <h2>{scheduleHeading}</h2>
                {dateControls}
              </div>
              {agenda.length ? agenda : agendaEmpty}
            </section>
          )}
          {!dark && can('Inbox') && (
            <section className="overview-block">
              <div className="dash-head">
                <h2>Inbox</h2>
                {inboxLink}
              </div>
              {previews?.length ? previews.slice(0, 3) : <div className="empty">{emptyMessages}</div>}
            </section>
          )}
          {can('Pipeline') && (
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
                          title={s.name + ' · ' + money(s.total)}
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
          )}
          {!dark && can('Projects') && (
            <section className="overview-block">
              <div className="dash-head">
                <h2>My tasks</h2>
                {projectsLink}
              </div>
              {tasks.length ? taskRows : <div className="empty">You’re caught up.</div>}
            </section>
          )}
        </div>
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
