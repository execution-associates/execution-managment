import { useEffect, useState } from 'react'
import { api, CopyButton } from './ui'

type Connection = { id: string; name: string; createdAt: number; lastUsed: number | null }
const when = (time: number) => new Date(time).toLocaleString()

export function AgentConnections({ endpoint }: { endpoint: string }) {
  const [list, setList] = useState<Connection[]>()
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const load = () =>
    api<{ connections: Connection[] }>('oauth/connections').then(
      (r) => setList(r.connections),
      (e: Error) => fail(e.message),
    )
  useEffect(() => {
    void load()
  }, [])
  async function disconnect({ id, name }: Connection) {
    if (!window.confirm(`Disconnect ${name}? It loses access at once.`)) return
    wait(true)
    fail('')
    try {
      await api('oauth/connections', { action: 'disconnect', id })
      await load()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  return (
    <section className="mcp-status stack" aria-label="Connected agents">
      <h3>Connect your agent</h3>
      <p>
        Add this address as a custom connector or remote MCP server in your AI app, then sign in when it opens
        the CRM. Your agent acts as you and <strong>can do everything you can</strong>, including sending
        email.
      </p>
      <div>
        <code>{endpoint}</code> <CopyButton value={endpoint} label="Copy address" />
      </div>
      {list?.map((c) => (
        <div key={c.id}>
          <strong>{c.name}</strong>
          <small>
            {' '}
            Connected {when(c.createdAt)}
            {c.lastUsed && <> · Last used {when(c.lastUsed)}</>}
          </small>{' '}
          <button className="btn small" disabled={busy} onClick={() => void disconnect(c)}>
            Disconnect
          </button>
        </div>
      ))}
      {list && !list.length && <small>No agents are signed in as you.</small>}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
