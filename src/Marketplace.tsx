import type { FinanceControl } from './finance/useFinance'
import { useState } from 'react'
import {
  ChartColumn,
  ArrowLeft,
  ArrowUpRight,
  Blocks,
  Bot,
  Building2,
  Globe,
  Workflow,
  Plug,
  Check,
  Search,
} from 'lucide-react'
import {
  agentBrief,
  catalog,
  declarativeCatalog,
  kitAlert,
  type Listing,
  type ModuleTarget,
} from './module-catalog'
import { ModulePanel } from './modules/ModulePanel'
import type { ModuleManifest } from './modules/manifest'
import { CopyButton, Modal } from './ui'
import type { PageProps } from './model'
import { makeStages } from './CRM'
import './launch.css'

const groups = [
  'All',
  'Personal modules',
  'Reporting',
  'Industry kits',
  'Websites',
  'Automation',
  'Integrations',
]
const badges = {
  Reporting: ChartColumn,
  'Industry kits': Building2,
  Websites: Globe,
  Automation: Workflow,
  Integrations: Plug,
}
const buttons: Record<ModuleTarget, string> = {
  finance: 'Open Finance',
  reports: 'Open reporting studio',
  operations: 'Open operations center',
  support: 'Open customer support',
  site: 'Open website builder',
  migration: 'Start migration',
  landing: 'Create landing page',
  designer: 'Open visual designer',
  slack: 'Open workflows',
  social: 'Open social calendar',
  custom: 'Prepare code change',
  kit: 'Add starter kit',
}

function ModuleCard({ manifest, open }: { manifest: ModuleManifest; open: () => void }) {
  return (
    <button className="launch-card" onClick={open}>
      <span>
        <Blocks size={17} /> Personal module <ArrowUpRight size={15} />
      </span>
      <strong>{manifest.name}</strong>
      <small>{manifest.summary}</small>
    </button>
  )
}

function ModuleDetails({
  manifest,
  demo,
  back,
}: {
  manifest: ModuleManifest
  demo: boolean
  back: () => void
}) {
  return (
    <>
      <div>
        <button className="btn small" onClick={back}>
          <ArrowLeft size={15} /> All modules
        </button>
      </div>
      <ModulePanel key={manifest.id} manifest={manifest} demo={demo} />
    </>
  )
}

export function PersonalModules({ onClose, demo }: { onClose: () => void; demo: boolean }) {
  const [active, setActive] = useState<ModuleManifest>()
  return (
    <Modal title="Personal modules" wide onClose={onClose}>
      <div className="launch">
        {active ? (
          <ModuleDetails manifest={active} demo={demo} back={() => setActive(undefined)} />
        ) : (
          <div className="launch-grid">
            {declarativeCatalog.map((manifest) => (
              <ModuleCard key={manifest.id} manifest={manifest} open={() => setActive(manifest)} />
            ))}
          </div>
        )}
      </div>
    </Modal>
  )
}

