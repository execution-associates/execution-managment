import { CalendarLinks, useCalendarLinks } from '../CalendarLinks'
import {
  CalendarNativeSync,
  saveNativeEvent,
  useNativeCalendars,
  type NativeEvent,
} from '../CalendarNativeSync'
import { hostedDemo } from '../AIConnections'
import { useEffect, useState, type FormEvent } from 'react'
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock3,
  FileText,
  Megaphone,
  Network,
  Plus,
  Users,
} from 'lucide-react'
import { newId, type CalendarEvent, type PageProps, type SocialPost } from '../model'
import { ProviderDialog, useIntegrationStatus } from '../ProviderDialog'
import { directKeys, type Provider } from '../providers'
import PublishingConnections from './PublishingConnections'
import {
  hostedSocialMediaId,
  isSocialPlatform,
  socialPlatforms,
  socialPostError,
  type SocialAccount,
} from '../social'
import { api, dayKey, Modal, PageHeader } from '../ui'
import { SocialComposer } from './SocialComposer'
import { useZoom, ZoomConnection, ZoomEvent } from './Zoom'
import './work.css'

const monthLabel = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' })
const dayLabel = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' })
const timeLabel = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const dateTimeLabel = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})
const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const postStatuses: Record<SocialPost['status'], { label: string; tone: string }> = {
  draft: { label: 'Draft', tone: '' },
  scheduled: { label: 'Scheduled', tone: 'blue' },
  publishing: { label: 'Publishing', tone: 'blue' },
  published: { label: 'Published', tone: 'green' },
  failed: { label: 'Failed', tone: 'red' },
  review: { label: 'Needs review', tone: 'brass' },
}

type Entry = { type: 'event'; value: NativeEvent } | { type: 'post'; value: SocialPost }
type CalendarProps = PageProps & { openId?: string; askPublisher?: (prompt: string) => void }

function localInput(value: string) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return (
    dayKey(date) +
    'T' +
    String(date.getHours()).padStart(2, '0') +
    ':' +
    String(date.getMinutes()).padStart(2, '0')
  )
}

function iso(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : date.toISOString()
}

function entryDate(entry: Entry) {
  return entry.type === 'post' ? entry.value.scheduledAt : entry.value.start
}

function entryTitle(entry: Entry) {
  return entry.type === 'post'
    ? entry.value.text.trim().replace(/\s+/g, ' ') || 'Untitled post'
    : entry.value.title
}

function entryTime(entry: Entry) {
  if (entry.type === 'event' && entry.value.allDay) return 'All day'
  const start = new Date(entryDate(entry))
  if (Number.isNaN(start.getTime())) return 'Unscheduled'
  if (entry.type === 'post' || !entry.value.end) return timeLabel.format(start)
  const end = new Date(entry.value.end)
  if (end <= start || Number.isNaN(end.getTime())) return timeLabel.format(start)
  return (dayKey(start) === dayKey(end) ? timeLabel : dateTimeLabel).formatRange(start, end)
}

function monthDays(month: Date) {
  const year = month.getFullYear()
  const index = month.getMonth()
  const offset = new Date(year, index, 1).getDay()
  const count = Math.ceil((offset + new Date(year, index + 1, 0).getDate()) / 7) * 7
  return Array.from({ length: count }, (_, day) => new Date(year, index, day - offset + 1))
}

function upsert<T extends { id: string }>(items: T[], value: T): T[] {
  return items.some((item) => item.id === value.id)
    ? items.map((item) => (item.id === value.id ? value : item))
    : [...items, value]
}

const demoAccounts = (Object.keys(socialPlatforms) as SocialAccount['platform'][]).map((platform) => ({
  id: 'sample-' + socialPlatforms[platform],
  platform,
  label: 'Sample ' + platform,
}))

