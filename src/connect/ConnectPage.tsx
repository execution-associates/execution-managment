import { useCallback, useEffect, useState } from 'react'
import { Login } from '../Setup'
import { api } from '../ui'
import { roleNames } from '../mcp-policy'
import type { Role } from '../model'

type Request = {
  app: string
  returnsTo: string
  company: string
  member: { name: string; email: string; role: Role }
}

export default function ConnectPage({ search }: { search: string }) {
  const [request, setRequest] = useState<Request>()
  const [signIn, setSignIn] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    setError('')
    try {
      const response = await fetch('/api/oauth/request' + search)
      const body = (await response.json()) as Request & { error: string }
      setSignIn(response.status === 401)
      if (response.ok) setRequest(body)
      else if (response.status !== 401) setError(body.error)
    } catch {
      setError('Could not reach the CRM. Check your connection and reload this page.')
    }
  }, [search])
  useEffect(() => {
    void load()
  }, [load])
  async function answer(allow: boolean) {
    setBusy(true)
    setError('')
    try {
      const { redirect } = await api<{ redirect: string }>('oauth/approve', {
        allow,
        request: Object.fromEntries(new URLSearchParams(search)),
      })
      location.assign(redirect)
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }
  if (signIn) return <Login onLogin={() => void load()} tryDemo={() => location.assign('/')} />
  return (
    <main className="sign-card" aria-busy={busy || (!request && !error)}>
      {request ? (
        <>
          <h1>Let {request.app} act as you?</h1>
          <p>
            <strong>{request.app}</strong> wants to use {request.company || 'this workspace'} as{' '}
            <strong>{request.member.name}</strong>
            {request.member.email && ` (${request.member.email})`}.
          </p>
          <p>
            It will be able to <strong>do everything you can</strong> as{' '}
            {roleNames[request.member.role].toLowerCase()}. That includes reading and changing records and
            sending email in your name. It keeps up with changes to your access.
          </p>
          <p>
            Continue only if you just started this yourself. The app chose its own name. After you allow it,
            you return to <strong>{request.returnsTo}</strong>.
          </p>
          <div className="sign-actions">
            <button className="btn primary big" disabled={busy} onClick={() => void answer(true)}>
              Allow
            </button>
            <button className="btn big" disabled={busy} onClick={() => void answer(false)}>
              Cancel
            </button>
          </div>
          <p className="sign-quiet">Disconnect it anytime under Profile → Personal MCP.</p>
        </>
      ) : (
        !error && <p role="status">Checking the request…</p>
      )}
      {error && (
        <p className="sign-error" role="alert">
          {error}
        </p>
      )}
    </main>
  )
}
