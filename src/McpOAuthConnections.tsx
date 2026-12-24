import { useEffect, useState } from 'react'
import type { OAuthConnection } from './mcp-oauth'
import { browserPrompt } from './personal-connection'
import { api, CopyButton } from './ui'
import './mcp-oauth.css'

// Apps that signed in through the browser. A member sees their own; an administrator can disconnect others'.
export function McpOAuthConnections({
  endpoint,
  memberId,
  version,
}: {
  endpoint: string
  memberId?: string
  version: string
}) {
  const [rows, setRows] = useState<OAuthConnection[]>()
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const path = 'mcp-oauth' + (memberId ? '?member=' + encodeURIComponent(memberId) : '')
  useEffect(() => {
    const controller = new AbortController()
    const load = () =>
      api<{ connections: OAuthConnection[] }>(path, undefined, 'GET', controller.signal)
        .then((data) => {
          setRows(data.connections)
          fail('')
        })
        .catch((e) => {
          if (!controller.signal.aborted) fail(e.message)
        })
    void load()
    // The member approves in another tab, then comes back here.
    window.addEventListener('focus', load)
    return () => {
      controller.abort()
      window.removeEventListener('focus', load)
    }
  }, [path, version])
  async function disconnect(row: OAuthConnection) {
    if (busy || !window.confirm('Disconnect ' + row.name + '? It will need to sign in again.')) return
    setBusy(true)
    fail('')
    try {
      await api(path, { action: 'disconnect', id: row.id })
      setRows((current) => current?.filter((item) => item.id !== row.id))
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Could not disconnect. Please retry.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="mcp-status stack">
      <h3>{memberId ? 'Connected apps' : 'Connect with browser sign-in'}</h3>
      {!memberId && (
        <>
          <p>
            No key needed. Add the MCP address above to your app as a remote server. Your browser opens this
            CRM, where you choose what the app can do.
          </p>
          <div>
            <CopyButton label="Copy instructions for my assistant" value={browserPrompt(endpoint)} />
          </div>
        </>
      )}
      {rows?.length === 0 && <p>No apps connected.</p>}
      {!!rows?.length && (
        <ul className="oauth-connections">
          {rows.map((row) => (
            <li key={row.id}>
              <div>
                <strong>{row.name}</strong>
                <small>
                  {row.tools.length} {row.tools.length === 1 ? 'tool' : 'tools'} · Connected{' '}
                  {new Date(row.createdAt).toLocaleDateString()}
                  {row.lastUsed && <> · Last request {new Date(row.lastUsed).toLocaleString()}</>}
                </small>
              </div>
              <button
                type="button"
                className="btn small"
                aria-label={'Disconnect ' + row.name}
                disabled={busy}
                onClick={() => void disconnect(row)}
              >
                Disconnect
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
