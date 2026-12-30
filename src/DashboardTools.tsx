import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Activity,
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Bell,
  Check,
  ChevronRight,
  RefreshCw,
  SlidersHorizontal,
  X,
} from 'lucide-react'
import type { Member, PageProps } from './model'
import { hostedDemo } from './AIConnections'
import { names, type Provider } from './providers'
import { api, dayKey, Modal } from './ui'
import {
  deliveryAlerts,
  has,
  layoutOptions,
  providerState,
  readLayout,
  setupAlerts,
  workspaceAlerts,
  type DeliverySummary,
  type HealthSnapshot,
  type Layout,
  type ServiceStatus,
} from './dashboard'
import './dashboard.css'

type Context = Pick<PageProps, 'go' | 'me' | 'demo' | 'data'>
type Tools = Context & { voice?: () => void }
type Close = { close: () => void }

// Keep configuration flags only. No provider test, send or model call is made.
async function readHealth(signal: AbortSignal): Promise<HealthSnapshot> {
  const get = <T,>(path: string) => api<T>(path, undefined, 'GET', signal)
  const [services, gmail, assistant, client, phone] = await Promise.all([
    get<ServiceStatus>('integrations')
      .then((status) => (status.configured ? status : undefined))
      .catch(() => undefined),
    get<{ oauth: boolean; client: boolean }>('providers/status')
      .then(({ oauth, client }) => ({ oauth, client }))
      .catch(() => undefined),
    get<{ connections: Record<string, { configured: boolean }> }>('assistant')
      .then(({ connections }) => Object.values(connections).some((item) => item.configured))
      .catch(() => undefined),
    get<NonNullable<HealthSnapshot['client']>>('assistant/client')
      .then(({ client, online }) => ({ client, online }))
      .catch(() => undefined),
    get<NonNullable<HealthSnapshot['phone']>>('voice')
      .then(({ prepared, saved }) => ({
        prepared,
        saved: saved && { provider: saved.provider, enabled: saved.enabled },
      }))
      .catch(() => undefined),
  ])
  return { services, gmail, assistant, client, phone }
}

const setup: Record<Provider, string> = {
  cloudflare: 'Verify the sending domain and sender.',
  resend: 'Verify the domain and add a sending key.',
  gmail: 'Set up an app password for SMTP.',
  google: 'Authorize the sending account with Google.',
  twilio: 'Check the SMS sender and inbound webhook.',
  textlink: 'Connect your key and sending device.',
  stripe: 'Check the Checkout webhook and its signing secret.',
  composio: 'Connect your LinkedIn publishing account.',
  zernio: 'Link the profile you want to publish to.',
  adaptlypost: 'Review publishing permissions and linked profiles.',
  robinreach: 'Use a brand key for the correct social profiles.',
  facebook: 'Connect a Page for text and photos.',
  instagram: 'Connect a professional account.',
  linkedin: 'Connect a member profile.',
  x: 'Connect your X account for text posts.',
}

function StatusRow({
  label,
  state,
  note,
  open,
}: {
  label: string
  state: string
  note: string
  open: () => void
}) {
  return (
    <button className="dash-row" onClick={open}>
      <span>
        <b>{label}</b>
        <small>{note}</small>
      </span>
      <span className="dash-state" data-state={state}>
        {state}
      </span>
      <ChevronRight size={15} />
    </button>
  )
}

