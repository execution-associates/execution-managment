import { useDealPicker } from './deal-picker'
import { version } from '../package.json'
import { useEffect, useState } from 'react'
import {
  ArrowUpRight,
  Bot,
  Building2,
  Check,
  ChevronRight,
  Cloud,
  CreditCard,
  KeyRound,
  Mail,
  MessageSquare,
  Network,
  Plus,
  Settings2,
  Wallet,
} from 'lucide-react'
import { checkoutLinkUsable, type PageProps } from './model'
import { searchDestination } from './workspace-search'
import { api, CopyButton, Field, FormActions, Modal, PageHeader, money } from './ui'
import { names, type Provider, type Status } from './providers'
import Diagnostics from './Diagnostics'
import { AIConnections, hostedDemo, type Connection } from './AIConnections'
import { AgentInstructions } from './Setup'
import { ProviderDialog, useIntegrationStatus, type StorageStatus } from './ProviderDialog'

const providerList = Object.keys(names) as Provider[]
const providerIcons = {
  cloudflare: Cloud,
  twilio: MessageSquare,
  textlink: MessageSquare,
  resend: Mail,
  gmail: Mail,
  google: KeyRound,
  stripe: CreditCard,
  composio: Network,
  zernio: Network,
  adaptlypost: Network,
  robinreach: Network,
}

