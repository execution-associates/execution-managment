import { useEffect, useState } from 'react'
import { Bell } from 'lucide-react'
import { Modal } from '../ui'
import { onApple, pushOff, pushOn, pushStatus, pushSupported } from '../push'

const remembered = 'crm-chat-alerts'
// Signing in again starts a new session, which needs its device registered again. Do it quietly.
export function renewAlerts(memberId: string) {
  try {
    if (
      localStorage.getItem(remembered) !== memberId ||
      !pushSupported() ||
      Notification.permission !== 'granted'
    )
      return
  } catch {
    return
  }
  void pushStatus('chat')
    .then(({ key, enabled }) => (key && !enabled ? pushOn('chat', key) : undefined))
    .catch(() => {})
}
export function AlertsButton({ memberId }: { memberId: string }) {
  const [open, setOpen] = useState(false)
  const [state, setState] = useState<{ key: string; enabled: boolean }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const supported = pushSupported()
  useEffect(() => {
    if (supported) pushStatus('chat').then(setState, (e: Error) => setError(e.message))
  }, [supported])
  async function toggle() {
    if (!state) return
    setBusy(true)
    setError('')
    try {
      if (state.enabled) await pushOff('chat')
      else await pushOn('chat', state.key)
      try {
        if (state.enabled) localStorage.removeItem(remembered)
        else localStorage.setItem(remembered, memberId)
      } catch {}
      setState({ ...state, enabled: !state.enabled })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <button className="tc-alerts" onClick={() => setOpen(true)}>
        <Bell size={15} /> {state?.enabled ? 'Alerts are on' : 'Turn on alerts'}
      </button>
      {open && (
        <Modal title="Chat alerts on this device" onClose={() => setOpen(false)}>
          <div className="stack">
            <p>
              Get alerts for direct messages, mentions and threads you follow. They show who wrote and where,
              never the message. Choose more or fewer in each conversation’s details.
            </p>
            {!supported ? (
              <p>
                {onApple()
                  ? 'On iPhone or iPad, open the CRM in Safari, tap Share, then Add to Home Screen. Open it from that icon and return here.'
                  : 'This browser does not support alerts.'}
              </p>
            ) : state && !state.key ? (
              <p>Ask your administrator to configure Web Push. The mail setup guide has the steps.</p>
            ) : (
              <button className="btn primary" disabled={busy || !state} onClick={() => void toggle()}>
                {state?.enabled ? 'Turn off alerts' : 'Turn on alerts'}
              </button>
            )}
            <small>
              Without alerts, unread direct messages and mentions are emailed after about 15 minutes.
            </small>
            {error && <p role="alert">{error}</p>}
          </div>
        </Modal>
      )}
    </>
  )
}
