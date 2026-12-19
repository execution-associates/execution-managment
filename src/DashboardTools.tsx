import { useEffect, useMemo, useState } from 'react'
import { Effect } from 'effect'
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
import { http, run } from './client'
import {
  AssistantClientStatus,
  AssistantStatus,
  IntegrationStatus,
  OutboxItems,
  StorageStatus,
  VoiceInfo,
} from './contracts'
import { dayKey, Modal } from './ui'
import {
  deliveryAlerts,
  has,
  layoutOptions,
  providerState,
  readLayout,
  setupAlerts,
  workspaceAlerts,
  type HealthSnapshot,
  type Layout,
} from './dashboard'
import './dashboard.css'

type Context = Pick<PageProps, 'go' | 'me' | 'demo' | 'data'>
type Tools = Context & { voice?: () => void }
type Close = { close: () => void }

// Keep configuration flags only. No provider test, send or model call is made.
async function readHealth(signal: AbortSignal): Promise<HealthSnapshot> {
  return run(
    Effect.gen(function* () {
      const { services, gmail, assistant, client, phone } = yield* Effect.all({
        services: http
          .get(IntegrationStatus, 'integrations', signal)
          .pipe(
            Effect.map((status) => (status.configured ? status : undefined)),
            Effect.orElseSucceed(() => undefined),
          ),
        gmail: http
          .get(StorageStatus, 'providers/status', signal)
          .pipe(
            Effect.map(({ oauth, client }) => ({ oauth, client })),
            Effect.orElseSucceed(() => undefined),
          ),
        assistant: http
          .get(AssistantStatus, 'assistant', signal)
          .pipe(
            Effect.map(({ connections }) =>
              Object.values(connections).some((item) => item.configured),
            ),
            Effect.orElseSucceed(() => undefined),
          ),
        client: http
          .get(AssistantClientStatus, 'assistant/client', signal)
          .pipe(
            Effect.map(({ client, online }) => ({ client, online })),
            Effect.orElseSucceed(() => undefined),
          ),
        phone: http
          .get(VoiceInfo, 'voice', signal)
          .pipe(
            Effect.map(({ prepared, saved }) => ({
              prepared,
              saved: saved && { provider: saved.provider, enabled: saved.enabled },
            })),
            Effect.orElseSucceed(() => undefined),
          ),
      })
      return { services, gmail, assistant, client, phone }
    }),
  )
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
        note="Pair Claude or Codex and keep the terminal running."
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
      {providers(
        'composio',
        'zernio',
        'adaptlypost',
        'robinreach',
        'facebook',
        'instagram',
        'linkedin',
        'x',
      )}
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
        ? run(http.get(OutboxItems, 'outbox', controller.signal))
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
  const move = (i: number, delta: number) => {
    const metrics = draft.metrics.slice()
    metrics.splice(i + delta, 0, ...metrics.splice(i, 1))
    setDraft({ ...draft, metrics })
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
                    onClick={() => move(index, -1)}
                  >
                    <ArrowUp size={16} />
                  </button>
                  <button
                    className="icon-btn"
                    disabled={index === draft.metrics.length - 1}
                    aria-label={'Move ' + label + ' down'}
                    onClick={() => move(index, 1)}
                  >
                    <ArrowDown size={16} />
                  </button>
                </>
              )}
            </div>
          )
        })}
        {(options.panels.length > 0 || has(me, 'Settings')) && <h3>Sections</h3>}
        {options.panels.map(([id, label]) => (
          <div className="dash-option" key={id}>
            <label>
              <input
                type="checkbox"
                checked={draft.panels.includes(id)}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    panels: e.target.checked ? [...draft.panels, id] : draft.panels.filter((k) => k !== id),
                  })
                }
              />
              {label}
            </label>
          </div>
        ))}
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

export function useDashboard(
  props: Tools & Pick<PageProps, 'notify' | 'contactCount'> & { openImport?: () => void },
) {
  const { data, me, go, demo, notify, openImport } = props
  const contacts = props.contactCount ?? data.contacts.length
  const autoSetup = !demo && !hostedDemo && (!contacts || !data.pipelines.length)
  const key = 'execution-dashboard-v1:' + (demo ? 'demo:' : '') + me.id
  const [raw, setRaw] = useState<unknown>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? 'null')
    } catch {
      return null
    }
  })
  const [panel, show] = useState<'custom' | 'health'>()
  const layout = readLayout(me, autoSetup, raw)
  const close = () => show(undefined)
  function apply(value: Layout) {
    setRaw(value)
    try {
      localStorage.setItem(key, JSON.stringify(value))
    } catch {
      notify('Layout updated for this visit. Browser storage is unavailable.')
    }
    close()
  }
  const steps = [
    { label: 'Build your pipeline', done: !!data.pipelines.length, open: () => go('Pipeline') },
    {
      label: openImport ? 'Import contacts' : 'Add contacts',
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
