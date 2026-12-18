import { KeyRound, Terminal } from 'lucide-react'
import { CopyButton } from './ui'
import { gateways, type Gateway } from './assistant'

export type Connection = Gateway | 'codex' | 'claude'
export const hostedDemo = location.hostname === 'crm-demo.execution.associates'
export function AIConnections({ choose, demo }: { choose: (provider: Connection) => void; demo: boolean }) {
  if (hostedDemo)
    return (
      <div className="studio-box">
        <p>
          Use a temporary Codex connection in this eight-hour demo. API keys and outbound services are
          disabled. Use fictional data only.
        </p>
        <a href="/demo/connect" target="_blank" rel="noreferrer">
          Connect Codex to this demo ↗
        </a>
      </div>
    )
  return (
    <div className="ai-choices">
      <section>
        <h3>
          <KeyRound size={18} /> Use an API key
        </h3>
        <p>
          Chat directly in the CRM. Enter a model ID and key from your provider. Usage is billed to that
          account.
        </p>
        <div className="actions">
          {(Object.keys(gateways) as Gateway[]).map((key) => (
            <button className="btn small" key={key} onClick={() => choose(key)}>
              {gateways[key]}
            </button>
          ))}
        </div>
      </section>
      <section>
        <h3>
          <Terminal size={18} /> Sign in with a CLI
        </h3>
        <p>
          Use your ChatGPT or Claude account on your computer. Pair once and keep the terminal open for live
          chat.
        </p>
        <div className="actions">
          <button className="btn small" onClick={() => choose('codex')}>
            Codex CLI
          </button>
          <button className="btn small" onClick={() => choose('claude')}>
            Claude Code
          </button>
        </div>
      </section>
      {demo && <small>Preview only. Sign in to your own installation to connect.</small>}
    </div>
  )
}
export function HostHelp() {
  const task =
    'Check that CREDENTIALS_KEY is configured with at least 32 random characters. Preserve any existing key. If missing, help me generate and securely back up a new key before enabling encrypted AI credential storage.'
  return (
    <div className="studio-box">
      <p>
        Enable encrypted key storage first. Use a private CREDENTIALS_KEY of at least 32 random characters.
        Back it up and keep the existing value if one is set.
      </p>
      <p>
        On Cloudflare, use your Worker’s Variables and Secrets. On a VM, use the private .env file and restart
        the service. Reload the CRM afterward.
      </p>
      <div>
        <CopyButton
          label="Copy host setup prompt"
          value={
            'Help me configure Execution Managment at ' +
            location.origin +
            '. Identify whether I use Cloudflare or a VM and verify the deployment. ' +
            task +
            ' Never print secrets or ask me to paste them into chat. Ask before changing the host or restarting. Verify the result.'
          }
        />
      </div>
    </div>
  )
}

export type LiveClient = 'claude' | 'codex'
export function CliSetup({
  client,
  code,
  begin,
  pending,
  demo,
}: {
  client: LiveClient
  code: string
  begin: () => void
  pending: boolean
  demo: boolean
}) {
  if (demo || hostedDemo) return <p>Live CLI connections are available on your own installation.</p>
  const codex = client === 'codex'
  const login = codex ? 'codex login' : 'claude auth login'
  const command = 'node crm-chat.mjs ' + client + ' ' + location.origin
  return (
    <div className="studio-box cli-setup">
      <h3>Connect {codex ? 'Codex CLI' : 'Claude Code'}</h3>
      <p>
        1. In a terminal on your computer, sign in with {codex ? 'ChatGPT' : 'Claude'}.{' '}
        <a
          href={codex ? 'https://developers.openai.com/codex/cli/' : 'https://code.claude.com/docs/en/setup'}
          target="_blank"
          rel="noreferrer"
        >
          Install the native CLI ↗
        </a>
      </p>
      <div className="copy-line">
        <code>{login}</code>
        <CopyButton label="Copy login command" value={login} />
      </div>
      <p>
        2.{' '}
        <a href="/crm-chat.mjs" download="crm-chat.mjs">
          Download the chat connector
        </a>{' '}
        and review it. In that folder, run this with Node.js 24.15 or newer. Keep the terminal open.
      </p>
      <div className="copy-line">
        <code>{command}</code>
        <CopyButton label="Copy connector command" value={command} />
      </div>
      <p>
        3. Paste a one-time code into the hidden terminal prompt. Chat opens here automatically. Only this
        session’s requests, recent chat and CRM context go to your CLI. Connecting replaces any previous CLI
        for this session.
      </p>
      <div className="actions">
        <button className="btn primary" disabled={pending} onClick={begin}>
          {code ? 'Replace code' : 'Get pairing code'}
        </button>
        {code && <CopyButton label="Copy one-time code" value={code} />}
      </div>
      {code && (
        <>
          <p role="status">
            Waiting for your CLI. The code expires in five minutes. Never paste it into a chat.
          </p>
          <details>
            <summary>Reveal for manual copy</summary>
            <code>{code}</code>
          </details>
        </>
      )}
    </div>
  )
}
