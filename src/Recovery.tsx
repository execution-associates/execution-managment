import { useState } from 'react'
import { api, Field } from './ui'
import type { Snapshot } from './model'
export function Recovery({
  link,
  onLogin,
  back,
}: {
  link: string
  onLogin: (s: Snapshot) => void
  back: () => void
}) {
  const parts = /^#access=(reset|signin)\.([\w-]{43})$/.exec(link)
  const [kind, pick] = useState(parts?.[1] || 'signin'),
    [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [done, sent] = useState(false)
  const temporary = kind === 'temporary'
  const useLink = !!parts || temporary
  const password = useLink && kind !== 'signin'
  return (
    <>
      <h2>{temporary ? 'First sign-in' : kind === 'reset' ? 'Reset password' : 'Email sign-in'}</h2>
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault()
          const data = Object.fromEntries(new FormData(e.currentTarget))
          if (password && data.passphrase !== data.confirm) return fail('The new passwords do not match.')
          wait(true)
          fail('')
          try {
            const result = await api<Snapshot>('recovery', {
              action: useLink ? 'use' : 'request',
              kind,
              email: data.email,
              code: parts?.[2] ?? data.code,
              passphrase: data.passphrase,
            })
            if (useLink) {
              history.replaceState(null, '', location.pathname)
              onLogin(result)
            } else sent(true)
          } catch (e) {
            fail((e as Error).message)
          } finally {
            wait(false)
          }
        }}
      >
        {!parts && (
          <>
            <Field label="Work email">
              <input required name="email" autoComplete="username" type="email" />
            </Field>
            {!temporary && (
              <p>We’ll send a one-time link to your personal recovery email. It works for 15 minutes.</p>
            )}
          </>
        )}
        {temporary && (
          <Field label="Starter password">
            <input
              type="password"
              name="code"
              autoComplete="one-time-code"
              required
              minLength={8}
              maxLength={8}
            />
          </Field>
        )}
        {password && (
          <>
            <Field label="Choose a password (16+ characters)">
              <input
                name="passphrase"
                type="password"
                autoComplete="new-password"
                required
                minLength={16}
                maxLength={512}
              />
            </Field>
            <Field label="Confirm password">
              <input name="confirm" type="password" required autoComplete="new-password" />
            </Field>
          </>
        )}
        {done && <p role="status">If recovery is set up, check your personal inbox for the link.</p>}
        {error && <p role="alert">{error}</p>}
        <button disabled={busy || done} className="btn primary big">
          {password
            ? 'Save password and sign in'
            : useLink
              ? 'Continue to workspace'
              : kind === 'reset'
                ? 'Send reset link'
                : 'Send sign-in link'}
        </button>
      </form>
      <div className="entry-links">
        {!parts &&
          ['signin', 'reset', 'temporary']
            .filter((x) => x !== kind)
            .map((x) => (
              <button
                key={x}
                onClick={() => {
                  pick(x)
                  sent(false)
                  fail('')
                }}
              >
                {x === 'temporary'
                  ? 'Use a starter password'
                  : x === 'reset'
                    ? 'Forgot password?'
                    : 'Email a sign-in link'}
              </button>
            ))}
        <button onClick={back}>Back to sign-in</button>
      </div>
    </>
  )
}
