import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Pause, Pencil, Play, Plus, RefreshCw, Trash2, Webhook, Workflow } from 'lucide-react'
import ContactSelect from './ContactSelect'
import { useDealPicker } from './deal-picker'
import { newId, type Contact, type PageProps } from './model'
import PlaybookBuilder from './PlaybookBuilder'
import { api, CopyButton, Field, FormActions, Modal } from './ui'
import {
  allNodes,
  membershipPlaybook,
  needsAdmin,
  newPlaybook,
  playbookProblems,
  type Destination,
  type Playbook,
  type PlaybookOverview,
  type RunStep,
  type RunSummary,
  type SavedPlaybook,
} from './workflow-playbooks'
import { workflowTriggers } from './workflow-template'
import './workflow-playbooks.css'

const path = 'workflow-playbooks'
const runLabels: Record<RunSummary['status'], string> = {
  queued: 'Scheduled',
  running: 'Running',
  waiting: 'Needs approval',
  attention: 'Needs review',
  done: 'Finished',
  cancelled: 'Cancelled',
}
const stepLabels: Record<RunStep['status'], string> = {
  done: 'Done',
  skipped: 'Skipped',
  waiting: 'Needs approval',
  approved: 'Approved',
  sending: 'Sending',
  uncertain: 'Result unknown',
  failed: 'Failed',
}
const statusLabels = { draft: 'Draft', active: 'On', paused: 'Paused' }
const dateLabel = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})
const empty: PlaybookOverview = {
  playbooks: [],
  runs: [],
  destinations: [],
  allowedHosts: [],
  ai: { refuseless: false, openrouter: false, cheaperinference: false },
  delivery: false,
  canStoreSecrets: false,
}
const text = (error: unknown) => (error instanceof Error ? error.message : 'The request failed.')

function StartRun({
  item,
  page,
  close,
  done,
}: {
  item: SavedPlaybook
  page: PageProps
  close: () => void
  done: (overview: PlaybookOverview) => void
}) {
  const deals = item.playbook.trigger !== 'contact.created'
  const picker = useDealPicker(page, deals)
  const [dealId, setDealId] = useState('')
  const [contactId, setContactId] = useState('')
  const [contact, setContact] = useState<Contact>()
  // One ID for this form, so a second click or a network retry can't start another run.
  const [requestId] = useState(newId)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  async function submit(event: FormEvent) {
    event.preventDefault()
    setPending(true)
    setError('')
    try {
      done(
        await api<PlaybookOverview>(path, {
          action: 'start',
          id: item.id,
          revision: item.revision,
          requestId,
          dealId: dealId || undefined,
          contactId: contactId || undefined,
        }),
      )
    } catch (reason) {
      setError(text(reason))
      setPending(false)
    }
  }
  return (
    <Modal title={`Run ${item.playbook.name}`} onClose={close}>
      <form onSubmit={(event) => void submit(event)}>
        <p className="muted">This run changes real records. It starts at the next scheduler check.</p>
        {deals ? (
          <>
            {picker.search}
            <Field label="Deal">
              <select required value={dealId} onChange={(event) => setDealId(event.target.value)}>
                <option value="">Choose a deal</option>
                {picker.options(dealId).map((deal) => (
                  <option key={deal.id} value={deal.id}>
                    {deal.title}
                  </option>
                ))}
              </select>
            </Field>
          </>
        ) : (
          <ContactSelect
            data={page.data}
            demo={page.demo}
            value={contactId}
            contact={contact}
            empty="Choose a contact"
            onChange={(id, row) => {
              setContactId(id)
              setContact(row)
            }}
          />
        )}
        {error && (
          <p className="wf-error" role="alert">
            {error}
          </p>
        )}
        <FormActions
          close={close}
          submit="Run playbook"
          disabled={pending || !(deals ? dealId : contactId)}
        />
      </form>
    </Modal>
  )
}