function HealthRows({
  health,
  go,
  voice,
}: {
  health: HealthSnapshot
  go: PageProps['go']
  voice?: () => void
}) {
  const { services, client, assistant, phone } = health
  const state = (value?: boolean, enabled = 'Enabled', disabled = 'Off') =>
    value === undefined ? 'Unavailable' : value ? enabled : disabled
  const providers = (...keys: Provider[]) =>
    keys.map((key) => (
      <StatusRow
        key={key}
        label={names[key]}
        state={providerState(key, health)}
        note={setup[key]}
        open={() => go('Settings', key)}
      />
    ))
  return (
    <>
      <h3>AI &amp; phone</h3>
      <StatusRow
        label="AI API"
        state={state(assistant, 'Configured', 'Not set up')}
        note="Choose a model and try a question in AI chat."
        open={() => go('Settings', 'ai')}
      />
      <StatusRow
        label="CLI pairing"
        state={!client ? 'Unavailable' : !client.client ? 'Not paired' : client.online ? 'Online' : 'Offline'}
        note="Pair Claude or Codex with AI studio using your desktop agent."
        open={() => go('Settings', 'ai')}
      />
      <StatusRow
        label="Phone support"
        state={
          !phone
            ? 'Unavailable'
            : !phone.saved
              ? 'Not set up'
              : !phone.saved.enabled
                ? 'Paused'
                : !phone.prepared
                  ? 'Needs setup'
                  : 'Enabled'
        }
        note="Review the model, training and handoff number."
        open={voice ?? (() => go('Settings', 'integrations'))}
      />
      <h3>Email &amp; SMS</h3>
      <StatusRow
        label="Inbox sending"
        state={state(services?.inboxSending)}
        note="Check your outbound email settings before sending."
        open={() => go('Inbox')}
      />
      <StatusRow
        label="Incoming texts"
        state={state(services?.inboxSmsReceiving)}
        note="Review the inbound SMS configuration."
        open={() => go('Inbox')}
      />
      {providers('cloudflare', 'resend', 'google', 'gmail', 'twilio', 'textlink')}
      <h3>Payments &amp; social</h3>
      {providers('stripe')}
      <StatusRow
        label="Social publishing"
        state={state(services?.socialEnabled)}
        note="Review scheduled posts before enabling publishing on the host."
        open={() => go('Social')}
      />
      {providers('composio', 'zernio', 'adaptlypost', 'robinreach', 'facebook', 'instagram', 'linkedin', 'x')}
      <h3>Workflows</h3>
      <StatusRow
        label="Workflow delivery"
        state={state(services?.automationEnabled)}
        note="Review the delivery log before enabling sends on the host."
        open={() => go('Workflows', 'outbox')}
      />
      <StatusRow
        label="Email unsubscribe links"
        state={state(services?.unsubscribeEnabled, 'Configured', 'Not set up')}
        note="Check the public URL and unsubscribe secret on the host."
        open={() => go('Workflows')}
      />
      {(['slack', 'mattermost'] as const).map((key) => (
        <StatusRow
          key={key}
          label={key === 'slack' ? 'Slack' : 'Mattermost'}
          state={state(services?.workflowChat?.[key], 'Configured', 'Not set up')}
          note="Configure a team webhook on the host, then add a chat step."
          open={() => go('Workflows')}
        />
      ))}
    </>
  )
}

type Signals = ReturnType<typeof workspaceAlerts>
function ActivityPanel({ data, go, me, demo, voice, close, alerts }: Tools & Close & { alerts?: Signals }) {
  const admin = has(me, 'Settings')
  const sample = demo || hostedDemo
  const log = !!alerts && has(me, 'Workflows')
  const [revision, refresh] = useState(0)
  const [result, show] = useState<{ health?: HealthSnapshot; deliveries?: Signals }>()
  useEffect(() => {
    if (sample) return
    let active = true
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 10000)
    show(undefined)
    void Promise.all([
      admin ? readHealth(controller.signal) : undefined,
      log
        ? api<{ items: DeliverySummary[] }>('outbox', undefined, 'GET', controller.signal)
            .then(({ items }) => deliveryAlerts(items, Date.now()))
            .catch(() => undefined)
        : undefined,
    ]).then(([health, deliveries]) => {
      clearTimeout(timeout)
      if (active) show({ health, deliveries })
    })
    return () => {
      active = false
      clearTimeout(timeout)
      controller.abort()
    }
  }, [admin, log, me.id, sample, revision])
  const open: PageProps['go'] = (section, id) => {
    close()
    go(section, id)
  }
  const health = admin ? result?.health : undefined
  const rows = [
    ...(alerts ?? []),
    ...(log ? (result?.deliveries ?? []) : []),
    ...(health ? setupAlerts(data, health) : []),
  ]
  const incomplete = health && Object.values(health).some((value) => value === undefined)
  const loading = !sample && !result && (admin || log)
  const logError = !sample && result && log && !result.deliveries
  return createPortal(
    <Modal title={alerts ? 'Notifications' : 'Integration health'} wide={!alerts} onClose={close}>
      <div className="dashboard-tools">
        {!alerts && (
          <p>
            Configured means the required settings are present. This check makes no test calls and cannot
            verify credentials or delivery.
          </p>
        )}
        {sample && <p>Sample workspace. Live integration checks and delivery history are disabled.</p>}
        {rows.map(({ title, detail, section, id }, index) => (
          <button key={index} className="dash-row" onClick={() => open(section, id)}>
            <span>
              <b>{title}</b>
              <small>{detail}</small>
            </span>
            <ArrowUpRight size={17} />
          </button>
        ))}
        {loading && <p role="status">Checking workspace settings…</p>}
        {incomplete && <p role="alert">Some integration settings are unavailable. Try refreshing.</p>}
        {logError && <p role="alert">Unable to check the Delivery log.</p>}
        {alerts && !rows.length && !loading && !incomplete && !logError && (
          <p>Nothing needs your attention right now.</p>
        )}
        {log && !sample && result?.deliveries && (
          <small>Delivery notices cover the last seven days in your latest 75 log entries.</small>
        )}
        {!alerts && health && (
          <HealthRows
            health={health}
            go={open}
            voice={
              voice
                ? () => {
                    close()
                    voice()
                  }
                : undefined
            }
          />
        )}
        {!sample && (admin || log) && (
          <div className="modal-actions">
            <button className="btn small" onClick={() => refresh((x) => x + 1)} disabled={loading}>
              <RefreshCw size={14} /> Refresh checks
            </button>
            {log && (
              <button className="btn small" onClick={() => open('Workflows', 'outbox')}>
                Delivery log
              </button>
            )}
          </div>
        )}
      </div>
    </Modal>,
    document.body,
  )
}

