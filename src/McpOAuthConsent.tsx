import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { ThemeSwitch, useAppearance } from './Appearance'
import { readOAuthRequest, type OAuthReview } from './mcp-oauth'
import { permissions, type PersonalTool } from './mcp-policy'
import { Login } from './Setup'
import './mcp-oauth.css'

export { isMcpOAuthRequest } from './mcp-oauth'

class SignInRequired extends Error {}
async function send<T>(body: unknown): Promise<T> {
  const response = await fetch('/api/mcp-oauth', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const result = (await response.json().catch(() => ({}))) as { error?: string }
  if (response.status === 401) throw new SignInRequired()
  if (!response.ok) throw new Error(result.error || 'Could not reach this workspace. Please retry.')
  return result as T
}

export function McpOAuthConsent() {
  // Sign-in clears the address, so keep the app's request for the life of this page.
  const [hash] = useState(location.hash)
  const [request] = useState(() => readOAuthRequest(hash))
  const [review, setReview] = useState<OAuthReview>()
  const [signIn, askSignIn] = useState(false)
  const [chosen, choose] = useState<PersonalTool[]>([])
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, finish] = useState<'allowed' | 'denied'>()
  const appearance = useAppearance()

  const report = useCallback((problem: unknown) => {
    if (problem instanceof SignInRequired) askSignIn(true)
    else fail(problem instanceof Error ? problem.message : 'Please retry.')
  }, [])
  const load = useCallback(async () => {
    fail('')
    try {
      if (!request) throw Error('This sign-in request is incomplete. Start again from the app.')
      const next = await send<OAuthReview>({ action: 'review', request })
      setReview(next)
      // Changing records is always a deliberate choice.
      choose(next.tools.filter((tool) => permissions[tool].mode === 'Read'))
    } catch (problem) {
      report(problem)
    }
  }, [request, report])
  useEffect(() => {
    void load()
  }, [load])

  async function answer(allow: boolean) {
    if (!review || busy) return
    setBusy(true)
    fail('')
    try {
      const { redirect } = await send<{ redirect: string }>(
        allow
          ? { action: 'approve', request, tools: chosen, version: review.version }
          : { action: 'deny', request },
      )
      finish(allow ? 'allowed' : 'denied')
      location.replace(redirect)
    } catch (problem) {
      report(problem)
      setBusy(false)
    }
  }

  if (signIn)
    return (
      <Login
        onLogin={() => {
          history.replaceState(null, '', location.pathname + hash)
          askSignIn(false)
          setReview(undefined)
          void load()
        }}
        tryDemo={() => location.replace('/')}
      />
    )
  let content: ReactNode
  if (done)
    content = (
      <>
        <h1>{done === 'allowed' ? 'App connected' : 'Not connected'}</h1>
        <p role="status">Return to the app to continue. You can close this page.</p>
      </>
    )
  else if (!review)
    content = (
      <>
        <h1>Connect an app</h1>
        {error ? <Problem text={error} /> : <p role="status">Checking the request…</p>}
      </>
    )
  else
    content = (
      <>
        <h1>Connect “{review.app}” to your CRM?</h1>
        <p>
          Signed in to <strong>{review.company || location.host}</strong> as{' '}
          <strong>{review.member.name}</strong>
          {review.member.email && ' (' + review.member.email + ')'}.
        </p>
        <p className="oauth-warning">
          {review.local
            ? 'This app runs on the computer you are using. '
            : `You will return to ${review.returnsTo}. `}
          Apps choose their own names. Continue only if you just started this connection yourself.
        </p>
        {review.tools.length ? (
          <>
            <ToolChoice mode="Read" title="See" {...{ review, chosen, choose, busy }} />
            <ToolChoice mode="Write" title="Make changes" {...{ review, chosen, choose, busy }} />
            <p>
              The app never gets your password. Disconnect it anytime in Profile → Personal MCP. If your role
              or access changes, it disconnects by itself.
            </p>
          </>
        ) : (
          <p role="alert">
            You have no personal tools for this app. Ask your administrator to check Team → MCP access.
          </p>
        )}
        {error && (
          <>
            <Problem text={error} />
            <button type="button" className="btn" disabled={busy} onClick={() => void load()}>
              Review again
            </button>
          </>
        )}
        <div className="modal-actions">
          <button type="button" className="btn" disabled={busy} onClick={() => void answer(false)}>
            Cancel
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={busy || !chosen.length}
            onClick={() => void answer(true)}
          >
            {busy ? 'Connecting…' : 'Connect'}
          </button>
        </div>
      </>
    )
  return (
    <main className="oauth-page">
      <div className="entry-appearance">
        <ThemeSwitch appearance={appearance} />
      </div>
      <section className="oauth-card">{content}</section>
    </main>
  )
}

const Problem = ({ text }: { text: string }) => (
  <p className="work-error" role="alert">
    {text}
  </p>
)

function ToolChoice({
  mode,
  title,
  review,
  chosen,
  choose,
  busy,
}: {
  mode: 'Read' | 'Write'
  title: string
  review: OAuthReview
  chosen: PersonalTool[]
  choose: (tools: PersonalTool[]) => void
  busy: boolean
}) {
  const tools = review.tools.filter((tool) => permissions[tool].mode === mode)
  if (!tools.length) return null
  return (
    <fieldset className="oauth-tools">
      <legend>{title}</legend>
      {tools.map((tool) => (
        <label key={tool}>
          <input
            type="checkbox"
            checked={chosen.includes(tool)}
            disabled={busy}
            onChange={(e) =>
              choose(e.target.checked ? [...chosen, tool] : chosen.filter((item) => item !== tool))
            }
          />
          <span>
            <strong>{permissions[tool].group}</strong> · {permissions[tool].label}
          </span>
        </label>
      ))}
    </fieldset>
  )
}
