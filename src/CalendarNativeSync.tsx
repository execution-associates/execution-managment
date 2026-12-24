import { useCallback, useEffect, useState } from 'react'
import type { VisibleEvent } from './CalendarLinks'
import { api, Field, Modal } from './ui'

type ProviderId = 'google' | 'microsoft'
type Version = { title: string; start: string; end: string }
type Issue = {
  eventId: string
  state: 'conflict' | 'missing' | 'blocked' | 'ignored'
  etag: string | null
  crm: Version
  remote: (Version & { locked: boolean; plain: boolean }) | null
}
type Account = {
  provider: ProviderId
  name: string
  configured: boolean
  connected: boolean
  status: 'choose' | 'ok' | 'reconnect' | null
  calendarId: string | null
  calendarName: string | null
  lastSync: number | null
  error: string | null
  waiting: number
  heldDeletions: number
  available: boolean
  complete: boolean
  issues: Issue[]
}
export type NativeEvent = VisibleEvent & {
  native?: { provider: ProviderId; id: string; etag: string; editable: boolean }
}
type Data = { accounts: Account[]; events: NativeEvent[] }
const empty: Data = { accounts: [], events: [] }
const route = 'calendar-native-sync'
const stamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const guide =
  'https://github.com/execution-associates/execution-managment/blob/main/docs/calendar-native-sync.md'

function when(version: Version) {
  const start = new Date(version.start)
  const end = new Date(version.end)
  // All-day versions carry a date without a time.
  if (version.start.length === 10 || Number.isNaN(+start) || Number.isNaN(+end)) return version.start
  return stamp.formatRange(start, end)
}

export function useNativeCalendars(
  member: string,
  enabled: boolean,
  start: Date,
  end: Date,
  notify: (message: string) => void,
) {
  const [result, setResult] = useState<{ query: string; data: Data }>()
  const [failure, setFailure] = useState('')
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision((r) => r + 1), [])
  const query = enabled ? route + '?from=' + start.toISOString() + '&to=' + end.toISOString() : ''
  useEffect(() => {
    if (!query) return
    const controller = new AbortController()
    const reload = () => {
      if (!document.hidden) refresh()
    }
    api<Data>(query, undefined, 'GET', controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return
        setFailure('')
        setResult({ query: member + query, data })
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailure('Google and Microsoft calendars could not be read.')
      })
    const timer = setInterval(reload, 300000)
    document.addEventListener('visibilitychange', reload)
    return () => {
      clearInterval(timer)
      controller.abort()
      document.removeEventListener('visibilitychange', reload)
    }
  }, [query, member, revision, refresh])
  useEffect(() => {
    if (!enabled) return
    const url = new URL(location.href)
    const outcome = url.searchParams.get('calendar')
    if (!outcome) return
    url.searchParams.delete('calendar')
    history.replaceState(history.state, '', url.href)
    notify(
      outcome.endsWith('-connected')
        ? 'Signed in. Open Google & Microsoft to choose a calendar.'
        : 'Calendar sign-in failed. Allow every requested permission and try again.',
    )
  }, [enabled, notify])
  const data = result?.query === member + query ? result.data : empty
  const attention = data.accounts.some(
    (a) =>
      a.connected &&
      (a.status !== 'ok' || a.heldDeletions || a.issues.some((issue) => issue.state !== 'ignored')),
  )
  const warning = !enabled
    ? ''
    : failure ||
      (data.accounts.some((a) => !a.available)
        ? 'A connected calendar is unavailable. Confirm times there before booking.'
        : data.accounts.some((a) => !a.complete)
          ? 'A connected calendar has more events than shown. Check it before booking.'
          : '')
  const events: NativeEvent[] = data.events.map((e) => ({
    ...e,
    memberId: member,
    shared: false,
    notes: '',
    ...(e.allDay ? { start: e.start + 'T00:00:00', end: e.end + 'T00:00:00' } : {}),
  }))
  return { accounts: data.accounts, events, attention, warning, refresh }
}

export function saveNativeEvent(event: NativeEvent, change: Version | null) {
  const { provider, id, etag } = event.native!
  return api(route, { action: change ? 'update' : 'remove', provider, id, etag, ...change })
}