function Destinations({
  overview,
  close,
  update,
}: {
  overview: PlaybookOverview
  close: () => void
  update: (destinations: Destination[]) => void
}) {
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [secret, setSecret] = useState('')
  const [removing, setRemoving] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  async function send(body: Record<string, unknown>) {
    setPending(true)
    setError('')
    try {
      const result = await api<{ destinations: Destination[]; signingSecret?: string }>(
        'workflow-destinations',
        body,
      )
      update(result.destinations)
      setRemoving('')
      if (result.signingSecret) {
        setSecret(result.signingSecret)
        setName('')
        setUrl('')
      }
    } catch (reason) {
      setError(text(reason))
    } finally {
      setPending(false)
    }
  }
  const ready = overview.allowedHosts.length > 0 && overview.canStoreSecrets
  return (
    <Modal title="Webhook destinations" onClose={close} wide>
      <p className="muted">
        Playbooks can send only to destinations on this list. The server operator controls which hosts can be
        added.
      </p>
      {overview.destinations.map((row) => (
        <div className="pb-row" key={row.id}>
          <div>
            <strong>{row.name}</strong>
            <small>
              {row.host}
              {row.enabled && !row.ready ? ' · Host no longer allowed by the server' : ''}
            </small>
          </div>
          <span className="pb-row-actions">
            <button
              type="button"
              className="btn small"
              disabled={pending}
              onClick={() => void send({ action: row.enabled ? 'disable' : 'enable', id: row.id })}
            >
              {row.enabled ? 'Turn off' : 'Turn on'}
            </button>
            <button
              type="button"
              className="btn small"
              disabled={pending}
              onClick={() =>
                removing === row.id ? void send({ action: 'remove', id: row.id }) : setRemoving(row.id)
              }
            >
              {removing === row.id ? 'Confirm removal' : 'Remove'}
            </button>
          </span>
        </div>
      ))}
      {secret && (
        <div className="wd-banner" role="status">
          <p>Copy this signing secret to the receiving system now. It will not be shown again.</p>
          <code className="pb-secret">{secret}</code> <CopyButton value={secret} />
        </div>
      )}
      {ready ? (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            setSecret('')
            void send({ action: 'add', name, url })
          }}
        >
          <div className="form-grid">
            <Field label="Name">
              <input required maxLength={80} value={name} onChange={(event) => setName(event.target.value)} />
            </Field>
            <Field label="HTTPS webhook URL">
              <input
                required
                type="url"
                autoComplete="off"
                placeholder={`https://${overview.allowedHosts[0]}/…`}
                value={url}
                onChange={(event) => setUrl(event.target.value)}
              />
            </Field>
          </div>
          <p className="wd-note">Allowed hosts: {overview.allowedHosts.join(', ')}</p>
          <button className="btn primary" disabled={pending}>
            Approve destination
          </button>
        </form>
      ) : (
        <p className="wd-banner">
          To add a destination, set{' '}
          {!overview.allowedHosts.length && (
            <>
              <code>AUTOMATION_WEBHOOK_HOSTS</code> to a comma-separated list of hostnames
            </>
          )}
          {!overview.allowedHosts.length && !overview.canStoreSecrets && ' and '}
          {!overview.canStoreSecrets && (
            <>
              <code>CREDENTIALS_KEY</code> to a random secret of at least 32 characters
            </>
          )}{' '}
          on your server.
        </p>
      )}
      {error && (
        <p className="wf-error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  )
}

function RunDetails({
  run,
  admin,
  close,
  update,
}: {
  run: RunSummary
  admin: boolean
  close: () => void
  update: (overview: PlaybookOverview) => void
}) {
  const [steps, setSteps] = useState<RunStep[]>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    api<{ steps: RunStep[] }>(`${path}?run=${encodeURIComponent(run.id)}`).then(
      (result) => current && setSteps(result.steps),
      (reason) => current && setError(text(reason)),
    )
    return () => {
      current = false
    }
  }, [run.id])
  async function send(body: Record<string, unknown>) {
    setPending(true)
    setError('')
    try {
      update(await api<PlaybookOverview>(path, { runId: run.id, ...body }))
      close()
    } catch (reason) {
      setError(text(reason))
      setPending(false)
    }
  }
  const decide = (step: RunStep, decision: string, label?: string) =>
    void send({ action: 'decide', key: step.key, version: step.updatedAt, decision, label })
  const open = run.status !== 'done' && run.status !== 'cancelled'
  return (
    <Modal title={`${run.name}: ${run.record}`} onClose={close} wide>
      <p>
        <span className="wd-chip">{runLabels[run.status]}</span> {run.notice}
      </p>
      {!steps && !error && <p className="muted">Loading steps…</p>}
      {steps && !steps.length && <p className="muted">No steps have run yet.</p>}
      <ol className="pb-history">
        {steps?.map((step) => {
          const waiting = step.status === 'waiting'
          const stuck = step.status === 'failed' || step.status === 'uncertain'
          const allowed = step.kind !== 'webhook' || admin
          return (
            <li key={step.key}>
              <div className="pb-row">
                <div>
                  <strong>{step.title}</strong>
                  <small>{step.detail}</small>
                </div>
                <span className={`wd-chip${step.status === 'done' ? ' wd-chip-on' : ''}`}>
                  {stepLabels[step.status]}
                </span>
              </div>
              {step.payload && (
                <div className="pb-request">
                  <small>To {step.destination}</small>
                  <pre>{step.payload}</pre>
                </div>
              )}
              {(waiting || stuck) &&
                (allowed ? (
                  <div className="pb-row-actions">
                    {waiting &&
                      step.labels?.map((label) => (
                        <button
                          key={label}
                          type="button"
                          className="btn small"
                          disabled={pending}
                          onClick={() => decide(step, 'answer', label)}
                        >
                          {label}
                        </button>
                      ))}
                    {waiting && step.kind === 'webhook' && (
                      <button
                        type="button"
                        className="btn small primary"
                        disabled={pending}
                        onClick={() => decide(step, 'approve')}
                      >
                        Approve and send
                      </button>
                    )}
                    {stuck && (
                      <button
                        type="button"
                        className="btn small"
                        disabled={pending}
                        onClick={() => decide(step, 'retry')}
                      >
                        {step.status === 'uncertain' ? 'I checked, send again' : 'Try again'}
                      </button>
                    )}
                    {step.kind !== 'ai' && (
                      <button
                        type="button"
                        className="btn small"
                        disabled={pending}
                        onClick={() => decide(step, 'skip')}
                      >
                        Skip step
                      </button>
                    )}
                  </div>
                ) : (
                  <p className="wd-note">An administrator needs to review this request.</p>
                ))}
            </li>
          )
        })}
      </ol>
      {error && (
        <p className="wf-error" role="alert">
          {error}
        </p>
      )}
      {open && (
        <div className="modal-actions">
          <button
            type="button"
            className="btn"
            disabled={pending}
            onClick={() => void send({ action: 'cancel' })}
          >
            Cancel run
          </button>
        </div>
      )}
    </Modal>
  )
}

