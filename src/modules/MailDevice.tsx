import { useEffect, useState } from 'react'
import { Bell } from 'lucide-react'
import { api, Modal } from '../ui'
export function MailDevice() {
  const [open, show] = useState(false),
    [enabled, set] = useState(false),
    [key, config] = useState(''),
    [error, fail] = useState(''),
    [busy, wait] = useState(false)
  const ios =
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const installed = matchMedia('(display-mode: standalone)').matches
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
  useEffect(() => {
    if (!supported) return
    void (async () => {
      await navigator.serviceWorker.register('/mail-sw.js')
      const [reg, status] = await Promise.all([
        navigator.serviceWorker.ready,
        api<{ publicKey: string | null }>('mail/device'),
      ])
      const sub = await reg.pushManager.getSubscription()
      if (sub)
        set(
          (await api<{ enabled: boolean }>('mail/device', { action: 'status', endpoint: sub.endpoint }))
            .enabled,
        )
      config(status.publicKey || '')
      if (!status.publicKey) fail('Ask your administrator to configure Web Push.')
    })().catch((e) => fail(e.message))
  }, [supported])
  async function toggle() {
    wait(true)
    fail('')
    try {
      if (!enabled && (await Notification.requestPermission()) !== 'granted')
        throw Error('Allow notifications in your device settings first.')
      const manager = (await navigator.serviceWorker.ready).pushManager
      const existing = await manager.getSubscription()
      if (enabled) {
        if (existing) {
          await api('mail/device', { action: 'off', endpoint: existing.endpoint })
          await existing.unsubscribe()
        }
        set(false)
      } else {
        const applicationServerKey = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) =>
          c.charCodeAt(0),
        )
        if (existing) await existing.unsubscribe()
        const sub = await manager.subscribe({ userVisibleOnly: true, applicationServerKey })
        await api('mail/device', { ...sub.toJSON(), action: 'on' })
        set(true)
      }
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
