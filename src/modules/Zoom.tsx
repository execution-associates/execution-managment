import { useEffect, useState } from 'react'
import { Copy, Video } from 'lucide-react'
import { api, Modal } from '../ui'
import type { CalendarEvent } from '../model'

type Status = {
  configured: boolean
  connected: boolean
  stored: boolean
  meeting: { joinUrl: string | null; stale: boolean; review: boolean } | null
}

export function useZoom(enabled: boolean, eventId: string | undefined, notify: (message: string) => void) {
  const [result, setResult] = useState<{ id?: string; data: Status }>()
  const [version, reload] = useState(0)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!enabled) return
    let active = true
    setError('')
    setResult(undefined)
    void api<Status>('zoom' + (eventId ? '?event=' + encodeURIComponent(eventId) : ''))
      .then((data) => {
        if (active) setResult({ id: eventId, data })
      })
      .catch((e: Error) => {
        if (active) setError(e.message)
      })
    return () => {
      active = false
    }
  }, [enabled, eventId, version])
  useEffect(() => {
    if (!enabled) return
    const url = new URL(location.href)
    const outcome = url.searchParams.get('zoom')
    if (!outcome) return
    url.searchParams.delete('zoom')
    history.replaceState(history.state, '', url.href)
    notify(
      outcome === 'connected'
        ? 'Zoom connected'
        : 'Zoom connection failed. Check the app permissions and try again.',
    )
  }, [enabled, notify])
  const status = enabled && result?.id === eventId ? result?.data : undefined
  const refresh = () => reload((n) => n + 1)
  async function sync(previous: CalendarEvent, next: CalendarEvent, create: boolean) {
    const linked = status?.meeting
    const changed =
      previous.title !== next.title || previous.start !== next.start || previous.end !== next.end
    if (!create && (!linked || linked.review || !(changed || linked.stale))) return false
    try {
      if (!status?.connected)
        throw new Error('Reconnect Zoom and save this event again to update the meeting.')
      await api('zoom', { eventId: next.id, action: create ? 'create' : 'update' })
      notify(create ? 'Zoom meeting created' : 'Zoom meeting updated')
      return create
    } finally {
      refresh()
    }
  }
  return { status, refresh, sync, error }
}

type ZoomProps = { zoom: ReturnType<typeof useZoom>; notify: (message: string) => void }
const guide = 'https://github.com/execution-associates/execution-managment/blob/main/docs/zoom.md'
export function ZoomConnection({ zoom, notify, admin }: ZoomProps & { admin: boolean }) {
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { status } = zoom
  const callback = location.origin + '/api/zoom/callback'
  async function connect(disconnect = false) {
    setBusy(true)
    setError('')
    try {
      if (disconnect) {
        const { revoked } = await api<{ revoked: boolean }>('zoom', { action: 'disconnect' })
        zoom.refresh()
        setShow(false)
        notify(
          revoked
            ? 'Zoom disconnected'
            : 'Disconnected locally. Remove the app in Zoom to finish revoking access.',
        )
      } else {
        const response = await api<{ url: string }>('zoom', { action: 'connect' })
        location.assign(response.url)
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <button
        className="btn"
        onClick={() => {
          setShow(true)
          setError('')
        }}
      >
        <Video size={16} />
        {status?.connected ? 'Manage Zoom' : 'Connect Zoom'}
      </button>
      {show && (
        <Modal title="Zoom meetings" onClose={() => setShow(false)}>
          <div className="stack">
            <p>
              Schedule a Zoom meeting with your own account. Only the event title and time go to Zoom. Anyone
              who can see the event can copy its participant link.
            </p>
            {status?.connected && (
              <p>
                Connected. Choose “Add Zoom meeting” when you save an event. Disconnecting leaves existing
                meetings and links in place.
              </p>
            )}
            {status &&
              !status.configured &&
              (admin ? (
                <>
                  <p>
                    Set up a user-managed Zoom OAuth app once for this installation. Each host can then
                    connect their own account.
                  </p>
                  <label className="field">
                    Redirect URL
                    <input readOnly value={callback} onFocus={(e) => e.target.select()} />
                  </label>
                  <a className="link" href={guide} target="_blank" rel="noreferrer">
                    View setup guide
                  </a>
                  <button
                    className="btn"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(
                          'Help me configure Zoom on my Execution Managment installation following ' +
                            guide +
                            '. Walk me through creating a user-managed OAuth app with redirect URL ' +
                            callback +
                            ' and storing the credentials privately on my server. Preserve existing secrets and routes. Never ask me to paste credentials into chat. Ask before deploying.',
                        )
                        notify('Setup prompt copied')
                      } catch {
                        setError('Clipboard unavailable. Follow the setup guide instead.')
                      }
                    }}
                  >
                    <Copy size={15} /> Copy setup prompt for my AI
                  </button>
                </>
              ) : (
                <p>Ask your administrator to enable Zoom for this installation.</p>
              ))}
            {status?.configured && (
              <button className="btn primary" disabled={busy} onClick={() => void connect()}>
                {status.connected ? 'Reconnect Zoom' : 'Continue to Zoom'}
              </button>
            )}
            {status?.stored && (
              <button className="btn" disabled={busy} onClick={() => void connect(true)}>
                Disconnect my Zoom account
              </button>
            )}
            {(error || zoom.error) && (
              <p role="alert" className="work-error">
                {error || zoom.error}
              </p>
            )}
            {zoom.error && (
              <button className="btn" onClick={zoom.refresh}>
                Retry
              </button>
            )}
          </div>
        </Modal>
      )}
    </>
  )
}