function CalendarScreen({
  data,
  me,
  save,
  refresh,
  section,
  demo,
  openId,
  notify,
  askPublisher,
}: CalendarProps) {
  const social = section === 'Social'
  const today = new Date()
  const initialEvent = social ? undefined : data.events.find((event) => event.id === openId)
  const initialPost = social
    ? data.posts.find((p) => p.id === openId && ['failed', 'review'].includes(p.status))
    : undefined
  const [selected, setSelected] = useState(() => {
    const start =
      initialEvent?.start ??
      initialPost?.scheduledAt ??
      (openId?.startsWith('linked:') ? openId.slice(7, 17) + 'T12:00:00' : undefined)
    return start && Number.isFinite(Date.parse(start)) ? new Date(start) : today
  })
  const [month, setMonth] = useState(() => new Date(selected.getFullYear(), selected.getMonth(), 1))
  const [scope, setScope] = useState<'all' | 'personal' | 'team'>('all')
  const [editor, setEditor] = useState<Entry | null>(() =>
    initialEvent
      ? { type: 'event', value: initialEvent }
      : initialPost
        ? { type: 'post', value: initialPost }
        : null,
  )
  const [post, setPost] = useState<SocialPost | null>(() =>
    initialPost ? { ...initialPost, status: 'draft' } : null,
  )
  const [connecting, setConnecting] = useState<Provider | 'choose' | null>(null)
  const { status, reload } = useIntegrationStatus(social && !demo)
  const [liveAccounts, setLiveAccounts] = useState<SocialAccount[]>([])
  const [accountsError, setAccountsError] = useState('')
  const composio = Boolean(status?.configured.composio)
  const hasProvider = Boolean(
    directKeys.some((k) => status?.configured[k]) ||
    status?.configured.zernio ||
    status?.configured.adaptlypost ||
    status?.configured.robinreach,
  )
  const configured = composio || hasProvider
  const ready = demo || status?.socialEnabled === true
  const accounts: SocialAccount[] = demo ? demoAccounts : hasProvider ? liveAccounts : []
  const accountCount = accounts.length + Number(composio)
  useEffect(() => {
    if (!social || demo || !hasProvider) return
    let current = true
    setAccountsError('')
    setLiveAccounts([])
    void api<{ accounts: SocialAccount[]; errors?: string[] }>('integrations/social/accounts')
      .then((result) => {
        if (current) {
          setLiveAccounts(result.accounts)
          setAccountsError(result.errors?.join(' ') || '')
        }
      })
      .catch((error: Error) => {
        if (current) setAccountsError(error.message)
      })
    return () => {
      current = false
    }
  }, [demo, social, status])
  const [working, setWorking] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [verifiedOutcome, verifyOutcome] = useState(false)
  const [error, setError] = useState('')

  const [showLinks, setShowLinks] = useState(false)
  const days = monthDays(month)
  const links = useCalendarLinks(
    me.id,
    !social && !demo,
    new Date(+days[0] - 86400000),
    new Date(+days[days.length - 1] + 2 * 86400000),
  )
  const [showNative, setShowNative] = useState(false)
  const native = useNativeCalendars(
    me.id,
    !social && !demo && !hostedDemo,
    new Date(+days[0] - 86400000),
    new Date(+days[days.length - 1] + 2 * 86400000),
    notify,
  )
  const [opening, setOpening] = useState(openId?.startsWith('linked:') ? openId : '')
  useEffect(() => {
    if (!opening) return
    const item = links.events.find((e) => e.id === opening)
    if (item) {
      setOpening('')
      setSelected(new Date(item.start))
      setEditor({ type: 'event', value: item })
    }
  }, [opening, links.events])
  const entries: Entry[] = social
    ? data.posts.map((value) => ({ type: 'post', value }))
    : [...data.events, ...links.events, ...native.events]
        .filter((item) => scope === 'all' || (scope === 'personal' ? item.memberId === me.id : item.shared))
        .map((value) => ({ type: 'event', value }))
  const entriesByDay = new Map<string, Entry[]>()
  const unscheduled: Entry[] = []
  for (const entry of entries.sort((a, b) => entryDate(a).localeCompare(entryDate(b)))) {
    const start = new Date(entryDate(entry))
    if (Number.isNaN(start.getTime())) {
      unscheduled.push(entry)
      continue
    }
    const firstDay = dayKey(start)
    const end = entry.type === 'event' ? new Date(entry.value.end) : start
    for (const day of days) {
      const key = dayKey(day)
      if (key !== firstDay && (day <= start || day >= end || Number.isNaN(end.getTime()))) continue
      const items = entriesByDay.get(key) ?? []
      items.push(entry)
      entriesByDay.set(key, items)
    }
  }
  const selectedKey = dayKey(selected)
  const todayKey = dayKey(today)
  const agenda = entriesByDay.get(selectedKey) ?? []
  const newItemLabel = social ? 'New post' : 'New event'
  const viewedPost =
    editor?.type === 'post'
      ? (data.posts.find((item) => item.id === editor.value.id) ?? editor.value)
      : undefined
  const editable =
    !!editor &&
    (editor.type === 'event'
      ? (!editor.value.source || !!editor.value.native?.editable) && editor.value.memberId === me.id
      : !['published', 'publishing', 'review'].includes(viewedPost!.status))
  const connected =
    post?.provider && post.provider !== 'composio'
      ? accounts.some(
          ({ id, platform, provider }) =>
            id === post.accountId && platform === post.platform && (provider ?? 'zernio') === post.provider,
        )
      : Boolean(post?.platform === 'LinkedIn' && composio)
  const scheduleUnavailable =
    !post || !isSocialPlatform(post.platform)
      ? 'Save this post for planning.'
      : !ready
        ? 'Scheduled publishing is paused or unavailable.'
        : !connected
          ? 'Choose a connected publishing account to schedule.'
          : ''
  const timeZone = new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' })
    .formatToParts(selected)
    .find((part) => part.type === 'timeZoneName')?.value

  function selectDay(date: Date) {
    setSelected(date)
    setMonth(new Date(date.getFullYear(), date.getMonth(), 1))
  }

  function shiftMonth(amount: number) {
    selectDay(new Date(month.getFullYear(), month.getMonth() + amount, 1))
  }

  function open(entry: Entry) {
    verifyOutcome(false)
    setError('')
    setConfirmRemove(false)
    setEditor(entry)
    if (entry.type === 'post') {
      setPost({
        ...entry.value,
        status: entry.value.status === 'scheduled' ? 'scheduled' : 'draft',
      })
    }
  }

  function create() {
    const start = iso(selectedKey + 'T09:00')
    if (social) {
      const linkedinAccounts = accounts.filter(({ platform }) => platform === 'LinkedIn')
      open({
        type: 'post',
        value: {
          id: newId(),
          text: '',
          platform: 'LinkedIn',
          scheduledAt: start,
          status: 'draft',
          fileId: '',
          provider:
            linkedinAccounts.length || !composio
              ? linkedinAccounts.length === 1
                ? (linkedinAccounts[0].provider ?? 'zernio')
                : 'zernio'
              : 'composio',
          accountId: linkedinAccounts.length === 1 ? linkedinAccounts[0].id : undefined,
        },
      })
      return
    }
    open({
      type: 'event',
      value: {
        id: newId(),
        title: '',
        start,
        end: iso(selectedKey + 'T10:00'),
        memberId: me.id,
        shared: scope === 'team',
        notes: '',
      },
    })
  }

  function close() {
    if (working) return
    setEditor(null)
    setError('')
    setConfirmRemove(false)
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editor || !editable || working || uploading) return
    if (post?.platform === 'TikTok' && !connected) {
      setError('Connect AdaptlyPost, RobinReach or Zernio and choose a TikTok account first.')
      return
    }
    const fields = new FormData(event.currentTarget)
    const field = (name: string) => String(fields.get(name) ?? '').trim()
    setError('')
    setWorking(true)
    try {
      if (editor.type === 'event') {
        const start = iso(field('start'))
        const end = iso(field('end'))
        const title = field('title')
        if (!title || !start || !end || start >= end) {
          setError('Enter an event title and an end time after the start time.')
          return
        }
        if (editor.value.native) {
          try {
            await saveNativeEvent(editor.value, { title, start, end })
            notify('Event saved in ' + editor.value.source)
            selectDay(new Date(start))
            setEditor(null)
          } catch (cause) {
            setError((cause as Error).message)
          }
          native.refresh()
          return
        }
        const next: CalendarEvent = {
          ...editor.value,
          title,
          start,
          end,
          shared: fields.has('shared'),
          notes: field('notes'),
        }
        if (await save({ events: upsert(data.events, next) }, 'Event saved')) {
          selectDay(new Date(start))
          if (scope === 'team' && !next.shared) setScope('personal')
          try {
            if (await zoom.sync(editor.value, next, fields.has('zoom'))) {
              setEditor({ type: 'event', value: next })
              return
            }
          } catch (cause) {
            setEditor({ type: 'event', value: next })
            setError('Event saved. ' + (cause as Error).message)
            return
          }
          setEditor(null)
        }
      } else if (post) {
        const scheduledAt = iso(field('scheduledAt'))
        const next: SocialPost = {
          id: post.id,
          text: post.text.trim(),
          scheduledAt,
          platform: post.platform,
          status: post.status,
          fileId: post.fileId,
          provider: post.provider,
          accountId: post.accountId,
          ...(post.mediaUrl?.trim()
            ? { mediaUrl: post.mediaUrl.trim(), mediaApproved: !!post.mediaApproved }
            : {}),
          ...(post.platform === 'TikTok' && post.tiktok ? { tiktok: post.tiktok } : {}),
        }
        if (!next.text && !next.mediaUrl && !next.fileId) {
          setError('Enter post text or add media.')
          return
        }
        if (post.status === 'scheduled') {
          const validation = scheduleUnavailable || socialPostError(next, [location.origin])
          if (validation) {
            setError(validation)
            return
          }
          if (!scheduledAt || Date.parse(scheduledAt) <= Date.now()) {
            setError('Select a future publishing time.')
            return
          }
        }
        if (
          await save(
            { posts: upsert(data.posts, next) },
            post.status === 'scheduled' ? `${post.platform} post scheduled` : 'Draft saved',
          )
        ) {
          if (scheduledAt) selectDay(new Date(scheduledAt))
          setEditor(null)
        }
      }
    } finally {
      setWorking(false)
    }
  }

  async function remove() {
    if (!editor || !editable || working) return
    setWorking(true)
    try {
      if (editor.type === 'event' && editor.value.native) {
        try {
          await saveNativeEvent(editor.value, null)
          notify('Event removed from ' + editor.value.source)
          setEditor(null)
        } catch (cause) {
          setError((cause as Error).message)
        }
        native.refresh()
        return
      }
      const id = editor.value.id
      const patch =
        editor.type === 'post'
          ? { posts: data.posts.filter((item) => item.id !== id) }
          : { events: data.events.filter((item) => item.id !== id) }
      if (await save(patch, editor.type === 'post' ? 'Post removed' : 'Event removed')) setEditor(null)
    } finally {
      setWorking(false)
    }
  }

  async function resolveReview(restore: boolean) {
    if (!verifiedOutcome || working || viewedPost?.status !== 'review') return
    setWorking(true)
    try {
      const posts = data.posts.filter((p) => p.id !== viewedPost.id)
      // Preserve the original attempt ID in the delivery log. Reset all
      // publishing consent, so even a restored draft needs a fresh review.
      if (restore) {
        const { url, error, tiktok, mediaApproved, ...original } = viewedPost
        posts.push({ ...original, id: newId(), status: 'draft', scheduledAt: '' })
      }
      if (await save({ posts }, restore ? 'Returned to unscheduled drafts' : 'Review removed'))
        setEditor(null)
    } finally {
      setWorking(false)
    }
  }

  function agendaItem(entry: Entry) {
    const post = entry.type === 'post' ? entry.value : null
    const event = entry.type === 'event' ? entry.value : null
    return (
      <button key={entry.value.id} className="work-agenda-item" onClick={() => open(entry)}>
        <strong className="work-truncate">{entryTitle(entry)}</strong>
        <span className="work-small work-muted">{entryTime(entry)}</span>
        {post && (
          <span className="work-inline work-inline-wrap">
            <span className="work-badge">{post.platform}</span>
            <span className="work-badge" data-tone={postStatuses[post.status].tone}>
              {postStatuses[post.status].label}
            </span>
          </span>
        )}
        {event?.source && <span className="work-small work-muted">{event.source}</span>}
        {event?.shared && (
          <span className="work-inline work-micro work-muted">
            <Users size={12} />{' '}
            {data.members.find((member) => member.id === event.memberId)?.name || 'Team event'}
          </span>
        )}
      </button>
    )
  }

  const existing =
    editor &&
    (editor.type === 'post'
      ? data.posts.some((item) => item.id === editor.value.id)
      : !!editor.value.source || data.events.some((item) => item.id === editor.value.id))
  const zoom = useZoom(
    !social && !demo,
    existing && editor?.type === 'event' && !editor.value.source ? editor.value.id : undefined,
    notify,
  )

  return (
    <div className="work-page">
      <PageHeader
        title={social ? 'Social calendar' : 'Calendar'}
        description={
          social
            ? 'Plan posts, attach media, and track publishing.'
            : 'Keep personal appointments and team events in one place.'
        }
        actions={
          <>
            {!social && !demo && !hostedDemo && (
              <button className="btn" onClick={() => setShowLinks(true)}>
                <Network size={16} /> Calendar sync
              </button>
            )}
            {!social && !demo && !hostedDemo && (
              <button className="btn" onClick={() => setShowNative(true)}>
                <CalendarDays size={16} /> Google &amp; Microsoft
                {native.attention && <span className="work-badge">Review</span>}
              </button>
            )}
            {!social && !demo && <ZoomConnection zoom={zoom} notify={notify} admin={me.role === 'admin'} />}
            {social && me.role === 'admin' && (
              <button className="btn" onClick={() => setConnecting('choose')}>
                <Network />
                {configured ? 'Manage accounts' : 'Connect accounts'}
              </button>
            )}
            <button className="btn primary" onClick={create}>
              <Plus size={16} /> {newItemLabel}
            </button>
          </>
        }
      />
      {showLinks && <CalendarLinks links={links} close={() => setShowLinks(false)} />}
      {links.warning && <p role="alert">{links.warning}</p>}
      {showNative && (
        <CalendarNativeSync
          calendars={native}
          admin={me.role === 'admin'}
          close={() => setShowNative(false)}
          synced={() => void refresh()}
        />
      )}
      {native.warning && <p role="alert">{native.warning}</p>}
      <div className="work-toolbar">
        {!social ? (
          <div className="work-tabs" aria-label="Calendar visibility">
            <button aria-pressed={scope === 'all'} onClick={() => setScope('all')}>
              All events
            </button>
            <button aria-pressed={scope === 'personal'} onClick={() => setScope('personal')}>
              My calendar
            </button>
            <button aria-pressed={scope === 'team'} onClick={() => setScope('team')}>
              Team calendar
            </button>
          </div>
        ) : (
          <span className="work-muted work-small work-inline">
            <Megaphone size={14} aria-hidden="true" />
            {demo ? (
              'Demo scheduling'
            ) : status === undefined ? (
              'Checking publishing connections'
            ) : status === null ? (
              <>
                Unable to check publishing connections{' '}
                <button className="link" onClick={reload}>
                  Try again
                </button>
              </>
            ) : accountsError ? (
              <>
                {accountsError}{' '}
                <button className="link" onClick={reload}>
                  Try again
                </button>
              </>
            ) : configured && ready ? (
              `${accountCount} publishing account${accountCount === 1 ? '' : 's'} available`
            ) : configured ? (
              'Scheduled publishing paused on server'
            ) : (
              'No publishing connection'
            )}
          </span>
        )}
        {social && !demo && (
          <button
            className="link"
            onClick={() => {
              void refresh()
              reload()
            }}
          >
            Refresh publishing
          </button>
        )}
        {timeZone && (
          <span className="work-muted work-small work-inline">
            <Clock3 size={14} aria-hidden="true" /> {timeZone}
          </span>
        )}
      </div>

      <div className="work-calendar-layout">
        <section
          className="work-panel"
          aria-label={social ? 'Social calendar month view' : 'Calendar month view'}
        >
          <div className="work-calendar-nav">
            <h2 aria-live="polite">{monthLabel.format(month)}</h2>
            <div className="work-inline">
              <button className="work-button" onClick={() => selectDay(today)}>
                Today
              </button>
              <button className="work-icon-button" aria-label="Previous month" onClick={() => shiftMonth(-1)}>
                <ChevronLeft size={17} />
              </button>
              <button className="work-icon-button" aria-label="Next month" onClick={() => shiftMonth(1)}>
                <ChevronRight size={17} />
              </button>
            </div>
          </div>
          <div className="work-calendar-grid">
            {weekdays.map((day) => (
              <div className="work-calendar-weekday" key={day}>
                {day}
              </div>
            ))}
            {days.map((date) => {
              const key = dayKey(date)
              const items = entriesByDay.get(key) ?? []
              return (
                <button
                  key={key}
                  className="work-calendar-day"
                  aria-pressed={key === selectedKey}
                  aria-label={dayLabel.format(date) + ', ' + items.length + (social ? ' posts' : ' events')}
                  data-outside={date.getMonth() !== month.getMonth()}
                  onClick={() => selectDay(date)}
                >
                  <span className="work-calendar-date" data-today={key === todayKey}>
                    {date.getDate()}
                  </span>
                  {items.slice(0, 2).map((entry) => (
                    <span
                      key={entry.value.id}
                      className="work-calendar-event work-truncate"
                      data-tone={
                        entry.type === 'post'
                          ? postStatuses[entry.value.status].tone
                          : entry.value.shared
                            ? 'brass'
                            : 'blue'
                      }
                    >
                      {entryTitle(entry)}
                    </span>
                  ))}
                  {items.length > 2 && <span className="work-calendar-more">+{items.length - 2} more</span>}
                </button>
              )
            })}
          </div>
        </section>

        <div className="work-project-detail">
          <section className="work-panel">
            <div className="work-panel-head">
              <div>
                <h2>{dayLabel.format(selected)}</h2>
                <p>
                  {agenda.length}{' '}
                  {social
                    ? agenda.length === 1
                      ? 'post'
                      : 'posts'
                    : agenda.length === 1
                      ? 'event'
                      : 'events'}
                </p>
              </div>
              <button className="work-icon-button" onClick={create} aria-label={newItemLabel}>
                <Plus size={16} />
              </button>
            </div>
            <div className="work-panel-body work-agenda">
              {agenda.length ? (
                agenda.map(agendaItem)
              ) : (
                <div className="work-empty">
                  <CalendarDays size={21} />
                  <p>Nothing planned for this day.</p>
                </div>
              )}
            </div>
          </section>
          {social && unscheduled.length > 0 && (
            <section className="work-panel">
              <div className="work-panel-head">
                <h2>Unscheduled posts</h2>
                <span className="work-badge">{unscheduled.length}</span>
              </div>
              <div className="work-panel-body work-agenda">{unscheduled.map(agendaItem)}</div>
            </section>
          )}
        </div>
      </div>

      {editor && (
        <Modal
          title={existing ? (editor.type === 'post' ? 'Post details' : 'Event details') : newItemLabel}
          onClose={close}
        >
          {editable ? (
            <form onSubmit={(event) => void submit(event)}>
              <div className="form-grid">
                {editor.type === 'event' ? (
                  <>
                    <label className="field span-2">
                      Title
                      <input name="title" defaultValue={editor.value.title} required autoFocus />
                    </label>
                    <label className="field">
                      Starts
                      <input
                        name="start"
                        type="datetime-local"
                        defaultValue={localInput(editor.value.start)}
                        required
                      />
                    </label>
                    <label className="field">
                      Ends
                      <input
                        name="end"
                        type="datetime-local"
                        defaultValue={localInput(editor.value.end)}
                        required
                      />
                    </label>
                    {editor.value.native ? (
                      <p className="work-small work-muted span-2">
                        Saved in your {editor.value.source}. Only you can see it here.
                      </p>
                    ) : (
                      <>
                        <label className="field span-2">
                          Notes
                          <textarea name="notes" rows={3} defaultValue={editor.value.notes} />
                        </label>
                        <label className="work-inline work-small span-2">
                          <input name="shared" type="checkbox" defaultChecked={editor.value.shared} /> Share
                          with the team
                        </label>
                        {!demo && (
                          <ZoomEvent
                            key={editor.value.id}
                            zoom={zoom}
                            event={editor.value}
                            owner
                            notify={notify}
                            working={working}
                            setWorking={setWorking}
                          />
                        )}
                      </>
                    )}
                  </>
                ) : (
                  post && (
                    <>
                      {existing && (
                        <div className="span-2">
                          <span className="work-badge" data-tone={postStatuses[editor.value.status].tone}>
                            {postStatuses[editor.value.status].label}
                          </span>
                          {editor.value.error && (
                            <p className="work-small work-muted work-prewrap">{editor.value.error}</p>
                          )}
                        </div>
                      )}
                      <SocialComposer
                        key={post.id}
                        post={post}
                        change={setPost}
                        setUploading={setUploading}
                        accounts={accounts}
                        composio={composio}
                        demo={demo}
                        unavailable={scheduleUnavailable}
                        files={data.files.filter(
                          (file) =>
                            file.type.startsWith('image/') ||
                            file.type.startsWith('video/') ||
                            file.id === post.fileId,
                        )}
                      />
                      {me.role === 'admin' && !demo && (
                        <div className="span-2">
                          <button className="btn" type="button" onClick={() => setConnecting('choose')}>
                            Connect accounts
                          </button>
                        </div>
                      )}
                      <label className="field">
                        Status
                        <select
                          aria-label="Status"
                          value={post.status}
                          onChange={(event) =>
                            setPost({ ...post, status: event.target.value as 'draft' | 'scheduled' })
                          }
                        >
                          <option value="draft">Draft</option>
                          <option value="scheduled" disabled={!!scheduleUnavailable}>
                            Scheduled
                          </option>
                        </select>
                      </label>
                      <label className="field">
                        {post.status === 'scheduled' ? 'Publish time' : 'Planned time'}
                        <input
                          name="scheduledAt"
                          type="datetime-local"
                          defaultValue={localInput(editor.value.scheduledAt)}
                          required={post.status === 'scheduled'}
                        />
                      </label>
                    </>
                  )
                )}
                {error && (
                  <p className="work-error span-2" role="alert">
                    {error}
                  </p>
                )}
              </div>
              {confirmRemove && (
                <p className="work-small work-error" role="alert">
                  Remove this {editor.type === 'post' ? 'post' : 'event'}?
                </p>
              )}
              <div className="modal-actions">
                {existing && (
                  <button
                    className="btn"
                    type="button"
                    disabled={working || uploading || (editor.type === 'event' && !!zoom.status?.meeting)}
                    onClick={() => {
                      if (confirmRemove) void remove()
                      else setConfirmRemove(true)
                    }}
                  >
                    {confirmRemove ? 'Confirm removal' : 'Remove'}
                  </button>
                )}
                <button className="btn" type="button" disabled={working} onClick={close}>
                  Cancel
                </button>
                {!confirmRemove && (
                  <button
                    className="btn primary"
                    type="submit"
                    disabled={working || uploading || (post?.platform === 'TikTok' && !connected)}
                  >
                    {working
                      ? 'Saving…'
                      : editor.type === 'event'
                        ? 'Save event'
                        : post?.status === 'scheduled'
                          ? 'Schedule post'
                          : 'Save draft'}
                  </button>
                )}
              </div>
            </form>
          ) : (
            <>
              <div className="work-project-detail">
                <div className="work-inline work-inline-wrap">
                  <span className="work-badge">
                    {editor.type === 'post' ? editor.value.platform : editor.value.source || 'Team event'}
                  </span>
                  {viewedPost && (
                    <span className="work-badge" data-tone={postStatuses[viewedPost.status].tone}>
                      {postStatuses[viewedPost.status].label}
                    </span>
                  )}
                  <span className="work-small work-muted">{entryTime(editor)}</span>
                </div>
                <p className="work-prewrap">
                  {editor.type === 'post' ? viewedPost?.text : editor.value.title}
                </p>
                {editor.type === 'event' && editor.value.source && (
                  <p className="work-small work-muted">
                    {dayLabel.format(new Date(editor.value.start))} · {editor.value.busy ? 'Busy' : 'Free'} ·
                    Read only
                  </p>
                )}
                {editor.type === 'event' && editor.value.notes && (
                  <p className="work-small work-muted work-prewrap">{editor.value.notes}</p>
                )}
                {editor.type === 'event' && !demo && !editor.value.native && (
                  <ZoomEvent
                    key={editor.value.id}
                    zoom={zoom}
                    event={editor.value}
                    owner={false}
                    notify={notify}
                    working={working}
                    setWorking={setWorking}
                  />
                )}
                {editor.type === 'post' && editor.value.fileId && (
                  <p className="work-small work-inline">
                    <FileText size={14} />{' '}
                    {data.files.find((file) => file.id === editor.value.fileId)?.name || 'Attached media'}
                  </p>
                )}
                {viewedPost?.mediaUrl && (
                  <p className="work-small work-inline">
                    <FileText size={14} />{' '}
                    {hostedSocialMediaId(viewedPost.mediaUrl) ? (
                      <a
                        className="link"
                        href={'/api/social/media/' + hostedSocialMediaId(viewedPost.mediaUrl)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Uploaded media
                      </a>
                    ) : (
                      'Linked media'
                    )}
                  </p>
                )}
                {viewedPost?.error && <p className="work-small work-muted">{viewedPost.error}</p>}
                {viewedPost?.url && (
                  <a className="link" href={viewedPost.url} target="_blank" rel="noreferrer">
                    View published post
                  </a>
                )}
                {viewedPost?.provider === 'zernio' && (
                  <a className="link" href="https://zernio.com/dashboard" target="_blank" rel="noreferrer">
                    Open Zernio
                  </a>
                )}
                {viewedPost?.status === 'review' && (
                  <>
                    <p>
                      Check the publishing account before trying again. A previous attempt may have gone live.
                      Removing this record does not remove a live post.
                    </p>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={verifiedOutcome}
                        onChange={(e) => verifyOutcome(e.target.checked)}
                      />
                      I checked the original publishing result
                    </label>
                    <div className="work-inline work-inline-wrap">
                      <button
                        className="btn"
                        disabled={working || !verifiedOutcome}
                        onClick={() => void resolveReview(false)}
                      >
                        Remove review
                      </button>
                      <button
                        className="btn primary"
                        disabled={working || !verifiedOutcome}
                        onClick={() => void resolveReview(true)}
                      >
                        Return to drafts
                      </button>
                    </div>
                  </>
                )}
              </div>
              <div className="modal-actions">
                <button className="btn" onClick={close}>
                  Close
                </button>
              </div>
            </>
          )}
        </Modal>
      )}
      {connecting === 'choose' && (
        <PublishingConnections
          status={status}
          demo={demo}
          choose={setConnecting}
          close={() => setConnecting(null)}
          ask={askPublisher}
        />
      )}
      {connecting && connecting !== 'choose' && (
        <ProviderDialog
          provider={connecting}
          demo={demo}
          me={me}
          notify={notify}
          onSaved={reload}
          onClose={() => setConnecting(null)}
        />
      )}
    </div>
  )
}

export default function Calendar(props: CalendarProps) {
  return <CalendarScreen key={props.section} {...props} />
}
