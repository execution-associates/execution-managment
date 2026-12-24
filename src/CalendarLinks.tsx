import { useEffect, useState, useCallback } from 'react'
import { api, Modal, Field } from './ui'
import { CalendarSync } from './CalendarSync'
import type { CalendarEvent } from './model'

export type VisibleEvent = CalendarEvent & { source?: string; allDay?: boolean; busy?: boolean }
type Source = {
  id: string
  kind: string
  name: string
  count?: number
  available: boolean
  fallback?: boolean
}
type CalendarData = { published: boolean; sources: Source[]; events: VisibleEvent[] }
const empty: CalendarData = { published: false, sources: [], events: [] }

export function useCalendarLinks(member: string, enabled: boolean, start: Date, end: Date) {
  const [result, setResult] = useState<{ query: string; data: CalendarData }>()
  const [failure, setFailure] = useState('')
  const [pending, setPending] = useState(false)
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision((r) => r + 1), [])
  const query = enabled ? 'calendar-links?from=' + start.toISOString() + '&to=' + end.toISOString() : ''
  useEffect(() => {
    if (!query) return
    const controller = new AbortController()
    const reload = () => {
      if (!document.hidden) refresh()
    }
    setPending(true)
    api<CalendarData>(query, undefined, 'GET', controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return
        setFailure('')
        setResult({ query: member + query, data })
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setFailure('Calendar refresh failed. Check source calendars before booking.')
      })
      .finally(() => {
        if (!controller.signal.aborted) setPending(false)
      })
    const t = setInterval(reload, 300000)
    document.addEventListener('visibilitychange', reload)
    return () => {
      clearInterval(t)
      controller.abort()
      document.removeEventListener('visibilitychange', reload)
    }
  }, [query, member, revision, refresh])
  const data = result?.query === member + query ? result.data : empty
  const events = data.events.map((e) => ({
    ...e,
    memberId: member,
    shared: false,
    ...(e.allDay ? { start: e.start + 'T00:00:00', end: e.end + 'T00:00:00' } : {}),
  }))
  const warning =
    enabled && (failure || data.sources.some((s) => !s.available))
      ? failure || 'Some calendars are unavailable or stale. Confirm times at the source before booking.'
      : ''
  return { ...data, events, refresh, warning, pending }
}