export function CalendarNativeSync({
  calendars,
  admin,
  close,
  synced,
}: {
  calendars: ReturnType<typeof useNativeCalendars>
  admin: boolean
  close: () => void
  synced: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState<ProviderId>()
  const [choices, setChoices] = useState<{
    provider: ProviderId
    list: { id: string; name: string; primary: boolean }[]
  }>()
  async function run(work: () => Promise<string | void>) {
    setBusy(true)
    setStatus('')
    setError('')
    try {
      setStatus((await work()) || '')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
      calendars.refresh()
    }
  }
  const send = <T,>(provider: ProviderId, action: string, more = {}) =>
    api<T>(route, { provider, action, ...more })
  const sync = async (provider: ProviderId) => {
    await send(provider, 'sync')
    synced()
    return 'Calendar synced.'
  }
  const resolve = (account: Account, issue: Issue, choice: 'crm' | 'calendar' | 'stop') =>
    void run(async () => {
      await send(account.provider, 'resolve', {
        eventId: issue.eventId,
        state: issue.state,
        etag: issue.etag,
        choice,
      })
      return choice === 'stop' ? 'This event stays in the CRM only.' : sync(account.provider)
    })

  return (
    <Modal title="Google and Microsoft calendars" onClose={close}>
      <div className="stack">
        <p>
          Sign in and choose one calendar per account. Your upcoming CRM events are copied there, and edits to
          a copy come back. Other events in that calendar appear here, visible only to you.
        </p>
        <small>
          Only titles and times are sent. Notes stay in the CRM and no invitations are sent. People who can
          see the calendar you choose can see the copies.
        </small>
        {!calendars.accounts.length && <p>{calendars.warning || 'Loading calendars…'}</p>}
        {calendars.accounts.map((account) => (
          <section key={account.provider} className="stack" aria-label={account.name}>
            <strong>{account.name}</strong>
            {!account.configured && !account.connected ? (
              admin ? (
                <small>
                  Not set up on this installation.{' '}
                  <a className="link" href={guide} target="_blank" rel="noreferrer">
                    View setup guide
                  </a>
                  <br />
                  Redirect URL: {location.origin + '/api/' + route + '/' + account.provider + '/callback'}
                </small>
              ) : (
                <small>Ask your administrator to enable this calendar.</small>
              )
            ) : (
              <>
                {account.connected && (
                  <small>
                    {account.status === 'reconnect'
                      ? 'Sign in again to continue syncing.'
                      : account.status === 'choose'
                        ? 'Choose a calendar to start syncing.'
                        : 'Syncing with ' +
                          account.calendarName +
                          (account.lastSync ? ' · Last synced ' + stamp.format(account.lastSync) : '') +
                          (account.waiting ? ' · ' + account.waiting + ' waiting' : '')}
                    {account.error && account.status === 'ok' && <> · {account.error}</>}
                  </small>
                )}
                {choices?.provider === account.provider && (
                  <form
                    className="stack"
                    onSubmit={(e) => {
                      e.preventDefault()
                      const calendarId = new FormData(e.currentTarget).get('calendar')
                      void run(async () => {
                        await send(account.provider, 'select', { calendarId })
                        setChoices(undefined)
                        return sync(account.provider)
                      })
                    }}
                  >
                    <Field label="Calendar">
                      <select
                        name="calendar"
                        required
                        defaultValue={
                          choices.list.find((c) => c.id === account.calendarId)?.id ??
                          choices.list.find((c) => c.primary)?.id
                        }
                      >
                        {choices.list.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <small>Choosing a different calendar leaves earlier copies where they are.</small>
                    <button className="btn primary" disabled={busy || !choices.list.length}>
                      Start syncing
                    </button>
                  </form>
                )}
                <div className="work-inline work-inline-wrap">
                  {account.configured && (!account.connected || account.status === 'reconnect') && (
                    <button
                      className="btn primary small"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          const { url } = await send<{ url: string }>(account.provider, 'connect')
                          location.assign(url)
                        })
                      }
                    >
                      {account.connected ? 'Sign in again' : 'Connect ' + account.name}
                    </button>
                  )}
                  {account.connected && account.status !== 'reconnect' && (
                    <button
                      className="btn small"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          const { calendars: list } = await send<{
                            calendars: { id: string; name: string; primary: boolean }[]
                          }>(account.provider, 'calendars')
                          setChoices({ provider: account.provider, list })
                          if (!list.length) return 'No calendar you own was found.'
                        })
                      }
                    >
                      {account.status === 'ok' ? 'Change calendar' : 'Choose calendar'}
                    </button>
                  )}
                  {account.status === 'ok' && (
                    <button
                      className="btn small"
                      disabled={busy}
                      onClick={() => void run(() => sync(account.provider))}
                    >
                      Sync now
                    </button>
                  )}
                  {account.connected && (
                    <button
                      className="btn small"
                      disabled={busy}
                      onClick={() =>
                        confirm === account.provider
                          ? void run(async () => {
                              const { revoked } = await send<{ revoked: boolean }>(
                                account.provider,
                                'disconnect',
                              )
                              setConfirm(undefined)
                              setChoices(undefined)
                              return revoked
                                ? 'Calendar disconnected.'
                                : 'Disconnected here. Remove the app in your calendar account to finish revoking access.'
                            })
                          : setConfirm(account.provider)
                      }
                    >
                      {confirm === account.provider ? 'Confirm disconnect' : 'Disconnect'}
                    </button>
                  )}
                </div>
                {confirm === account.provider && (
                  <small>Events stay in both calendars. They stop updating each other.</small>
                )}
                {account.heldDeletions > 0 && (
                  <div className="stack">
                    <small>
                      {account.heldDeletions} synced events were deleted from the CRM. Their copies were kept
                      because so many were removed together. Delete unwanted copies in your calendar.
                    </small>
                    <button
                      className="btn small"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await send(account.provider, 'keep_copies')
                          return 'The copies stay in your calendar.'
                        })
                      }
                    >
                      Keep the copies
                    </button>
                  </div>
                )}
                {account.issues.map((issue) => (
                  <div key={issue.eventId} className="stack">
                    <small>
                      <strong>{issue.crm.title}</strong>
                      <br />
                      {issue.state === 'conflict' && issue.remote ? (
                        <>
                          The CRM and calendar versions differ.
                          <br />
                          CRM: {issue.crm.title}, {when(issue.crm)}
                          <br />
                          Calendar: {issue.remote.title}, {when(issue.remote)}
                          {issue.remote.locked && (
                            <>
                              <br />
                              This copy has guests, repeats, lasts all day or has another organizer. Change it
                              in the calendar.
                            </>
                          )}
                        </>
                      ) : issue.state === 'missing' ? (
                        'The copy was removed from your calendar. The CRM event is unchanged.'
                      ) : issue.state === 'blocked' ? (
                        'The calendar rejected this event. Edit it, or try again.'
                      ) : (
                        'Kept in the CRM only.'
                      )}
                    </small>
                    <div className="work-inline work-inline-wrap">
                      {(issue.state !== 'conflict' || !issue.remote?.locked) && (
                        <button
                          className="btn small"
                          disabled={busy}
                          onClick={() => resolve(account, issue, 'crm')}
                        >
                          {issue.state === 'conflict'
                            ? 'Use CRM version'
                            : issue.state === 'missing'
                              ? 'Add it again'
                              : issue.state === 'blocked'
                                ? 'Try again'
                                : 'Sync this event'}
                        </button>
                      )}
                      {issue.state === 'conflict' && issue.remote?.plain && (
                        <button
                          className="btn small"
                          disabled={busy}
                          onClick={() => resolve(account, issue, 'calendar')}
                        >
                          Use calendar version
                        </button>
                      )}
                      {issue.state !== 'ignored' && (
                        <button
                          className="btn small"
                          disabled={busy}
                          onClick={() => resolve(account, issue, 'stop')}
                        >
                          Stop syncing this event
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </>
            )}
          </section>
        ))}
        {status && <p role="status">{status}</p>}
        {error && (
          <p role="alert" className="work-error">
            {error}
          </p>
        )}
      </div>
    </Modal>
  )
}
