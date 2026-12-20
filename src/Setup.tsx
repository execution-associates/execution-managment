import { interview, staging } from './cutover'
import { useEffect, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, Bot, Check, ListChecks, RefreshCw, SquareDashed, Upload } from 'lucide-react'
import { newId, type PageProps, type Snapshot } from './model'
import { run } from './client'
import { changePassword, loadAuthProviders, login, loginWithCloudflare } from './workspace'
import { CopyButton, Field } from './ui'
import { makeStages } from './CRM'

function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="entrance">
      <div className="poster">
        <img className="lockup" src="/lockup.png" alt="Execution Associates" />
        <h1>
          Execution
          <br />
          <em>Managment</em>
        </h1>
      </div>
      <div className="entry-side">
        <div className="entry-form">{children}</div>
      </div>
    </div>
  )
}
export function PasswordSettings({ email }: { email: string }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  if (!open)
    return (
      <>
        {done && <p role="status">Password updated. Other devices have been signed out.</p>}
        <button
          className="btn"
          onClick={() => {
            setDone(false)
            setError('')
            setOpen(true)
          }}
        >
          Change password
        </button>
      </>
    )
  return (
    <form
      className="stack"
      onSubmit={async (event) => {
        event.preventDefault()
        if (busy) return
        const values = new FormData(event.currentTarget)
        if (values.get('newPassword') !== values.get('confirm'))
          return setError('The new passwords do not match.')
        setBusy(true)
        setError('')
        try {
          await run(changePassword(values.get('currentPassword'), values.get('newPassword')))
          setDone(true)
          setOpen(false)
        } catch (e) {
          setError((e as Error).message)
        } finally {
          setBusy(false)
        }
      }}
    >
      <input type="text" hidden readOnly value={email} autoComplete="username" />
      <Field label="Current password">
        <input type="password" name="currentPassword" required autoComplete="current-password" />
      </Field>
      <Field label="New password">
        <input
          type="password"
          name="newPassword"
          minLength={16}
          maxLength={512}
          required
          autoComplete="new-password"
        />
      </Field>
      <small>Use at least 16 characters. Saving signs you out on other devices.</small>
      <Field label="Confirm password">
        <input type="password" name="confirm" required autoComplete="new-password" />
      </Field>
      {error && <div role="alert">{error}</div>}
      <div className="actions">
        <button className="btn primary" disabled={busy}>
          Save password
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  )
}

export function Login({ onLogin, tryDemo }: { onLogin: (s: Snapshot) => void; tryDemo: () => void }) {
  const [token, setToken] = useState(() =>
    location.hash.startsWith('#invite=') ? location.hash.slice(8) : '',
  )
  const [mode, setMode] = useState(token ? 'invite' : location.hash === '#first' ? 'first' : 'email')
  const first = mode === 'first'
  const [cloudflare, setCloudflare] = useState(false)
  const [pending, setPending] = useState<'form' | 'cloudflare' | null>(null)
  const busy = pending !== null
  const [error, setError] = useState('')
  const [email, setEmail] = useState('')
  const [passphrase, setPass] = useState('')
  useEffect(() => {
    if (mode !== 'email') return
    const controller = new AbortController()
    run(loadAuthProviders(controller.signal)).then(
      (providers) => setCloudflare(providers.cloudflare),
      () => setCloudflare(false),
    )
    return () => controller.abort()
  }, [mode])

  async function signIn(method: 'form' | 'cloudflare') {
    if (busy) return
    setPending(method)
    setError('')
    try {
      const result = await run(
        method === 'cloudflare'
          ? loginWithCloudflare()
          : login(
              first || mode === 'email'
                ? { email, passphrase }
                : mode === 'token'
                  ? { token }
                  : { token, passphrase },
            ),
      )
      history.replaceState(null, '', location.pathname)
      onLogin(result)
    } catch (e) {
      const message = (e as Error).message
      setError(method === 'cloudflare' ? `Cloudflare sign-in failed: ${message}` : message)
    } finally {
      setPending(null)
    }
  }

  return (
    <Frame>
      <span className="kicker">Workspace access</span>
      <h2>
        {first
          ? 'Sign in to your workspace'
          : mode === 'invite'
            ? 'Join your team'
            : mode === 'token'
              ? 'Administrator access'
              : 'Welcome back'}
      </h2>
      <p>
        {first
          ? 'Use the email and password from the file your desktop agent saved. You can change your password anytime from your profile.'
          : mode === 'invite'
            ? 'Choose a passphrase of at least 16 characters.'
            : mode === 'token'
              ? 'For recovery, use the administrator token from your vault. New installation? Choose First sign-in below.'
              : cloudflare
                ? 'Sign in with Cloudflare or use your work email and password.'
                : 'Sign in with your work email and password.'}
      </p>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          void signIn('form')
        }}
      >
        {mode === 'email' && cloudflare && (
          <button
            type="button"
            className="btn primary big"
            disabled={busy}
            onClick={() => void signIn('cloudflare')}
          >
            {pending === 'cloudflare' ? 'Signing in…' : 'Continue with Cloudflare'}
            <ArrowRight />
          </button>
        )}
        {(mode === 'email' || first) && (
          <Field label="Email address">
            <input
              required
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>
        )}
        {mode !== 'email' && !first && (
          <Field label={mode === 'token' ? 'Admin token' : 'Invitation code'}>
            <input
              required
              type="password"
              autoComplete="off"
              value={token}
              onChange={(e) => setToken(e.target.value.trim())}
            />
          </Field>
        )}
        {mode !== 'token' && (
          <Field label={mode === 'invite' ? 'Passphrase' : 'Password'}>
            <input
              required
              type="password"
              minLength={mode === 'invite' ? 16 : undefined}
              autoComplete={mode === 'invite' ? 'new-password' : 'current-password'}
              value={passphrase}
              onChange={(e) => setPass(e.target.value)}
            />
          </Field>
        )}
        {error && <div role="alert">{error}</div>}
        <button className={mode === 'email' && cloudflare ? 'btn big' : 'btn primary big'} disabled={busy}>
          {pending === 'form' ? 'Signing in…' : mode === 'invite' ? 'Accept invitation' : 'Sign in'}
          <ArrowRight />
        </button>
      </form>
      <div className="entry-links">
        {[
          ['email', 'Member sign in'],
          ['first', 'First sign-in'],
          ['invite', 'Use an invitation'],
          ['token', 'Admin sign in'],
        ]
          .filter(([key]) => key !== mode)
          .map(([key, title]) => (
            <button
              key={key}
              disabled={busy}
              onClick={() => {
                if (location.hash === '#first' || location.hash.startsWith('#invite=') || key === 'first')
                  history.replaceState(null, '', location.pathname + (key === 'first' ? '#first' : ''))
                setMode(key)
                setError('')
                setToken('')
                setPass('')
              }}
            >
              {title}
            </button>
          ))}
      </div>
      <button className="demo-link" disabled={busy} onClick={tryDemo}>
        Explore with sample data <ArrowRight size={15} />
      </button>
    </Frame>
  )
}

