import { KeyRound, Terminal } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api, CopyButton } from './ui'
import { chatPrompt } from './personal-connection'
import { gateways, type Gateway } from './assistant'
import {
  modelCatalogRoute,
  scopeLabels,
  type ConnectionScope,
  type ConnectionScopes,
  type ProviderModel,
  type SavedConnection,
} from './ai-connection'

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
        <p>Chat in the CRM with your provider’s models. Usage is billed to the account that owns the key.</p>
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
          <Terminal size={18} /> Pair for chat inside the CRM
        </h3>
        <p>
          Your desktop agent can pair your signed-in Codex or Claude Code with AI studio. For CRM tools inside
          your own assistant, use Profile → Personal MCP instead.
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

const keyUrls: Record<Gateway, string> = {
  refuseless: 'https://refuseless.com/console/api-keys',
  openrouter: 'https://openrouter.ai/settings/keys',
  cheaperinference: 'https://www.cheaperinference.com/docs',
}

export function ProviderConnection({
  provider,
  scopes,
  admin,
  members,
  accessPlan,
  openTeam,
  editable,
  pending,
  demo,
  save,
  disconnect,
}: {
  provider: Gateway
  scopes?: ConnectionScopes
  admin: boolean
  members: number
  accessPlan?: { names: string[]; roleNames: string[] }
  openTeam: () => void
  editable?: boolean
  pending: boolean
  demo: boolean
  save: (scope: ConnectionScope, model: string, key: string, grantAll: boolean) => void
  disconnect: (scope: ConnectionScope) => void
}) {
  const [scope, setScope] = useState<ConnectionScope>(
    admin ? (scopes?.active ?? (scopes?.team?.hasKey ? 'team' : 'personal')) : 'personal',
  )
  const [grantAll, setGrantAll] = useState(false)
  const activeMembers = members + (accessPlan?.names.length ?? 0)
  const existing = scope === 'personal' ? scopes?.personal : scopes?.team
  return (
    <div className="studio-box studio-connection">
      <h3>{gateways[provider]} connection</h3>
      {demo ? (
        <p>API connections are disabled in the sample workspace.</p>
      ) : editable === undefined ? (
        <p role="status">Checking key storage…</p>
      ) : !editable ? (
        admin ? (
          <HostHelp />
        ) : (
          <p>Ask an administrator to enable encrypted API key storage.</p>
        )
      ) : (
        <>
          {scopes?.active && <p>Current connection · {scopeLabels[scopes.active]}</p>}
          {admin ? (
            <label>
              Use this connection for
              <select
                aria-label="Use this connection for"
                value={scope}
                disabled={pending}
                onChange={(event) => {
                  setGrantAll(false)
                  setScope(event.target.value as ConnectionScope)
                }}
              >
                <option value="personal">Just me</option>
                <option value="team">Whole team</option>
              </select>
            </label>
          ) : (
            <p>Connection scope · Just me</p>
          )}
          {scope === 'personal' ? (
            <p>Only you use this key. Your personal connection takes priority when you use this provider.</p>
          ) : (
            <>
              <p>
                {members} of {activeMembers} active people can use the team connection. Usage is billed to the
                account that owns this key.
              </p>
              {accessPlan && members < activeMembers && (
                <div className="studio-team-access">
                  <label className="studio-grant-all">
                    <input
                      type="checkbox"
                      checked={grantAll}
                      disabled={pending}
                      onChange={(e) => setGrantAll(e.target.checked)}
                    />
                    Also enable API chat for all {activeMembers} active people on save
                  </label>
                  <p>They can use all shared AI connections with their existing CRM permissions.</p>
                  {accessPlan.roleNames.length > 0 && (
                    <p>
                      This also enables API chat for current and future members of these roles &mdash;{' '}
                      {accessPlan.roleNames.join(', ')}.
                    </p>
                  )}
                  <details>
                    <summary>Review {accessPlan.names.length} people gaining access</summary>
                    <p>{accessPlan.names.join(', ')}</p>
                  </details>
                  <p>For individual access, choose AI access &amp; actions &rarr; Use API chat in Team.</p>
                  <button type="button" className="btn small" disabled={pending} onClick={openTeam}>
                    Go to Team
                  </button>
                </div>
              )}
            </>
          )}
          <ModelSettings
            key={scope + ':' + (existing?.model ?? '') + ':' + Boolean(existing?.hasKey)}
            provider={provider}
            scope={scope}
            existing={existing}
            pending={pending}
            save={(scope, model, key) => save(scope, model, key, scope === 'team' && grantAll)}
            disconnect={disconnect}
          />
        </>
      )}
    </div>
  )
}

const customModel = '*custom*'

