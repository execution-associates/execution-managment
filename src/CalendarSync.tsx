import { useEffect, useState } from 'react'
import { api, Field } from './ui'

type Choice = {
  connection: string
  kind: 'crm' | 'caldav' | 'google' | 'feed'
  remote: string
  name: string
  writable: boolean
  mode: 'off' | 'from' | 'to' | 'both'
  detail: 'busy' | 'full'
  removing: boolean
  error: string | null
}
type State = {
  google: boolean
  syncedAt: number | null
  connections: { id: string; label: string; type: 'caldav' | 'google' }[]
  calendars: Choice[]
}
const modes = {
  off: 'Not synced',
  both: 'Both ways',
  from: 'Only copy from it',
  to: 'Only copy into it',
}

export function CalendarSync({ changed }: { changed: () => void }) {
  const [state, setState] = useState<State>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [adding, setAdding] = useState(false)
  const [confirm, setConfirm] = useState('')
  useEffect(() => {
    api<State>('calendar-sync')
      .then(setState)
      .catch((e) => setError((e as Error).message))
  }, [])

  async function run(body: Record<string, unknown>) {
    setBusy(true)
    setError('')
    try {
      const next = await api<State & { url?: string }>('calendar-sync', body)
      if (next.url) return window.location.assign(next.url)
      setState(next)
      changed()
      return true
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const set = (c: Choice, change: Partial<Choice>) =>
    run({
      action: 'set',
      connection: c.connection,
      kind: c.kind,
      remote: c.remote,
      mode: change.mode ?? c.mode,
      detail: change.detail ?? c.detail,
    })
  const group = (c: Choice) =>
    c.kind === 'crm'
      ? 'This CRM'
      : c.kind === 'feed'
        ? 'Private link'
        : (state?.connections.find((x) => x.id === c.connection)?.label ?? 'Account')

  if (!state) return error ? <p role="alert">{error}</p> : <p>Loading…</p>
  return (
    <div className="stack">
      <strong>Keep calendars in step</strong>
      <small>
        An event on one calendar blocks the same time on the others, about every ten minutes. Copies say
        “Busy” unless you choose details for that calendar. Nobody is invited. Delete a copy to keep it off
        that calendar. Synced times also block website bookings.
      </small>
      {state.calendars.map((c) => (
        <div key={[c.kind, c.connection, c.remote].join()} className="work-inline work-inline-wrap">
          <div style={{ flex: '1 1 160px', overflowWrap: 'anywhere' }}>
            <strong>{c.name}</strong>
            <div className="work-small work-muted">
              {group(c)}
              {c.removing ? ' · Removing copies' : ''}
            </div>
          </div>
          <select
            aria-label={'How ' + c.name + ' syncs'}
            disabled={busy}
            value={c.mode}
            onChange={(e) => void set(c, { mode: e.target.value as Choice['mode'] })}
          >
            {(c.writable ? (['off', 'both', 'from', 'to'] as const) : (['off', 'from'] as const)).map((m) => (
              <option key={m} value={m}>
                {modes[m]}
              </option>
            ))}
          </select>
          {(c.mode === 'both' || c.mode === 'to') && (
            <select
              aria-label={'What copies show on ' + c.name}
              disabled={busy}
              value={c.detail}
              onChange={(e) => void set(c, { detail: e.target.value as Choice['detail'] })}
            >
              <option value="busy">Copies show “Busy”</option>
              <option value="full">Copies show details</option>
            </select>
          )}
          {c.error && c.mode !== 'off' && <small role="alert">{c.error}</small>}
        </div>
      ))}
      <div className="work-inline work-inline-wrap">
        {state.calendars.some((c) => c.mode !== 'off') && (
          <button className="btn small" disabled={busy} onClick={() => void run({ action: 'sync' })}>
            {busy ? 'Working…' : 'Sync now'}
          </button>
        )}
        {state.google && (
          <button className="btn small" disabled={busy} onClick={() => void run({ action: 'google' })}>
            Connect Google Calendar
          </button>
        )}
        <button className="btn small" disabled={busy} onClick={() => setAdding(!adding)}>
          {adding ? 'Cancel' : 'Connect a CalDAV account'}
        </button>
      </div>
      {state.syncedAt && <small>Last synced {new Date(state.syncedAt).toLocaleString()}.</small>}
      {adding && (
        <form
          className="stack"
          onSubmit={async (e) => {
            e.preventDefault()
            const data = new FormData(e.currentTarget)
            if (await run({ action: 'caldav', ...Object.fromEntries(data) })) setAdding(false)
          }}
        >
          <Field label="Server address">
            <input name="server" required type="url" placeholder="https://caldav.icloud.com" />
          </Field>
          <Field label="Username">
            <input name="username" required autoComplete="off" />
          </Field>
          <Field label="App password">
            <input name="password" required type="password" autoComplete="off" />
          </Field>
          <small>Use an app password from your mail or calendar provider. It is stored encrypted.</small>
          <button className="btn primary" disabled={busy}>
            Connect account
          </button>
        </form>
      )}
      {state.connections.map((c) => (
        <div key={c.id} className="work-inline work-inline-wrap">
          <small style={{ flex: '1 1 160px', overflowWrap: 'anywhere' }}>
            {c.type === 'google' ? 'Google' : 'CalDAV'} · {c.label}
          </small>
          {confirm === c.id ? (
            <>
              <button className="btn small" onClick={() => setConfirm('')}>
                Cancel
              </button>
              <button
                className="btn small"
                disabled={busy}
                onClick={() => void run({ action: 'disconnect', connection: c.id })}
              >
                Disconnect and delete copies
              </button>
              <button
                className="btn small"
                disabled={busy}
                onClick={() => void run({ action: 'disconnect', connection: c.id, force: true })}
              >
                Disconnect even if copies remain
              </button>
            </>
          ) : (
            <button className="btn small" disabled={busy} onClick={() => setConfirm(c.id)}>
              Disconnect
            </button>
          )}
        </div>
      ))}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
