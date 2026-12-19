import { useEffect, useRef, useState } from 'react'
import type { PageProps } from './model'
import { http, run } from './client'
import {
  IntegrationStatus,
  Ok,
  StorageStatus as StorageStatusSchema,
  UrlResult,
} from './contracts'
import { CopyButton, Field, Modal } from './ui'
import {
  publisherPrices,
  type Publisher,
  isDirect,
  names,
  docs,
  providerGuide,
  providerFields,
  type Provider,
  type Status,
} from './providers'

export type StorageStatus = {
  editable: boolean
  stored: string[]
  oauth: boolean
  client: boolean
  binding: boolean
}

const fieldNames: Record<string, string> = {
  FACEBOOK_PAGE_TOKEN: 'Page access token',
  INSTAGRAM_USER_TOKEN: 'Instagram user access token',
  LINKEDIN_MEMBER_TOKEN: 'LinkedIn member access token',
  X_USER_TOKEN: 'OAuth 2.0 user access token',
  CLOUDFLARE_ACCOUNT_ID: 'Cloudflare account ID',
  CLOUDFLARE_EMAIL_API_TOKEN: 'Cloudflare Email API token',
  GOOGLE_CLIENT_ID: 'Client ID',
  GOOGLE_CLIENT_SECRET: 'Client secret',
  GMAIL_USER: 'Google email address',
  GMAIL_APP_PASSWORD: 'App password',
  EMAIL_FROM: 'Sender address',
  RESEND_FROM: 'Sender address',
  RESEND_API_KEY: 'API key',
  TWILIO_ACCOUNT_SID: 'Account SID',
  TWILIO_API_KEY_SID: 'API key SID',
  TWILIO_API_KEY_SECRET: 'API key secret',
  TWILIO_FROM: 'Sending number',
  COMPOSIO_API_KEY: 'API key',
  COMPOSIO_LINKEDIN_AUTHOR_URN: 'LinkedIn author URN',
  COMPOSIO_LINKEDIN_CONNECTED_ACCOUNT_ID: 'Connected account ID',
  ZERNIO_API_KEY: 'API key',
  ADAPTLYPOST_API_KEY: 'API key',
  ROBINREACH_API_KEY: 'API key',
  STRIPE_SECRET_KEY: 'Restricted API key',
  STRIPE_WEBHOOK_SECRET: 'Webhook signing secret',
  TEXTLINK_API_KEY: 'API key',
}

// Keep the active draft open while the administrator adds or removes a connection.
export function useIntegrationStatus(enabled: boolean) {
  const [status, setStatus] = useState<Status | null>()
  const [revision, refresh] = useState(0)
  useEffect(() => {
    if (!enabled) return
    let current = true
    void run(http.get(IntegrationStatus, 'integrations'))
      .then((result) => {
        if (current) setStatus(result)
      })
      .catch(() => {
        if (current) setStatus(null)
      })
    return () => {
      current = false
    }
  }, [enabled, revision])
  return {
    status,
    reload: () => {
      setStatus(undefined)
      refresh((n) => n + 1)
    },
  }
}

type DialogProps = Pick<PageProps, 'me' | 'demo' | 'notify'> & {
  provider: Provider
  initialVault?: StorageStatus
  onClose: () => void
  onSaved?: () => void
}

