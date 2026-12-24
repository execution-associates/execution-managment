import { useEffect, useState } from 'react'
import { Mails } from 'lucide-react'
import { api, Modal } from '../ui'

type Provider = 'google' | 'microsoft'
interface Account {
  provider: Provider
  address: string
  status: 'active' | 'reconnect'
  error: string | null
  lastSync: number | null
  waiting: number
  skipped: number
}
interface Status {
  configured: Record<Provider, boolean>
  accounts: Account[]
}
export const mailSyncNames: Record<string, string> = { google: 'Gmail', microsoft: 'Outlook' }
const providers: Provider[] = ['google', 'microsoft']
const guide = 'https://github.com/execution-associates/execution-managment/blob/main/docs/mail-sync.md'
const time = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export function useMailSync(enabled: boolean, memberId: string, notify: (message: string) => void) {
  const [status, setStatus] = useState<Status>()
  const [error, setError] = useState('')
  const [version, reload] = useState(0)
  useEffect(() => {
    if (!enabled) return
    let active = true
    api<Status>('mail-sync')
      .then((next) => {
        if (!active) return
        setStatus(next)
        setError('')
      })
      .catch((e: Error) => {
        if (active) setError(e.message)
      })
    return () => {
      active = false
    }
  }, [enabled, memberId, version])
  useEffect(() => {
    if (!enabled) return
    const url = new URL(location.href)
    const outcome = url.searchParams.get('mailsync')
    if (!outcome) return
    url.searchParams.delete('mailsync')
    history.replaceState(history.state, '', url.href)
    notify(
      outcome === 'connected'
        ? 'Mailbox connected. Recent mail arrives over the next few minutes.'
        : 'The mailbox was not connected. Allow mail access and try again.',
    )
  }, [enabled, notify])
  return { status, setStatus, error, refresh: () => reload((n) => n + 1) }
}

export function MailSyncButton({
  sync,
  admin,
  notify,
  onSynced,
}: {
  sync: ReturnType<typeof useMailSync>
  admin: boolean
  notify: (message: string) => void
  onSynced: () => Promise<unknown>
}) {
  const [open, show] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [days, setDays] = useState(30)
  const { status } = sync
  const available = providers.some((p) => status?.configured?.[p])
  const accounts = status?.accounts ?? []
  // Members see this once an administrator has set it up.
  if (!admin && !available && !accounts.length) return null

  async function act(action: 'connect' | 'sync' | 'disconnect', provider: Provider) {
    if (
      action === 'disconnect' &&
      !confirm(`Disconnect ${mailSyncNames[provider]}? Mail already synced stays in your Inbox.`)
    )
      return
    setBusy(action + provider)
    setError('')
    try {
      if (action === 'connect') {
        location.assign((await api<{ url: string }>('mail-sync', { action, provider, days })).url)
        return
      }
      if (action === 'sync') {
        sync.setStatus(await api<Status>('mail-sync', { action, provider }))
        await onSynced()
      } else {
        const { revoked } = await api<{ revoked: boolean }>('mail-sync', { action, provider })
        sync.refresh()
        notify(
          revoked
            ? mailSyncNames[provider] + ' disconnected'
            : `Disconnected here. Remove this app in your ${provider === 'google' ? 'Google' : 'Microsoft'} account to finish revoking access.`,
        )
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy('')
    }
  }

  return (
    <>
      <button
        onClick={() => {
          setError('')
          sync.refresh()
          show(true)
        }}
      >
        <Mails size={16} />
        Sync Gmail or Outlook
        {accounts.some((a) => a.status === 'reconnect') && ' · Reconnect'}
      </button>
      {open && (
        <Modal title="Sync Gmail or Outlook" onClose={() => show(false)}>
          <div className="stack">
            <p>
              See your own Inbox and Sent mail here. Only you can see it. Read and starred changes sync both
              ways. Sync never sends, moves or deletes mail in your account.
            </p>
            {!accounts.length && available && (
              <label className="field">
                Mail to bring in
                <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
                  <option value={7}>Last 7 days</option>
                  <option value={30}>Last 30 days</option>
                  <option value={90}>Last 90 days</option>
                </select>
              </label>
            )}
            {providers.map((provider) => {
              const account = accounts.find((a) => a.provider === provider)
              const configured = status?.configured?.[provider]
              if (!account && !configured) return null
              return (
                <section key={provider} className="stack" aria-label={mailSyncNames[provider]}>
                  <strong>{mailSyncNames[provider]}</strong>
                  {account ? (
                    <>
                      <p>
                        {account.address}
                        <br />
                        <small>
                          {account.lastSync
                            ? 'Last synced ' + time.format(account.lastSync)
                            : 'First sync has not finished yet'}
                          {account.waiting > 0 && ` · ${account.waiting} messages waiting`}
                          {account.skipped > 0 &&
                            ` · ${account.skipped} not synced (too large, over the limit or unavailable)`}
                        </small>
                      </p>
                      {account.error && <p role="alert">{account.error}</p>}
                      <div className="actions">
                        {account.status === 'reconnect' ? (
                          <button
                            className="btn primary"
                            disabled={!!busy || !configured}
                            onClick={() => void act('connect', provider)}
                          >
                            Reconnect
                          </button>
                        ) : (
                          <button
                            className="btn"
                            disabled={!!busy || !configured}
                            onClick={() => void act('sync', provider)}
                          >
                            {busy === 'sync' + provider ? 'Syncing…' : 'Sync now'}
                          </button>
                        )}
                        <button
                          className="btn"
                          disabled={!!busy}
                          onClick={() => void act('disconnect', provider)}
                        >
                          Disconnect
                        </button>
                      </div>
                    </>
                  ) : (
                    <button
                      className="btn primary"
                      disabled={!!busy}
                      onClick={() => void act('connect', provider)}
                    >
                      Connect {mailSyncNames[provider]}
                    </button>
                  )}
                </section>
              )
            })}
            {admin && status && !providers.every((p) => status.configured?.[p]) && (
              <p>
                <small>
                  Each provider needs its own OAuth app on this server.{' '}
                  <a className="link" href={guide} target="_blank" rel="noreferrer">
                    View setup guide
                  </a>
                  . Redirect URL: {location.origin}/api/mail-sync/callback
                </small>
              </p>
            )}
            {(error || sync.error) && <p role="alert">{error || sync.error}</p>}
          </div>
        </Modal>
      )}
    </>
  )
}