export default function WorkflowPlaybooks({ page }: { page: PageProps }) {
  const { demo, me, data, notify } = page
  const admin = me.role === 'admin'
  const [overview, setOverview] = useState<PlaybookOverview>(empty)
  const [loading, setLoading] = useState(!demo)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<{ item?: SavedPlaybook; playbook: Playbook }>()
  const [starting, setStarting] = useState<SavedPlaybook>()
  const [activating, setActivating] = useState<SavedPlaybook>()
  const [deleting, setDeleting] = useState<SavedPlaybook>()
  const [run, setRun] = useState<RunSummary>()
  const [destinations, setDestinations] = useState(false)

  const load = useCallback(async () => {
    if (demo) return
    setLoading(true)
    setError('')
    try {
      setOverview(await api<PlaybookOverview>(path))
    } catch (reason) {
      setError(text(reason))
    } finally {
      setLoading(false)
    }
  }, [demo])
  useEffect(() => void load(), [load])

  async function act(item: SavedPlaybook, action: 'activate' | 'pause' | 'delete', message: string) {
    setPending(true)
    setError('')
    try {
      if (demo) {
        setOverview((current) => ({
          ...current,
          playbooks:
            action === 'delete'
              ? current.playbooks.filter(({ id }) => id !== item.id)
              : current.playbooks.map((row) =>
                  row.id === item.id ? { ...row, status: action === 'activate' ? 'active' : 'paused' } : row,
                ),
        }))
      } else setOverview(await api<PlaybookOverview>(path, { action, id: item.id, revision: item.revision }))
      setActivating(undefined)
      setDeleting(undefined)
      notify(message)
    } catch (reason) {
      setActivating(undefined)
      setDeleting(undefined)
      setError(text(reason))
    } finally {
      setPending(false)
    }
  }

  async function save(playbook: Playbook) {
    const item = editing?.item
    if (demo) {
      const saved: SavedPlaybook = {
        id: item?.id ?? newId(),
        revision: '',
        status: item?.status ?? 'draft',
        notice: '',
        playbook,
        owner: me.name,
        open: 0,
        waiting: 0,
      }
      setOverview((current) => ({
        ...current,
        playbooks: [saved, ...current.playbooks.filter(({ id }) => id !== saved.id)],
      }))
    } else
      setOverview(
        await api<PlaybookOverview>(path, {
          action: 'save',
          id: item?.id,
          revision: item?.revision,
          playbook,
        }),
      )
    notify('Playbook saved')
    setEditing(undefined)
  }

  if (editing) {
    const { item, playbook } = editing
    return (
      <PlaybookBuilder
        initial={playbook}
        page={page}
        destinations={overview.destinations}
        ai={overview.ai}
        readOnlyReason={
          item?.status === 'active'
            ? 'Pause this playbook to edit it. You can still test it.'
            : item && !admin && needsAdmin(playbook)
              ? 'Only administrators can change playbooks with AI reviews or webhooks. You can still test it.'
              : undefined
        }
        unsaved={!item}
        save={save}
        close={() => setEditing(undefined)}
      />
    )
  }

  const example = () => {
    const starter = membershipPlaybook(data)
    // Managers can't own AI reviews, so their copy branches on a tag that a person adds.
    if (!admin)
      for (const node of allNodes(starter)) {
        if (node.kind !== 'branch') continue
        node.yes = node.yes.filter((step) => step.kind !== 'ai')
        node.conditions = node.conditions.map((row) =>
          row.field.startsWith('ai:') ? { field: 'contact.tag', op: 'has', value: 'ready to renew' } : row,
        )
      }
    setEditing({ playbook: starter })
  }

  return (
    <>
      {error && (
        <div className="card wf-load-error" role="alert">
          {error}
          <button className="btn small" onClick={() => void load()}>
            Refresh
          </button>
        </div>
      )}
      {!demo && !loading && !error && !overview.delivery && (
        <p className="wd-banner pb-gap">
          Workflow delivery is off on the server. You can build and test playbooks. Runs start when delivery
          is turned on.
        </p>
      )}
      <section className="card wf-list" aria-label="Playbooks">
        <div className="wf-list-header">
          <h2>Playbooks</h2>
          {admin && !demo && (
            <button className="btn small" onClick={() => setDestinations(true)}>
              <Webhook size={15} /> Destinations
            </button>
          )}
          <button className="btn small" onClick={example}>
            Membership example
          </button>
          <button className="btn small primary" onClick={() => setEditing({ playbook: newPlaybook() })}>
            <Plus size={15} /> New playbook
          </button>
        </div>
        {!overview.playbooks.length ? (
          <div className="empty wf-empty">
            <Workflow size={24} />
            <p>
              {loading
                ? 'Loading playbooks…'
                : 'Build a playbook to update records, branch, repeat and ask for approval.'}
            </p>
          </div>
        ) : (
          overview.playbooks.map((item) => {
            const { playbook, status } = item
            const locked = !admin && needsAdmin(playbook)
            const count = allNodes(playbook).length
            return (
              <div className="wf-flow-row" key={item.id}>
                <div className="wf-rule-name">
                  <span className="wf-channel-icon">
                    <Workflow size={17} />
                  </span>
                  <div>
                    <strong>{playbook.name}</strong>
                    <span>
                      {workflowTriggers[playbook.trigger]} · {count} {count === 1 ? 'step' : 'steps'}
                      {item.open ? ` · ${item.open} in progress` : ''}
                      {item.waiting ? ` · ${item.waiting} waiting for you` : ''}
                    </span>
                    {item.notice && <span className="wf-error">{item.notice}</span>}
                  </div>
                </div>
                <div className="wf-rule-actions">
                  <span className={`wf-state${status === 'active' ? ' wf-state-green' : ''}`}>
                    {statusLabels[status]}
                  </span>
                  {status === 'active' ? (
                    <>
                      {!demo && !locked && (
                        <button className="btn small" onClick={() => setStarting(item)}>
                          <Play size={14} /> Run
                        </button>
                      )}
                      <button
                        className="btn small"
                        disabled={pending}
                        onClick={() => void act(item, 'pause', 'Playbook paused')}
                      >
                        <Pause size={14} /> Pause
                      </button>
                    </>
                  ) : (
                    !locked && (
                      <button className="btn small" disabled={pending} onClick={() => setActivating(item)}>
                        Turn on
                      </button>
                    )
                  )}
                  <button
                    className="icon-btn"
                    aria-label={`Open ${playbook.name}`}
                    title="Open builder"
                    onClick={() => setEditing({ item, playbook })}
                  >
                    <Pencil size={16} />
                  </button>
                  {status !== 'active' && !locked && (
                    <button
                      className="icon-btn"
                      aria-label={`Delete ${playbook.name}`}
                      title="Delete playbook"
                      onClick={() => setDeleting(item)}
                    >
                      <Trash2 size={16} />
                    </button>
                  )}
                </div>
              </div>
            )
          })
        )}
      </section>
      {!demo && (
        <section className="card wf-list pb-gap" aria-label="Playbook runs">
          <div className="wf-list-header">
            <h2>Runs</h2>
            <button
              className="icon-btn"
              aria-label="Refresh runs"
              title="Refresh runs"
              disabled={loading}
              onClick={() => void load()}
            >
              <RefreshCw size={16} />
            </button>
          </div>
          {!overview.runs.length && (
            <div className="empty wf-empty">
              <p>{loading ? 'Loading runs…' : 'No runs yet.'}</p>
            </div>
          )}
          {overview.runs.map((item) => (
            <button type="button" className="pb-run" key={item.id} onClick={() => setRun(item)}>
              <span>
                <strong>{item.record}</strong>
                <small>
                  {item.name}
                  {item.notice && ' · ' + item.notice}
                </small>
              </span>
              <span className={`wf-state${item.status === 'done' ? ' wf-state-green' : ''}`}>
                {runLabels[item.status]}
              </span>
              <small>{dateLabel.format(item.status === 'queued' ? item.dueAt : item.updatedAt)}</small>
            </button>
          ))}
        </section>
      )}
      {starting && (
        <StartRun
          item={starting}
          page={page}
          close={() => setStarting(undefined)}
          done={(next) => {
            setOverview(next)
            setStarting(undefined)
            notify('Run scheduled')
          }}
        />
      )}
      {run && <RunDetails run={run} admin={admin} close={() => setRun(undefined)} update={setOverview} />}
      {destinations && (
        <Destinations
          overview={overview}
          close={() => setDestinations(false)}
          update={(rows) => setOverview((current) => ({ ...current, destinations: rows }))}
        />
      )}
      {activating && (
        <ActivateDialog
          item={activating}
          page={page}
          destinations={demo ? undefined : overview.destinations}
          pending={pending}
          close={() => setActivating(undefined)}
          confirm={() => void act(activating, 'activate', 'Playbook turned on')}
        />
      )}
      {deleting && (
        <Modal title="Delete playbook" onClose={() => setDeleting(undefined)}>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              void act(deleting, 'delete', 'Playbook deleted')
            }}
          >
            <p>
              Delete <strong>{deleting.playbook.name}</strong> and its run history? Unfinished runs stop.
              Changes that runs already made to records stay.
            </p>
            <FormActions close={() => setDeleting(undefined)} submit="Delete playbook" disabled={pending} />
          </form>
        </Modal>
      )}
    </>
  )
}