export function ZoomEvent({
  zoom,
  event,
  owner,
  notify,
  working,
  setWorking,
}: ZoomProps & {
  event: CalendarEvent
  owner: boolean
  working: boolean
  setWorking: (busy: boolean) => void
}) {
  const [confirm, setConfirm] = useState<'cancel' | 'unlink'>()
  const [error, setError] = useState('')
  const { status } = zoom
  const meeting = status?.meeting
  async function remove(action: 'cancel' | 'unlink') {
    setWorking(true)
    setError('')
    try {
      await api('zoom', { eventId: event.id, action })
      notify(action === 'cancel' ? 'Zoom meeting canceled' : 'Zoom link removed from Calendar')
      zoom.refresh()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setWorking(false)
      setConfirm(undefined)
    }
  }
  if (zoom.error)
    return (
      <div className="span-2 work-small">
        Zoom status unavailable.{' '}
        <button type="button" className="btn" onClick={zoom.refresh}>
          Retry
        </button>
      </div>
    )
  if (!meeting)
    return owner && status?.connected ? (
      <div className="span-2">
        <label className="work-inline">
          <input name="zoom" type="checkbox" disabled={working} /> Add Zoom meeting
        </label>
        <p className="work-small work-muted">
          Zoom receives the title and time. Sharing this event shares the join link.
        </p>
      </div>
    ) : null
  return (
    <div className="span-2 stack">
      {meeting.joinUrl && (
        <div className="work-inline work-inline-wrap">
          <a className="btn" href={meeting.joinUrl} target="_blank" rel="noreferrer">
            <Video size={16} /> Join Zoom
          </a>
          <button
            className="btn"
            type="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(meeting.joinUrl!)
                notify('Zoom link copied')
              } catch {
                setError('Copy the address from the Join Zoom link.')
              }
            }}
          >
            Copy join link
          </button>
        </div>
      )}
      {meeting.review ? (
        <p className="work-small">
          Check Zoom for a meeting before retrying. Resolve any duplicate there, then clear this attempt after
          one minute.
        </p>
      ) : meeting.stale ? (
        <p role="alert" className="work-small">
          Zoom needs an update.{' '}
          {owner ? 'Save the event again after connecting Zoom.' : 'Ask the host to sync the meeting.'}
        </p>
      ) : (
        owner && (
          <p className="work-small work-muted">
            Saving title or time changes updates Zoom. Share the link yourself. No invitations are sent.
          </p>
        )
      )}
      {owner &&
        (confirm ? (
          <div>
            <p>
              {confirm === 'cancel'
                ? 'Cancel this meeting in Zoom and remove its link? The calendar event will stay.'
                : 'Clear this connection? Any meeting in Zoom will remain active.'}
            </p>
            <button className="btn" type="button" disabled={working} onClick={() => setConfirm(undefined)}>
              Keep
            </button>
            <button className="btn" type="button" disabled={working} onClick={() => void remove(confirm)}>
              Confirm {confirm === 'cancel' ? 'cancellation' : 'unlink'}
            </button>
          </div>
        ) : (
          <div className="work-inline work-inline-wrap">
            {status.connected && !meeting.review && (
              <button className="btn" type="button" disabled={working} onClick={() => setConfirm('cancel')}>
                Cancel Zoom meeting
              </button>
            )}
            <button className="btn" type="button" disabled={working} onClick={() => setConfirm('unlink')}>
              {meeting.review ? 'Clear attempt' : 'Unlink only'}
            </button>
          </div>
        ))}
      {error && (
        <p className="work-error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