export function ProviderDialog({ provider, me, demo, notify, initialVault, onClose, onSaved }: DialogProps) {
  const form = useRef<HTMLFormElement>(null)
  const [vault, setVault] = useState(initialVault)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (demo || me.role !== 'admin' || initialVault) return
    void run(http.get(StorageStatusSchema, 'providers/status'))
      .then((result) => setVault(result))
      .catch((e) => setError(e.message))
  }, [demo, me.role, initialVault])
  if (me.role !== 'admin') return null
  async function configure(values: Record<string, unknown>) {
    if (busy || demo || !vault?.editable) return
    setBusy(true)
    setError('')
    try {
      await run(http.post(Ok, 'providers/configure', { provider, ...values }))
      onSaved?.()
      if (provider !== 'google' || values.remove) onClose()
      else {
        form.current?.reset()
        setVault(await run(http.get(StorageStatusSchema, 'providers/status')))
      }
      notify(values.remove ? 'Saved credentials removed' : 'Credentials saved')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const callback =
    location.origin + (provider === 'stripe' ? '/api/stripe/webhook' : '/api/providers/google/callback')
  return (
    <Modal
      title={names[provider]}
      onClose={() => {
        if (!busy) onClose()
      }}
    >
      <form
        className="stack"
        key={provider}
        ref={form}
        onSubmit={(e) => {
          e.preventDefault()
          void configure(Object.fromEntries(new FormData(e.currentTarget)))
        }}
      >
        <p>
          {docs[provider][1]}{' '}
          <a className="link" target="_blank" rel="noreferrer" href={docs[provider][0]}>
            Open {provider === 'google' ? 'Google Cloud' : names[provider]} ↗
          </a>
          {Object.hasOwn(publisherPrices, provider) && (
            <>
              {' '}
              <a
                className="link"
                href={publisherPrices[provider as Publisher]}
                target="_blank"
                rel="noreferrer"
              >
                View pricing ↗
              </a>
            </>
          )}
        </p>
        {['stripe', 'google'].includes(provider) && (
          <div className="copy-line">
            <code>{callback}</code>
            <CopyButton value={callback} />
          </div>
        )}
        <div>
          <CopyButton
            label="Copy AI setup instructions"
            value={providerGuide(provider, location.origin).instructions}
          />
        </div>
        {isDirect(provider) && (
          <p>
            We verify the account before saving. Use one account per network. Replace expiring tokens here
            before posts are due. Keep tokens out of chat.
          </p>
        )}
        {providerFields[provider]
          .filter((key) => !vault?.binding || !key.startsWith('CLOUDFLARE_'))
          .map((key) => (
            <Field key={key} label={fieldNames[key] || key}>
              <input
                name={key}
                type={/PASSWORD|KEY$|SECRET|TOKEN/.test(key) ? 'password' : 'text'}
                placeholder={key}
                autoComplete="off"
                disabled={demo || !vault?.editable || busy}
                required
              />
            </Field>
          ))}
        {demo ? (
          <p>Credentials are disabled in the sample workspace.</p>
        ) : !vault ? (
          !error && <p role="status">Checking credential storage…</p>
        ) : !vault.editable ? (
          <p>
            Set CREDENTIALS_KEY on your server to enable encrypted credential storage. You can also use
            deployment secrets.
          </p>
        ) : (
          <p>Stored encrypted in your workspace. Existing values stay hidden.</p>
        )}
        {error && <div role="alert">{error}</div>}
        <div className="actions">
          {vault?.stored.some(
            (n) =>
              (providerFields[provider] as readonly string[]).includes(n) ||
              (provider === 'google' && n === 'GMAIL_REFRESH_TOKEN'),
          ) && (
            <button
              className="btn"
              type="button"
              onClick={() => void configure({ remove: true })}
              disabled={busy}
            >
              Remove saved keys
            </button>
          )}
          {provider === 'google' && vault?.client && vault.editable && (
            <button
              className="btn"
              type="button"
              disabled={busy}
              onClick={async () => {
                try {
                  const result = await run(http.post(UrlResult, 'providers/google/connect', {}))
                  location.assign(result.url)
                } catch (e) {
                  setError((e as Error).message)
                }
              }}
            >
              Authorize Gmail
            </button>
          )}
          <button className="btn primary" disabled={demo || !vault?.editable || busy}>
            Save credentials
          </button>
        </div>
        {provider === 'twilio' && (
          <section className="stack" aria-label="Incoming texts">
            <h3>Receive texts in Inbox (optional)</h3>
            <p>
              In Twilio, set your number’s incoming message webhook to HTTP POST at this public HTTPS address.
              {location.protocol !== 'https:' && ' Replace the local origin with your public HTTPS origin.'}
            </p>
            <div className="copy-line">
              <code>{location.origin}/api/twilio/inbound</code>
              <CopyButton value={location.origin + '/api/twilio/inbound'} label="Copy URL" />
            </div>
            <p>
              Set PUBLIC_URL (or AUTOMATION_PUBLIC_URL) on the server to the public workspace origin and
              TWILIO_INBOX_EMAIL to a member address with Inbox access. Use the account Auth Token as
              TWILIO_AUTH_TOKEN to verify signed requests. The API key above is for sending.
            </p>
          </section>
        )}
      </form>
    </Modal>
  )
}