export function NotificationCenter({ unread, data, me, go, demo }: Context & { unread: number }) {
  const [open, setOpen] = useState(false)
  const day = dayKey(new Date())
  const alerts = useMemo(() => workspaceAlerts(data, me, unread, day, Date.now()), [data, me, unread, day])
  return (
    <>
      <button
        className="icon-btn dashboard-bell"
        aria-label="Notifications"
        title={alerts.length ? 'Notifications · Action needed' : 'Notifications'}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <Bell />
        {alerts.length > 0 && <i aria-hidden="true" />}
      </button>
      {open && (
        <ActivityPanel
          key={me.id}
          me={me}
          go={go}
          demo={demo}
          data={data}
          alerts={alerts}
          close={() => setOpen(false)}
        />
      )}
    </>
  )
}

function Customize({
  me,
  layout,
  autoSetup,
  apply,
  close,
}: Close & { me: Member; layout: Layout; autoSetup: boolean; apply: (value: Layout) => void }) {
  const [draft, setDraft] = useState(layout)
  const options = layoutOptions(me)
  const move = (field: 'metrics' | 'panels', i: number, delta: number) => {
    const order = [...draft[field]]
    order.splice(i + delta, 0, ...order.splice(i, 1))
    setDraft({ ...draft, [field]: order })
  }
  const empty = !draft.metrics.length && !draft.panels.length
  return createPortal(
    <Modal title="Customize dashboard" onClose={close}>
      <div className="dashboard-tools">
        <p>Choose up to four totals. Your layout is saved in this browser.</p>
        <h3>Totals · {draft.metrics.length} of 4</h3>
        {[
          ...draft.metrics.map((id) => options.metrics.find(([key]) => key === id)!),
          ...options.metrics.filter(([id]) => !draft.metrics.includes(id)),
        ].map(([id, label]) => {
          const index = draft.metrics.indexOf(id)
          return (
            <div key={id} className="dash-option">
              <label>
                <input
                  type="checkbox"
                  checked={index !== -1}
                  disabled={index === -1 && draft.metrics.length >= 4}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      metrics: e.target.checked
                        ? [...draft.metrics, id]
                        : draft.metrics.filter((k) => k !== id),
                    })
                  }
                />
                {label}
              </label>
              {index !== -1 && (
                <>
                  <button
                    className="icon-btn"
                    disabled={index === 0}
                    aria-label={'Move ' + label + ' up'}
                    onClick={() => move('metrics', index, -1)}
                  >
                    <ArrowUp size={16} />
                  </button>
                  <button
                    className="icon-btn"
                    disabled={index === draft.metrics.length - 1}
                    aria-label={'Move ' + label + ' down'}
                    onClick={() => move('metrics', index, 1)}
                  >
                    <ArrowDown size={16} />
                  </button>
                </>
              )}
            </div>
          )
        })}
        {(options.panels.length > 0 || has(me, 'Settings')) && <h3>Sections</h3>}
        {[
          ...draft.panels.map((id) => options.panels.find(([key]) => key === id)!),
          ...options.panels.filter(([id]) => !draft.panels.includes(id)),
        ].map(([id, label]) => {
          const index = draft.panels.indexOf(id)
          return (
            <div className="dash-option" key={id}>
              <label>
                <input
                  type="checkbox"
                  checked={index !== -1}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      panels: e.target.checked ? [...draft.panels, id] : draft.panels.filter((k) => k !== id),
                    })
                  }
                />
                {label}
              </label>
              {index !== -1 && (
                <>
                  <button
                    className="icon-btn"
                    disabled={index === 0}
                    aria-label={'Move ' + label + ' up'}
                    onClick={() => move('panels', index, -1)}
                  >
                    <ArrowUp size={16} />
                  </button>
                  <button
                    className="icon-btn"
                    disabled={index === draft.panels.length - 1}
                    aria-label={'Move ' + label + ' down'}
                    onClick={() => move('panels', index, 1)}
                  >
                    <ArrowDown size={16} />
                  </button>
                </>
              )}
            </div>
          )
        })}
        {has(me, 'Settings') && (
          <div className="dash-option">
            <label>
              <input
                type="checkbox"
                checked={draft.checklist}
                onChange={(e) => setDraft({ ...draft, checklist: e.target.checked })}
              />
              Getting started checklist
            </label>
          </div>
        )}
        {empty && <p>Choose at least one total or section.</p>}
        <div className="modal-actions">
          <button className="btn" onClick={() => setDraft(readLayout(me, autoSetup))}>
            Restore defaults
          </button>
          <button className="btn primary" disabled={empty} onClick={() => apply(draft)}>
            Save layout
          </button>
        </div>
      </div>
    </Modal>,
    document.body,
  )
}