export function AgentLinks({ item, brief = agentBrief(item) }: { item: Listing; brief?: string }) {
  return (
    <div className="launch-agent">
      <h4>Use Codex or Claude</h4>
      <p>
        Paste the full instructions into your agent, or give it the guide link if it can reach this CRM. The
        link contains only the general guide.
      </p>
      <div className="actions">
        <CopyButton label="Copy instructions" value={brief} />
        <CopyButton label="Copy agent link" value={location.origin + '/agent/modules/' + item.id} />
      </div>
      <details>
        <summary>Review instructions</summary>
        <pre>{brief}</pre>
      </details>
    </div>
  )
}
export default function Marketplace({
  data,
  demo,
  finance,
  save,
  onClose,
  launch,
  reportsEnabled,
  disableReports,
  operationsEnabled,
  disableOperations,
  ask,
}: PageProps & {
  onClose: () => void
  finance: FinanceControl
  reportsEnabled: boolean
  disableReports: () => void
  operationsEnabled: boolean
  disableOperations: () => void
  launch: (target: ModuleTarget) => void
  ask: (brief: string, advanced?: boolean) => void
}) {
  const [active, select] = useState<Listing>()
  const [activeModule, selectModule] = useState<ModuleManifest>()
  const [group, filter] = useState('All')
  const [search, query] = useState('')
  const [title, setTitle] = useState('')
  const [stages, setStages] = useState('')
  const [alert, setAlert] = useState(true)
  const [busy, working] = useState(false)
  const [error, fail] = useState('')
  const installed = (item: Listing) =>
    item.target === 'finance'
      ? finance.active
      : item.target === 'reports'
        ? reportsEnabled
        : item.target === 'operations'
          ? operationsEnabled
          : item.target === 'kit' && data.pipelines.some((p) => p.id === 'kit-' + item.id)
  const matches = catalog.filter(
    (m) =>
      (group === 'All' || m.category === group) &&
      (m.name + ' ' + m.summary).toLowerCase().includes(search.trim().toLowerCase()),
  )
  const personalMatches = declarativeCatalog.filter(
    (manifest) =>
      (group === 'All' || group === 'Personal modules') &&
      (manifest.name + ' ' + manifest.summary).toLowerCase().includes(search.trim().toLowerCase()),
  )
  async function changeFinance(enable: boolean) {
    if (busy) return
    working(true)
    fail('')
    try {
      await finance.update({ action: enable ? 'enable' : 'disable' })
      if (enable) launch('finance')
    } catch (e) {
      fail((e as Error).message)
    } finally {
      working(false)
    }
  }
  async function install(item: Listing) {
    if (busy || installed(item)) return
    const labels = stages
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
    if (
      !title.trim() ||
      !labels.length ||
      labels.length > 20 ||
      labels.some((l) => l.length > 100) ||
      new Set(labels.map((s) => s.toLowerCase())).size !== labels.length
    ) {
      fail('Provide a pipeline name and 1–20 unique stages, up to 100 characters each.')
      return
    }
    const id = 'kit-' + item.id
    const next = makeStages(labels, id).map((s, i) => ({ ...s, id: id + '-' + i }))
    const rule = kitAlert(item)
    if (
      data.stages.some((s) => next.some((n) => n.id === s.id)) ||
      (alert && data.rules.some((r) => r.id === rule.id))
    ) {
      fail(
        'A previous installation still has related records. Review those stages or uncheck the team alert first.',
      )
      return
    }
    working(true)
    try {
      if (
        await save(
          {
            pipelines: [...data.pipelines, { id, name: title.trim() }],
            stages: [...data.stages, ...next],
            ...(alert ? { rules: [...data.rules, rule] } : {}),
          },
          item.name + ' kit added',
        )
      )
        fail('')
    } finally {
      working(false)
    }
  }
  return (
    <Modal title="Module marketplace" wide onClose={onClose}>
      <div className="launch">
        {activeModule ? (
          <ModuleDetails manifest={activeModule} demo={demo} back={() => selectModule(undefined)} />
        ) : !active ? (
          <>
            <div className="launch-banner">
              <Blocks />
              <h3>What would you like to add?</h3>
              <p>Choose a starting point or describe a module that doesn’t exist yet.</p>
              <button className="btn primary" onClick={() => launch('custom')}>
                <Bot size={16} /> Build a custom module
              </button>
            </div>
            <label className="launch-search">
              <Search size={16} />
              <input
                type="search"
                placeholder="Search modules and starter kits"
                aria-label="Search modules"
                value={search}
                onChange={(e) => query(e.target.value)}
              />
            </label>
            <div className="launch-filters">
              {groups.map((g) => (
                <button key={g} aria-pressed={group === g} onClick={() => filter(g)}>
                  {g}
                </button>
              ))}
            </div>
            <div className="launch-grid">
              {personalMatches.map((manifest) => (
                <ModuleCard key={manifest.id} manifest={manifest} open={() => selectModule(manifest)} />
              ))}
              {matches.map((item) => {
                const Icon = badges[item.category]
                return (
                  <button
                    className="launch-card"
                    key={item.id}
                    onClick={() => {
                      select(item)
                      setTitle(item.name)
                      setStages(item.stages?.join('\n') || '')
                      setAlert(true)
                      fail('')
                    }}
                  >
                    <span>
                      <Icon size={17} /> {installed(item) ? 'Added' : item.category}
                      <ArrowUpRight size={15} />
                    </span>
                    <strong>{item.name}</strong>
                    <small>{item.summary}</small>
                  </button>
                )
              })}
            </div>
            {!matches.length && !personalMatches.length && <p>Nothing matches yet. Try a custom module.</p>}
            <small>
              Included with this installation. External services can charge separately. Community additions go
              through source review.
            </small>
          </>
        ) : (
          <>
            <div>
              <button className="btn small" onClick={() => select(undefined)}>
                <ArrowLeft size={15} /> All modules
              </button>
            </div>
            <h3>{active.name}</h3>
            <p>{active.summary}</p>
            {active.stages ? (
              installed(active) ? (
                <p role="status">
                  <Check size={15} /> Added. Edit your stages in Pipeline and review any paused alerts in
                  Workflows.
                </p>
              ) : (
                <div className="launch-agent">
                  <label>
                    Pipeline name
                    <input value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} />
                  </label>
                  <label>
                    Stages, one per line
                    <textarea rows={6} value={stages} onChange={(e) => setStages(e.target.value)} />
                  </label>
                  <label className="check">
                    <input type="checkbox" checked={alert} onChange={(e) => setAlert(e.target.checked)} /> Add
                    a paused Slack alert for new deals in the first stage
                  </label>
                  <small>
                    Creates a separate pipeline. Stages named Won and Lost close deals. No messages are sent.
                    You can edit or delete the new records in Pipeline and Workflows.
                  </small>
                  {error && <p role="alert">{error}</p>}
                  <button disabled={busy} className="btn primary" onClick={() => void install(active)}>
                    Add starter kit
                  </button>
                </div>
              )
            ) : (
              <div className="launch-options">
                {active.target === 'reports' && (
                  <p>
                    Optional for this administrator on this browser. Chart definitions and active external
                    connections stay in place when you disable the module. Export a copy to move between
                    devices.
                  </p>
                )}
                {active.target === 'operations' && (
                  <p>
                    Off by default for each administrator and browser. Works independently of Reporting
                    studio. Disabling hides this tool and keeps tasks, workflows and charts. To stop workspace
                    tracking, use Manage tracking in Operations center first. Agent access is managed
                    separately on the host.
                  </p>
                )}
                {active.target === 'finance' && (
                  <div className="stack">
                    <p>
                      Optional for this workspace. Start with empty USD books. Existing Stripe payments stay
                      separate until you match them. Admins can give teammates access from Finance.
                    </p>
                    {demo ? (
                      <p>Open a signed-in workspace or the hosted demo to enable Finance.</p>
                    ) : finance.error ? (
                      <p role="alert">
                        {finance.error}{' '}
                        <button className="btn" onClick={finance.reload}>
                          Retry
                        </button>
                      </p>
                    ) : !finance.data ? (
                      <p>Checking Finance access…</p>
                    ) : finance.active ? (
                      <>
                        <button className="btn primary" onClick={() => launch('finance')}>
                          Open Finance
                        </button>
                        <details>
                          <summary>Disable Finance</summary>
                          <p>
                            Keep all records, stop recurring drafts, clear teammate access and return to
                            Payments. Existing personal AI grants still require Finance access if you enable
                            it again.
                          </p>
                          <button className="btn" disabled={busy} onClick={() => void changeFinance(false)}>
                            Disable and keep records
                          </button>
                        </details>
                      </>
                    ) : (
                      <button
                        className="btn primary"
                        disabled={busy}
                        onClick={() => void changeFinance(true)}
                      >
                        Enable Finance
                      </button>
                    )}
                    {error && <p role="alert">{error}</p>}
                  </div>
                )}
                {active.target !== 'finance' && (
                  <button className="btn primary" onClick={() => launch(active.target)}>
                    {active.target === 'reports' && !reportsEnabled
                      ? 'Enable reporting studio'
                      : active.target === 'operations' && !operationsEnabled
                        ? 'Enable operations center'
                        : buttons[active.target]}
                  </button>
                )}
                {active.target === 'operations' && operationsEnabled && (
                  <button className="btn" onClick={disableOperations}>
                    Disable operations center
                  </button>
                )}
                {active.target === 'reports' && reportsEnabled && (
                  <button className="btn" onClick={disableReports}>
                    Disable reporting studio
                  </button>
                )}
              </div>
            )}
            <div className="actions">
              <button
                className="btn"
                onClick={() =>
                  ask(active.instruction, ['migration', 'custom', 'site'].includes(active.target))
                }
              >
                <Bot size={16} /> Customize with AI
              </button>
            </div>
            <AgentLinks item={active} />
          </>
        )}
      </div>
    </Modal>
  )
}