function ModelSettings({
  provider,
  scope,
  existing,
  pending,
  save,
  disconnect,
}: {
  provider: Gateway
  scope: ConnectionScope
  existing?: SavedConnection | null
  pending: boolean
  save: (scope: ConnectionScope, model: string, key: string) => void
  disconnect: (scope: ConnectionScope) => void
}) {
  const [key, setKey] = useState('')
  const [model, setModel] = useState(existing?.model ?? '')
  const [custom, setCustom] = useState(false)
  const [models, setModels] = useState<ProviderModel[]>([])
  const [loading, setLoading] = useState(false)
  const [catalogMessage, setCatalogMessage] = useState('')
  const request = useRef<AbortController | null>(null)
  const hasSavedKey = Boolean(existing?.hasKey)
  const hasDraftKey = Boolean(key.trim())
  const selected = models.some(({ id }) => id === model)

  async function loadModels(draftKey?: string) {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setLoading(true)
    setCatalogMessage('')
    try {
      const { models: available } = await api<{ models: ProviderModel[] }>(
        modelCatalogRoute,
        { provider, scope, ...(draftKey ? { key: draftKey } : {}) },
        'POST',
        controller.signal,
      )
      if (controller.signal.aborted) return
      setModels(available)
      if (!available.length)
        setCatalogMessage('The provider returned no chat models. Enter a custom model ID.')
    } catch (error) {
      if (!controller.signal.aborted) setCatalogMessage((error as Error).message)
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }

  useEffect(() => {
    if (hasSavedKey && !hasDraftKey) void loadModels()
    return () => request.current?.abort()
  }, [provider, scope, hasSavedKey, hasDraftKey])

  return (
    <form
      className="studio-connection-form"
      onSubmit={(event) => {
        event.preventDefault()
        save(scope, model.trim(), key.trim())
      }}
    >
      <label>
        {hasSavedKey ? 'Replace API key (optional)' : 'API key'}
        <input
          autoComplete="off"
          type="password"
          value={key}
          disabled={pending}
          maxLength={2048}
          required={!hasSavedKey}
          onChange={(event) => {
            request.current?.abort()
            setLoading(false)
            setModels([])
            setCatalogMessage('')
            setKey(event.target.value)
          }}
        />
      </label>
      {!hasSavedKey && (
        <p>
          <a href={keyUrls[provider]} target="_blank" rel="noreferrer">
            Get a provider API key
          </a>
        </p>
      )}
      <button
        type="button"
        className="btn small studio-load-models"
        disabled={pending || loading || !(hasSavedKey || hasDraftKey)}
        onClick={() => void loadModels(key.trim() || undefined)}
      >
        {loading ? 'Loading models…' : models.length ? 'Refresh models' : 'Load models'}
      </button>
      {catalogMessage && <p role="status">{catalogMessage}</p>}
      {models.length > 0 && (
        <label>
          Model
          <select
            aria-label="Model"
            value={custom ? customModel : model || ''}
            disabled={pending}
            onChange={(event) => {
              const value = event.target.value
              setCustom(value === customModel)
              if (value !== customModel) setModel(value)
            }}
          >
            <option value="">Choose a model</option>
            {!custom && model && !selected && <option value={model}>{model} (custom)</option>}
            {models.map(({ id, name }) => (
              <option value={id} key={id}>
                {id === name ? id : `${name} (${id})`}
              </option>
            ))}
            <option value={customModel}>Enter a custom model ID</option>
          </select>
        </label>
      )}
      {(custom || !models.length) && (
        <label>
          {models.length ? 'Custom model ID' : 'Model ID'}
          <input
            required
            value={model}
            maxLength={160}
            disabled={pending}
            placeholder="Exact ID from the provider"
            onChange={(event) => setModel(event.target.value)}
          />
        </label>
      )}
      <div className="actions">
        <button className="btn primary" disabled={pending || !model.trim() || !(hasSavedKey || hasDraftKey)}>
          {hasSavedKey ? 'Save changes' : 'Save connection'}
        </button>
        {existing?.saved && (
          <button type="button" className="btn" disabled={pending} onClick={() => disconnect(scope)}>
            Disconnect {scope === 'personal' ? 'personal key' : 'saved team connection'}
          </button>
        )}
      </div>
    </form>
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
  return (
    <div className="studio-box cli-setup">
      <h3>Chat here with {codex ? 'Codex CLI' : 'Claude Code'}</h3>
      <p>
        Copy these instructions into your desktop agent. It checks your sign-in and runs the connector on your
        computer. If it cannot access the app, sign in there and retry, or choose an API key in Connect AI if
        permitted.{' '}
        <a
          href={codex ? 'https://developers.openai.com/codex/cli/' : 'https://code.claude.com/docs/en/setup'}
          target="_blank"
          rel="noreferrer"
        >
          Get {codex ? 'Codex' : 'Claude Code'} ↗
        </a>
      </p>
      <div>
        <CopyButton label="Copy chat setup instructions" value={chatPrompt(location.origin, client)} />
      </div>
      <p>
        When the agent is ready, get a pairing code and enter it in the private field for {location.host}.
        Never use your Personal MCP key here. Chat opens here automatically. Only this session’s requests,
        recent chat and CRM context go to your CLI. Connecting replaces any previous CLI for this session.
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