function readStoredDashboard(key: string) {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as unknown
  } catch {
    return null
  }
}

export function useDashboardLayout(
  me: Member | undefined,
  demo: boolean,
  empty: boolean,
  notify: (s: string) => void,
) {
  const autoSetup = !demo && !hostedDemo && empty
  const key = me ? 'execution-dashboard-v1:' + (demo ? 'demo:' : '') + me.id : undefined
  const [choices, setChoices] = useState<Record<string, unknown>>({})
  useEffect(() => {
    if (!key) return
    function sync(event: StorageEvent) {
      if (!event.key || event.key === key)
        setChoices((old) => ({ ...old, [key!]: readStoredDashboard(key!) }))
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [key])
  const layout =
    me && key
      ? readLayout(me, autoSetup, Object.hasOwn(choices, key) ? choices[key] : readStoredDashboard(key))
      : undefined
  function saveLayout(value: Layout) {
    if (!key) return
    setChoices((old) => ({ ...old, [key]: value }))
    try {
      localStorage.setItem(key, JSON.stringify(value))
    } catch {
      notify('Layout updated for this visit. Browser storage is unavailable.')
    }
  }
  return { layout, autoSetup, saveLayout }
}

export type DashboardLayout = ReturnType<typeof useDashboardLayout>

export function useDashboard(
  props: Tools &
    Pick<PageProps, 'notify' | 'contactCount'> & {
      openImport?: () => void
      dashboard?: DashboardLayout
      previewLayout?: Layout
    },
) {
  const { data, me, go, demo, notify, openImport, dashboard, previewLayout } = props
  const contacts = props.contactCount ?? data.contacts.length
  const standalone = useDashboardLayout(
    dashboard ? undefined : me,
    demo,
    !contacts || !data.pipelines.length,
    notify,
  )
  const { layout: saved, autoSetup, saveLayout } = dashboard ?? standalone
  const layout = previewLayout ? readLayout(me, autoSetup, previewLayout) : saved!
  const [panel, show] = useState<'custom' | 'health'>()
  const close = () => show(undefined)
  function apply(value: Layout) {
    saveLayout(value)
    close()
  }
  const steps = [
    { label: 'Build your pipeline', done: !!data.pipelines.length, open: () => go('Pipeline') },
    {
      label: openImport ? 'Import from CRM' : 'Add contacts',
      done: contacts > 0,
      open: openImport ?? (() => go('Contacts')),
    },
    {
      label: 'Invite a teammate',
      done: data.members.some((m) => m.id !== me.id && m.active),
      open: () => go('Team'),
    },
    { label: 'Add your first file', done: !!data.files.length, open: () => go('Files') },
  ]
  const completed = steps.filter((s) => s.done).length
  const options = layoutOptions(me)
  const customizable = options.metrics.length + options.panels.length > 0
  const controls = (
    <>
      {has(me, 'Settings') && (
        <button aria-haspopup="dialog" onClick={() => show('health')}>
          Integration health <Activity size={16} />
        </button>
      )}
      {customizable && (
        <button aria-haspopup="dialog" onClick={() => show('custom')}>
          Customize dashboard <SlidersHorizontal size={15} />
        </button>
      )}
      {customizable && panel === 'custom' && (
        <Customize
          key={JSON.stringify([me.id, me.role, me.access])}
          me={me}
          layout={layout}
          autoSetup={autoSetup}
          close={close}
          apply={apply}
        />
      )}
      {panel === 'health' && has(me, 'Settings') && <ActivityPanel {...props} close={close} />}
    </>
  )
  const checklist = layout.checklist && (
    <section className="dashboard-steps" aria-label="Getting started">
      <div>
        <h2>Getting started</h2>
        <small>
          {completed} of {steps.length} complete
        </small>
        <button
          className="icon-btn"
          title="Dismiss checklist"
          aria-label="Dismiss checklist"
          onClick={() => apply({ ...layout, checklist: false })}
        >
          <X size={17} />
        </button>
      </div>
      <div>
        {steps.map((s) => (
          <button key={s.label} onClick={s.open} data-done={s.done}>
            {s.done ? <Check size={16} aria-label="Done" /> : <ArrowUpRight size={16} />}
            {s.label}
          </button>
        ))}
      </div>
    </section>
  )
  return { layout, controls, checklist }
}