function ActivateDialog({
  item,
  page,
  destinations,
  pending,
  close,
  confirm,
}: {
  item: SavedPlaybook
  page: PageProps
  destinations?: Destination[]
  pending: boolean
  close: () => void
  confirm: () => void
}) {
  const { playbook } = item
  const problems = playbookProblems(playbook, { ...page.data, destinations })
  const nodes = allNodes(playbook)
  const automatic = nodes.filter((node) => (node.kind === 'ai' || node.kind === 'webhook') && !node.confirm)
  return (
    <Modal title={`Turn on ${playbook.name}`} onClose={close}>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          confirm()
        }}
      >
        {problems.length ? (
          <p className="wf-error">{problems[0].message} Open the builder to fix it.</p>
        ) : (
          <ul className="pb-summary">
            <li>
              Starts when: {workflowTriggers[playbook.trigger].toLowerCase()}, for up to {playbook.dailyLimit}{' '}
              new runs a day.
            </li>
            <li>Changes real records using your access. It pauses if you lose that access.</li>
            {nodes.some((node) => node.kind === 'action' && node.action === 'move_stage') && (
              <li>Moving a deal also starts any message rules you have enabled for that stage.</li>
            )}
            {nodes.some((node) => node.kind === 'ai') && (
              <li>AI reviews send the selected fields to your AI provider and use its credits.</li>
            )}
            {automatic.length > 0 && (
              <li>
                {automatic.length} {automatic.length === 1 ? 'step continues' : 'steps continue'} without
                asking a person.
              </li>
            )}
          </ul>
        )}
        <FormActions close={close} submit="Turn on" disabled={pending || problems.length > 0} />
      </form>
    </Modal>
  )
}
