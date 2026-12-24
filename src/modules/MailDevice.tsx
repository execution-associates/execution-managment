import { useEffect, useState } from 'react'
import { Bell } from 'lucide-react'
import { Modal } from '../ui'
import { onApple, pushOff, pushOn, pushStatus, pushSupported } from '../push'
export function MailDevice() {
  const [open, show] = useState(false),
    [enabled, set] = useState(false),
    [key, config] = useState(''),
    [error, fail] = useState(''),
    [busy, wait] = useState(false)
  const ios = onApple()
  const installed = matchMedia('(display-mode: standalone)').matches
  const supported = pushSupported()
  useEffect(() => {
    if (!supported) return
    void (async () => {
      const status = await pushStatus('mail')
      set(status.enabled)
      config(status.key)
      if (!status.key) fail('Ask your administrator to configure Web Push.')
    })().catch((e) => fail(e.message))
  }, [supported])
  async function toggle() {
    wait(true)
    fail('')
    try {
      if (enabled) await pushOff('mail')
      else await pushOn('mail', key)
      set(!enabled)
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  return (
    <>
      <button className="btn" onClick={() => show(true)}>
        <Bell size={15} />
        Mail app
      </button>
      {open && (
        <Modal title="Mail on this device" onClose={() => show(false)}>
          <div className="stack">
            <h3>{installed ? 'Installed on this device' : 'Open straight to Inbox'}</h3>
            {!installed && (
              <p>
                {ios
                  ? 'Open in Safari, tap Share, then Add to Home Screen. Launch Mail from that icon to enable alerts.'
                  : 'Choose Install app or Add to Home screen in your browser menu.'}
              </p>
            )}
            <p>New mail alerts hide the sender and subject. Enable again after signing back in.</p>
            {supported ? (
              <button
                className="btn primary"
                disabled={busy || (!key && !enabled)}
                onClick={() => void toggle()}
              >
                {enabled ? 'Turn off alerts' : 'Enable new mail alerts'}
              </button>
            ) : (
              <small>
                Push needs a compatible browser and HTTPS. On iPhone or iPad, use the installed app.
              </small>
            )}
            {error && <p role="alert">{error}</p>}
          </div>
        </Modal>
      )}
    </>
  )
}