export default function Settings({
  data,
  me,
  save,
  notify,
  demo,
  setup,
  openStudio,
  openId,
}: PageProps & {
  setup: () => void
  openId?: string
  openStudio: (which: Connection | 'assistant' | 'website' | 'marketplace' | 'support' | 'voice') => void
}) {
  const [company, setCompany] = useState(data.company)
  const [name, setName] = useState(me.name)
  const [email, setEmail] = useState(me.email)
  const [selected, select] = useState<Provider | undefined>(() => providerList.find((key) => key === openId))
  const [info, setInfo] = useState<Status>()
  const [vault, setVault] = useState<StorageStatus>()
  const [tab, change] = useState(() =>
    openId === 'ai'
      ? 'AI agents'
      : selected || openId === 'integrations' || new URLSearchParams(location.search).has('gmail')
        ? 'Integrations'
        : 'General',
  )
  async function load() {
    if (demo || me.role !== 'admin') return
    try {
      const [status, secrets] = await Promise.all([
        api<Status>('integrations'),
        api<StorageStatus>('providers/status'),
      ])
      setInfo(status)
      setVault(secrets)
    } catch (e) {
      notify((e as Error).message)
    }
  }
  useEffect(() => {
    void load()
    const gmail = new URLSearchParams(location.search).get('gmail')
    if (gmail) {
      notify(
        gmail === 'connected'
          ? 'Gmail authorization completed.'
          : 'Gmail was not connected. Check your Google OAuth client and try again.',
      )
      history.replaceState(null, '', location.pathname + location.hash)
    }
  }, [])
  return (
    <>
      <PageHeader title="Settings" description="Manage your workspace and connected services." />
      <div className="tabs">
        {['General', 'Integrations', 'AI agents', 'Diagnostics'].map((t) => (
          <button key={t} className={t === tab ? 'selected' : ''} onClick={() => change(t)}>
            {t}
          </button>
        ))}
      </div>
      {tab === 'Diagnostics' && me.role === 'admin' && <Diagnostics demo={demo} />}
      {tab === 'General' && (
        <div className="settings-stack">
          <section className="card inset stack">
            <h2>Optional tools</h2>
            <p>
              Draft automations, customize the workspace or publish a website with lead and booking forms.
            </p>
            <div className="actions">
              <button className="btn" onClick={() => change('AI agents')}>
                <KeyRound />
                Connect AI
              </button>
              <button className="btn" onClick={() => openStudio('assistant')}>
                <Bot />
                AI studio
              </button>
              <button className="btn" onClick={() => openStudio('support')}>
                Customer support
              </button>
              <button className="btn" onClick={() => openStudio('marketplace')}>
                Module marketplace
              </button>
              <button className="btn" onClick={() => openStudio('website')}>
                Website builder
              </button>
            </div>
          </section>
          <details className="card inset">
            <summary>Software updates · v{version}</summary>
            <p>
              <a
                href="https://github.com/execution-associates/execution-managment/releases/latest"
                target="_blank"
                rel="noreferrer"
              >
                See latest release ↗
              </a>{' '}
              · On GitHub, choose Watch → Custom → Releases to hear about updates.
            </p>
            <CopyButton
              label="Copy upgrade prompt for Claude or Codex"
              value="Update my existing Execution Managment CRM to the newest stable release at https://github.com/execution-associates/execution-managment/releases/latest. Identify my current version, deployment target (Cloudflare or VM), and any custom changes. Keep my existing domain, database, files, secrets, integrations and branding. Never display secrets or ask for them in chat. Verify a restorable backup and show me a rollback plan. Review the release notes and migrations, merge safely in a separate branch, and test before deploying. Ask before changing production. After approval, upgrade the existing deployment, verify /api/health, sign-in, existing data, Connect AI and Files, and tell me the installed version. Help me connect my preferred AI privately and test chat with a harmless question. If you lack access, tell me exactly what is missing."
            />
            <p>
              Check for stable releases on your deployment machine. Your CRM administrator can schedule
              upgrades after setting up backups and health checks. Customized installations should review
              updates in a branch.
            </p>
            <code>node scripts/release-update.mjs check</code>
            <p>
              <a
                href="https://github.com/execution-associates/execution-managment/blob/main/docs/updates.md"
                target="_blank"
                rel="noreferrer"
              >
                Set up updates for Cloudflare or a VM ↗
              </a>
            </p>
          </details>
          <form
            className="card inset stack"
            onSubmit={(e) => {
              e.preventDefault()
              void save(
                {
                  company: company.trim(),
                  members: data.members.map((m) =>
                    m.id === me.id ? { ...m, name: name.trim(), email: email.trim() } : m,
                  ),
                },
                'Workspace saved',
              )
            }}
          >
            <h2 className="row">
              <Building2 size={19} /> Workspace details
            </h2>
            <Field label="Company name">
              <input required value={company} onChange={(e) => setCompany(e.target.value)} />
            </Field>
            <div className="form-grid">
              <Field label="Your name">
                <input required value={name} onChange={(e) => setName(e.target.value)} />
              </Field>
              <Field label="Work email">
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
              </Field>
            </div>
            {me.id !== 'administrator' && email.trim().toLowerCase() !== me.email.trim().toLowerCase() && (
              <small>
                Changing your email signs you out on other devices. Use the new address with your current
                passphrase.
              </small>
            )}
            <div>
              <button
                className="btn primary"
                disabled={!company.trim() || !name.trim() || (me.id !== 'administrator' && !email.trim())}
              >
                Save changes
              </button>
            </div>
          </form>
          <div className="card inset stack">
            <h2>Workspace setup</h2>
            <p>
              Run the guided setup or review a configuration from your own AI agent. New pipelines are added
              alongside existing ones.
            </p>
            <div>
              <button className="btn" onClick={setup}>
                <Settings2 />
                {data.proposal ? 'Review agent proposal' : 'Open setup'}
              </button>
            </div>
          </div>
        </div>
      )}
      {tab === 'AI agents' && (
        <div className="card inset stack settings-stack">
          <h2 className="row">
            <Bot size={19} /> Connect your assistant
          </h2>
          <AIConnections demo={demo} choose={openStudio} />
          <button className="btn" onClick={() => openStudio('assistant')}>
            Open AI studio
          </button>
          {!hostedDemo && (
            <details>
              <summary>Advanced MCP access and onboarding</summary>
              <AgentInstructions />
            </details>
          )}
          <div>
            <button className="btn" onClick={setup}>
              Review setup
            </button>
          </div>
        </div>
      )}
      {tab === 'Integrations' && (
        <>
          <button className="btn" onClick={() => openStudio('voice')}>
            <MessageSquare />
            Voice setup · Website, Twilio or Vonage
          </button>
          <button className="btn" onClick={() => change('AI agents')}>
            <Bot />
            Connect AI · API keys and CLI sign-in
          </button>
          <div className="provider-grid">
            {providerList.map((key) => {
              const Icon = providerIcons[key]
              const ready =
                key === 'google'
                  ? vault?.oauth
                  : key === 'gmail'
                    ? info?.configured.gmail && !vault?.oauth
                    : info?.configured[key]
              return (
                <button key={key} className="card provider" onClick={() => select(key)}>
                  <span className="provider-icon">
                    <Icon size={21} />
                  </span>
                  <span>
                    <b>{names[key]}</b>
                    <small>
                      {ready
                        ? 'Configured'
                        : key === 'google' && vault?.client
                          ? 'Authorize access'
                          : demo
                            ? 'Explore setup'
                            : info
                              ? 'Set up'
                              : 'Checking…'}
                    </small>
                  </span>
                  {ready ? <Check size={17} /> : <ChevronRight size={17} />}
                </button>
              )
            })}
          </div>
          <div className="card inset stack">
            <h2>Email limits</h2>
            <p>
              Cloudflare Email Sending supports transactional mail. Workers Paid includes 3,000 messages per
              account each month, then $0.35 per 1,000. Daily limits depend on the account. The free plan
              sends to verified destinations only.
            </p>
            <div className="actions">
              <a
                className="btn small"
                href="https://developers.cloudflare.com/email-service/platform/limits/#need-a-higher-limit"
                target="_blank"
                rel="noreferrer"
              >
                Request a higher limit <ArrowUpRight />
              </a>
              <button className="btn small" onClick={() => select('resend')}>
                Set up Resend
              </button>
            </div>
            <p>
              Workflow delivery is {info?.automationEnabled ? 'enabled' : 'paused'}. Scheduled social
              publishing is {info?.socialEnabled ? 'enabled' : 'paused'}. Deployment owners control these
              switches on the server.
            </p>
          </div>
        </>
      )}
      {selected && (
        <ProviderDialog
          provider={selected}
          initialVault={vault}
          demo={demo}
          me={me}
          notify={notify}
          onSaved={load}
          onClose={() => select(undefined)}
        />
      )}
    </>
  )
}

