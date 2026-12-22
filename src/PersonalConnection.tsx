import { useEffect, useRef, useState } from 'react'
import { CopyButton } from './ui'
import { checkPersonalKey, clientNames, personalPrompt, type DesktopClient } from './personal-connection'

export function PersonalConnection({
  endpoint,
  issued,
  version,
  active,
}: {
  endpoint: string
  issued: string
  version: string
  active: boolean
}) {
  const [client, select] = useState<DesktopClient>('auto')
  const input = useRef<HTMLInputElement>(null)
  const abort = useRef<AbortController | null>(null)
  const [error, fail] = useState('')
  const [tools, setTools] = useState<string[]>()
  const [busy, setBusy] = useState(false)
  useEffect(() => () => abort.current?.abort(), [])
  async function check() {
    if (busy) return
    const key = issued || input.current?.value.trim() || ''
    if (input.current) input.current.value = ''
    const controller = new AbortController()
    abort.current = controller
    setBusy(true)
    fail('')
    setTools(undefined)
    try {
      const names = await checkPersonalKey(
        key,
        version,
        AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
      )
      if (!controller.signal.aborted) setTools(names)
    } catch (e) {
      if (!controller.signal.aborted) fail(e instanceof Error ? e.message : 'Check failed. Please retry.')
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  const prompt = personalPrompt(endpoint, client)
  return (
    <section className="mcp-status stack">
      <h3>Connect my AI app</h3>
      <p>
        Use your CRM tools from your own assistant. Paste the instructions into your desktop agent. Enter your
        key only when a private field opens for <strong>{location.host}</strong>.
      </p>
      <label className="field">
        Assistant
        <select value={client} onChange={(e) => select(e.target.value as DesktopClient)}>
          {Object.entries(clientNames).map(([id, label]) => (
            <option value={id} key={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {active ? (
        <div>
          <CopyButton label="Copy connection instructions" value={prompt} />
        </div>
      ) : (
        <p>Choose Create personal key above to get started.</p>
      )}
      <details>
        <summary>Review instructions</summary>
        <p>{prompt}</p>
      </details>
      {active && (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault()
            void check()
          }}
        >
          {!issued && (
            <label className="field">
              Check an existing personal key
              <input
                type="password"
                autoComplete="off"
                spellCheck={false}
                required
                ref={input}
                maxLength={80}
                onChange={() => {
                  fail('')
                  setTools(undefined)
                }}
                disabled={busy}
              />
            </label>
          )}
          <small>
            Check access to this CRM only. This lists tools without opening records or saving your key.
          </small>
          <div>
            <button className="btn small" disabled={busy}>
              {busy ? 'Checking…' : 'Check key'}
            </button>
          </div>
          {tools && (
            <div role="status">
              <strong>
                Key verified · {tools.length} {tools.length === 1 ? 'tool' : 'tools'}
              </strong>
              <p>{tools.join(', ')}</p>
              <small>
                To finish, use the instructions above and confirm the tool list in your assistant.
              </small>
            </div>
          )}
          {error && <p role="alert">{error}</p>}
        </form>
      )}
      <details>
        <summary>Connect in an app without a desktop agent</summary>
        <p>
          Open the app’s MCP connections, add a Streamable HTTP server at <code>{endpoint}</code>, choose
          Bearer and enter your personal key in its secure field. Refresh tools. If the app only supports
          OAuth, use a compatible client or contact your admin.
        </p>
      </details>
    </section>
  )
}