export function CalendarLinks({
  links,
  close,
}: {
  links: ReturnType<typeof useCalendarLinks>
  close: () => void
}) {
  const [upload, setUpload] = useState(false)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [link, setLink] = useState('')
  const [confirm, setConfirm] = useState('')
  async function run(body: Record<string, unknown>, message: string, form?: HTMLFormElement) {
    setBusy(true)
    setStatus('')
    setError('')
    try {
      const res = await api<{ url?: string }>('calendar-links', body)
      if (res.url) setLink(res.url)
      if (body.action === 'revoke') setLink('')
      form?.reset()
      setConfirm('')
      setStatus(message)
      links.refresh()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title="Calendar sync" onClose={close}>
      <div className="stack calendar-links">
        <p>
          Linked calendars refresh every five minutes while this page is open. Edit events in the original
          calendar. File imports are private, read-only copies.
        </p>
        {links.sources.map((s) => (
          <div key={s.id} className="work-inline work-inline-wrap">
            <div style={{ flex: '1 1 160px', overflowWrap: 'anywhere' }}>
              <strong>{s.name}</strong>
              <div className="work-small work-muted">
                {s.kind}
                {s.count !== undefined ? ' · ' + s.count + ' saved entries' : ''} ·{' '}
                {s.fallback
                  ? 'Showing saved copy'
                  : !s.available
                    ? 'Unavailable'
                    : s.kind === 'File'
                      ? 'Imported'
                      : 'Connected'}
              </div>
            </div>
            {confirm === s.id ? (
              <>
                <button className="btn small" onClick={() => setConfirm('')}>
                  Cancel
                </button>
                <button
                  className="btn small"
                  disabled={busy}
                  onClick={() =>
                    void run({ action: 'remove', id: s.id }, 'Calendar removed from this CRM account.')
                  }
                >
                  Confirm removal
                </button>
              </>
            ) : (
              <button className="btn small" disabled={busy} onClick={() => setConfirm(s.id)}>
                Remove
              </button>
            )}
            {confirm === s.id && (
              <small>
                Remove this calendar and its saved copy from the CRM? The original calendar stays unchanged.
              </small>
            )}
          </div>
        ))}
        <div className="work-inline work-inline-wrap">
          <button className="btn small" disabled={links.pending} onClick={links.refresh}>
            {links.pending ? 'Refreshing…' : 'Refresh now'}
          </button>
          <button
            className="btn small"
            onClick={() => {
              setUpload(!upload)
              setError('')
              setStatus('')
            }}
          >
            {upload ? 'Use a private link' : 'Import .ics file'}
          </button>
        </div>
        <form
          key={String(upload)}
          className="stack"
          onSubmit={async (e) => {
            e.preventDefault()
            const form = e.currentTarget,
              data = new FormData(form),
              name = data.get('name')
            if (upload) {
              const f = data.get('file')
              if (!(f instanceof File) || !f.size || f.size > 5000000)
                return setError('Select an .ics file up to 5 MB.')
              try {
                await run(
                  { action: 'import', name, text: await f.text() },
                  'Calendar imported. No invitations sent.',
                  form,
                )
              } catch {
                setError('Could not open the file.')
              }
            } else await run({ action: 'subscribe', name, url: data.get('url') }, 'Calendar connected.', form)
          }}
        >
          <Field label="Calendar name">
            <input name="name" required maxLength={80} placeholder="My calendar" />
          </Field>
          {upload ? (
            <Field label="iCalendar file">
              <input
                required
                name="file"
                type="file"
                accept=".ics,text/calendar"
                style={{ maxWidth: '100%' }}
              />
            </Field>
          ) : (
            <>
              <Field label="Private calendar link">
                <input required type="password" autoComplete="off" name="url" placeholder="https://…" />
              </Field>
              <small>
                Use a Google Calendar iCal link or an HTTPS .ics link from a calendar host allowed by your
                administrator. Keep private links secret.
              </small>
            </>
          )}
          <button className="btn primary" disabled={busy}>
            {upload ? 'Import calendar' : 'Connect calendar'}
          </button>
        </form>
        {status && <p role="status">{status}</p>}
        {error && <p role="alert">{error}</p>}
        <hr style={{ border: 0, borderTop: '1px solid var(--line)', width: '100%' }} />
        <CalendarSync changed={links.refresh} />
        <hr style={{ border: 0, borderTop: '1px solid var(--line)', width: '100%' }} />
        <strong>Show my CRM events in another calendar</strong>
        <small>
          Anyone with this link can read the titles, dates and notes of events you own in the CRM. It excludes
          imported and subscribed calendars to prevent duplicates. Add the link by URL in your other calendar.
        </small>
        <div className="work-inline work-inline-wrap">
          <button
            className="btn small"
            disabled={busy || links.pending}
            onClick={() => void run({ action: links.published ? 'copy' : 'publish' }, 'Private link ready.')}
          >
            {links.published ? 'Show private link' : 'Create private link'}
          </button>
          {links.published && (
            <button
              className="btn small"
              disabled={busy}
              onClick={() =>
                confirm === 'revoke' ? void run({ action: 'revoke' }, 'Link revoked.') : setConfirm('revoke')
              }
            >
              {confirm === 'revoke' ? 'Confirm revocation' : 'Revoke link'}
            </button>
          )}
        </div>
        {link && (
          <>
            <input aria-label="Private CRM feed" readOnly value={link} onFocus={(e) => e.target.select()} />
            <button
              className="btn"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(link)
                  setStatus('Private link copied.')
                } catch {
                  setError('Select the private link and copy it manually.')
                }
              }}
            >
              Copy private link
            </button>
          </>
        )}
      </div>
    </Modal>
  )
}