export function Payments({
  data,
  notify,
  refresh,
  demo,
  me,
  openId,
  dealTotals,
}: PageProps & { openId?: string }) {
  const [open, show] = useState(false)
  const [busy, setBusy] = useState(false)
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const [connecting, setConnecting] = useState(false)
  const { status, reload } = useIntegrationStatus(!demo)
  const ready = status?.configured.stripe
  const admin = me.role === 'admin'
  const picker = useDealPicker({ data, demo, dealTotals }, open)
  const available = picker.deals.filter(
    (d) => d.contactId && !data.stages.some((s) => s.id === d.stageId && s.outcome === 'lost'),
  )
  const [id, choose] = useState(available[0]?.id ?? '')
  const [amount, setAmount] = useState(String(available[0]?.value || ''))
  return (
    <>
      <PageHeader
        title="Payments"
        description="Track deposits and balances for your deals."
        actions={
          <>
            {admin && (
              <button className={ready ? 'btn' : 'btn primary'} onClick={() => setConnecting(true)}>
                <CreditCard />
                {ready ? 'Manage Stripe' : 'Connect Stripe'}
              </button>
            )}
            <button
              className={ready || !admin ? 'btn primary' : 'btn'}
              onClick={() => {
                show(true)
                setUrl('')
                setError('')
              }}
            >
              <Plus />
              Request payment
            </button>
          </>
        }
      />
      <div className="card table-card">
        <div className="inset row">
          <Wallet size={19} />
          <h2>
            {money(data.payments.filter((p) => p.status === 'paid').reduce((n, p) => n + p.amount, 0))}{' '}
            received
          </h2>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Deal</th>
                <th>Amount</th>
                <th>Created</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {[...data.payments].reverse().map((p) => (
                <tr key={p.id} {...searchDestination(p.id === openId)}>
                  <td>{data.deals.find((d) => d.id === p.dealId)?.title || 'Archived deal'}</td>
                  <td>{money(p.amount)}</td>
                  <td>{new Date(p.createdAt).toLocaleDateString()}</td>
                  <td>
                    <span className="pill">
                      {p.status === 'pending' && p.url && !checkoutLinkUsable(p) ? 'expired' : p.status}
                    </span>
                  </td>
                  <td>{checkoutLinkUsable(p) && <CopyButton value={p.url} label="Copy checkout link" />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!data.payments.length && (
          <div className="empty">
            {ready === false
              ? admin
                ? 'Connect Stripe to create checkout links and track payments here.'
                : 'Ask a workspace administrator to connect Stripe to accept payments.'
              : 'Create your first payment request from a deal with a contact.'}
          </div>
        )}
      </div>
      {open && (
        <Modal title="Request payment" onClose={() => show(false)}>
          {url ? (
            <div className="stack">
              <p>Share this Stripe Checkout link with your customer.</p>
              <div className="copy-line">
                <code>{url}</code>
                <CopyButton value={url} />
              </div>
            </div>
          ) : (
            <form
              className="stack"
              onSubmit={async (e) => {
                e.preventDefault()
                setBusy(true)
                try {
                  const link = await api<{ url: string }>('checkout', { dealId: id, amount: Number(amount) })
                  setUrl(link.url)
                  await refresh()
                } catch (e) {
                  setError((e as Error).message)
                } finally {
                  setBusy(false)
                }
              }}
            >
              {picker.search}
              <Field label="Deal">
                <select
                  value={id}
                  required
                  onChange={(e) => {
                    choose(e.target.value)
                    setAmount(String(available.find((d) => d.id === e.target.value)?.value || ''))
                  }}
                >
                  {picker
                    .options(id)
                    .filter((d) => available.includes(d))
                    .map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.title}
                      </option>
                    ))}
                </select>
              </Field>
              {!id && <p>Link a contact to a deal in Pipeline first.</p>}
              <Field label="Amount (USD)">
                <input
                  required
                  min="0.50"
                  step="0.01"
                  type="number"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
              </Field>
              {!ready && (
                <p>
                  {demo
                    ? 'Use an installed workspace to create live checkout links.'
                    : status === null
                      ? 'Stripe status unavailable.'
                      : status === undefined
                        ? 'Checking Stripe…'
                        : admin
                          ? 'Connect Stripe to accept payments.'
                          : 'Ask a workspace administrator to connect Stripe.'}
                  {admin && ready === false && (
                    <button type="button" className="link" onClick={() => setConnecting(true)}>
                      Connect Stripe
                    </button>
                  )}
                  {status === null && (
                    <button type="button" className="link" onClick={reload}>
                      Try again
                    </button>
                  )}
                </p>
              )}
              {error && <div role="alert">{error}</div>}
              <FormActions
                close={() => show(false)}
                disabled={busy || !id || !ready}
                submit="Create checkout link"
              />
            </form>
          )}
        </Modal>
      )}
      {connecting && (
        <ProviderDialog
          provider="stripe"
          demo={demo}
          me={me}
          notify={notify}
          onSaved={reload}
          onClose={() => setConnecting(false)}
        />
      )}
    </>
  )
}