export function AgentInstructions() {
  const endpoint = location.origin + '/mcp'
  const prompt =
    'Use the Execution Managment MCP server at ' +
    endpoint +
    '. Read workspace_context and workspace_schema. ' +
    interview +
    ' If we are migrating, call integration_setup with provider import. Ask whether we will keep using the old CRM. ' +
    staging +
    ' Use what you know about our company to propose a pipeline. Ask me only about consequential gaps, then use propose_onboarding to submit the company, pipeline, stages and any remaining questions for my review. Use integration_setup if I ask about a provider. Leave credential entry and consent to me.'
  return (
    <div className="stack">
      <p>
        Connect your assistant to this remote MCP endpoint using the deployment’s MCP token as a bearer
        credential.
      </p>
      <div className="copy-line">
        <code>{endpoint}</code>
        <CopyButton value={endpoint} />
      </div>
      <div className="agent-prompt">{prompt}</div>
      <div>
        <CopyButton label="Copy instructions" value={prompt} />
      </div>
    </div>
  )
}

export function Setup({
  data,
  me,
  save,
  refresh,
  demo,
  notify,
  onDone,
  openImport,
}: { onDone?: () => void; openImport?: () => void } & PageProps) {
  const [mode, setMode] = useState<'guided' | 'agent' | 'choose' | 'review'>(
    data.proposal ? 'review' : 'choose',
  )
  const [company, setCompany] = useState(data.proposal?.company || data.company)
  const [name, setName] = useState(me.name === 'Administrator' ? '' : me.name)
  const [email, setEmail] = useState(me.email)
  const defaultPipeline = 'New business'
  const defaultStages = 'Inquiry, Qualified, Proposal, Won, Lost'
  const [pipeline, setPipeline] = useState(data.proposal?.pipeline || defaultPipeline)
  const [stages, setStages] = useState(data.proposal?.stages.join(', ') || defaultStages)
  const [busy, setBusy] = useState(false)
  const options = [
    {
      icon: ListChecks,
      title: 'Guide me through setup',
      note: 'Answer a few questions about your team and sales process.',
      id: 'guided',
    },
    {
      icon: Bot,
      title: 'Use my AI agent',
      note: 'Bring your business context and review a proposal.',
      id: 'agent',
    },
    {
      icon: SquareDashed,
      title: 'Start blank',
      note: 'Open an empty workspace and configure it in Settings.',
      id: 'blank',
    },
  ] as const
  const review = () => {
    if (!data.proposal) return
    setCompany(data.proposal.company)
    setPipeline(data.proposal.pipeline)
    setStages(data.proposal.stages.join(', '))
    setMode('review')
  }
  async function discardProposal() {
    if (busy || !data.proposal) return
    setBusy(true)
    const ok = await save({ proposal: undefined }, 'Proposal discarded. Your agent can submit another.')
    setBusy(false)
    if (!ok) return
    setCompany(data.company)
    setPipeline(defaultPipeline)
    setStages(defaultStages)
    setMode('agent')
  }
  async function complete(blank = false) {
    const names = stages
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
    if (!blank && (!names.length || new Set(names).size !== names.length)) {
      notify('Enter distinct stage names.')
      return
    }
    const id = newId()
    setBusy(true)
    const ok = await save(
      {
        setupComplete: true,
        company: blank ? data.company || 'My workspace' : company.trim(),
        proposal: undefined,
        ...(blank
          ? {}
          : {
              members: data.members.map((m) =>
                m.id === me.id ? { ...m, name: name.trim() || m.name, email: email.trim() } : m,
              ),
              pipelines: [...data.pipelines, { id, name: pipeline.trim() }],
              stages: [...data.stages, ...makeStages(names, id)],
            }),
      },
      'Workspace ready',
    )
    setBusy(false)
    if (ok) onDone?.()
    return ok
  }
  return (
    <Frame>
      <span className="kicker">Workspace setup</span>
      {mode === 'choose' ? (
        <>
          <h2>Make it yours.</h2>
          <p>
            Choose how you’d like to get started. After setup, select <b>Connect AI</b> on Overview to enter
            an API key or sign in with Codex CLI or Claude Code.
          </p>
          <div className="stack">
            {openImport && !data.proposal && (
              <button
                className="setup-option"
                disabled={busy}
                onClick={async () => {
                  if (data.setupComplete || (await complete(true))) {
                    onDone?.()
                    openImport()
                  }
                }}
              >
                <Upload />
                <div>
                  <b>Move from another CRM</b>
                  <small>
                    {data.setupComplete
                      ? 'Plan your cutover and import records.'
                      : 'Open a blank workspace, choose what to keep and plan your final import.'}
                  </small>
                </div>
                <ArrowRight size={17} />
              </button>
            )}
            {options.map((o) => (
              <button
                key={o.id}
                className="setup-option"
                disabled={busy}
                onClick={() => (o.id === 'blank' ? complete(true) : setMode(o.id))}
              >
                <o.icon />
                <div>
                  <b>{o.title}</b>
                  <small>{o.note}</small>
                </div>
                <ArrowRight size={17} />
              </button>
            ))}
          </div>
          {data.proposal && (
            <button className="btn" onClick={review}>
              Review agent proposal
            </button>
          )}
        </>
      ) : mode === 'agent' ? (
        <>
          <h2>Bring your agent.</h2>
          <AgentInstructions />
          <div className="entry-links">
            {data.proposal ? (
              <button onClick={review}>
                Review proposal <ArrowRight size={15} />
              </button>
            ) : (
              <button
                onClick={async () => {
                  await refresh()
                  notify(
                    demo
                      ? 'Connect an installed workspace to receive agent proposals.'
                      : 'Checked for new proposals.',
                  )
                }}
              >
                <RefreshCw size={15} /> Check for proposal
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <h2>{mode === 'review' ? 'Review your setup' : 'Tell us about your work.'}</h2>
          {mode === 'review' && data.proposal?.questions.map((q) => <p key={q}>{q}</p>)}
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              void complete()
            }}
          >
            <Field label="Company">
              <input required value={company} onChange={(e) => setCompany(e.target.value)} />
            </Field>
            <Field label="Your name">
              <input required value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label="Your work email">
              <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
            </Field>
            <Field label="What do you call your sales pipeline?">
              <input required value={pipeline} onChange={(e) => setPipeline(e.target.value)} />
            </Field>
            <Field label="Stages, separated by commas">
              <textarea required rows={2} value={stages} onChange={(e) => setStages(e.target.value)} />
            </Field>
            <button className="btn primary big" disabled={busy || !company.trim() || !pipeline.trim()}>
              <Check /> {onDone ? 'Add pipeline and save' : 'Create workspace'}
            </button>
          </form>
        </>
      )}
      <div className="entry-links">
        {mode === 'review' && data.proposal && (
          <button disabled={busy} onClick={() => void discardProposal()}>
            Discard proposal
          </button>
        )}
        {mode !== 'choose' && (
          <button onClick={() => setMode('choose')}>
            <ArrowLeft size={15} /> All setup options
          </button>
        )}
        {onDone && <button onClick={onDone}>Back to workspace</button>}
      </div>
    </Frame>
  )
}
