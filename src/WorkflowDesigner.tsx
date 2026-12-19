import { useDealPicker } from './deal-picker'
import { useMemo, useState, type DragEvent } from 'react'
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  CircleCheck,
  CircleSlash,
  Clock3,
  Copy,
  FlaskConical,
  GitBranch,
  GripVertical,
  Hash,
  Mail,
  Plus,
  Smartphone,
  Trash2,
  Zap,
} from 'lucide-react'
import type { Contact, Deal, PageProps, Rule } from './model'
import ContactSelect from './ContactSelect'
import WorkflowReplies, { replyLabel } from './WorkflowReplies'
import { http, run } from './client'
import { AutomationPreview } from './contracts'
import {
  channelLabels,
  chatStarterMessages,
  coincidingBranches,
  compileFlow,
  evaluateBranches,
  exampleContact,
  flowHasFilters,
  flowLimits,
  flowProblems,
  formatDuration,
  insertStep,
  moveStep,
  newBranch,
  newStep,
  providerLabels,
  removeStep,
  starterMessages,
  updateStep,
  applyFlow,
  type Flow,
  type FlowBranch,
  type FlowStep,
} from './workflow-designer'
import {
  channelProviders,
  previewAutomation,
  workflowBodyLimits,
  workflowTemplateFields,
  workflowTriggers,
} from './workflow-template'
import './workflow-designer.css'

type Preview = ReturnType<typeof previewAutomation>
type Unit = 1 | 60 | 1440
type Dragging = { stepId: string } | { channel: Rule['channel'] }

const channelIcons = { email: Mail, sms: Smartphone, chat: Hash }
const unitLabels: [Unit, string][] = [
  [1, 'minutes'],
  [60, 'hours'],
  [1440, 'days'],
]
const usd = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 2 })

function naturalUnit(minutes: number): Unit {
  if (minutes && minutes % 1440 === 0) return 1440
  if (minutes && minutes % 60 === 0) return 60
  return 1
}

function stepTitle(step: FlowStep) {
  const text = (step.channel === 'email' ? step.subject : step.body).trim()
  return text || (step.channel === 'email' ? 'Email without a subject' : 'Empty message')
}

export default function WorkflowDesigner({
  initial,
  loadedIds,
  page,
  readOnly,
  readOnlyReason,
  providerReady,
  optedOut,
  close,
}: {
  initial: Flow
  /** The rules this flow was loaded from. They are replaced when the flow is saved. */
  loadedIds: string[]
  page: PageProps
  readOnly: boolean
  readOnlyReason?: string
  /** False when the provider still needs server setup, undefined when unknown. */
  providerReady: (provider: Rule['provider']) => boolean | undefined
  /** Demo-mode opt-out lookup, keyed as `channel:recipient`. */
  optedOut: (key: string) => boolean
  close: () => void
}) {
  const { data, save, demo, me } = page
  const [flow, setFlow] = useState(initial)
  const [dirty, setDirty] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [selected, setSelected] = useState<string>()
  const [dragging, setDragging] = useState<Dragging>()
  const [over, setOver] = useState('')
  const [units, setUnits] = useState<Record<string, Unit>>({})
  const [field, setField] = useState<'subject' | 'body'>('body')
  const [testing, setTesting] = useState(false)
  const [contactId, setContactId] = useState(data.contacts[0]?.id ?? '')
  const [selectedContact, setSelectedContact] = useState<Contact>()
  const [simulateReply, setSimulateReply] = useState(false)
  const [dealId, setDealId] = useState('')
  const [stageId, setStageId] = useState(data.stages[0]?.id ?? '')
  const [value, setValue] = useState('')
  const [amount, setAmount] = useState('')
  const [project, setProject] = useState('')
  const [previews, setPreviews] = useState<Record<string, Preview>>({})
  const [pending, setPending] = useState<'preview' | 'save'>()
  const [error, setError] = useState('')

  const filters = flowHasFilters(flow.trigger)
  const payment = flow.trigger === 'payment.received'
  const admin = me.role === 'admin'
  const problems = useMemo(() => flowProblems(flow), [flow])
  const rules = useMemo(() => compileFlow(flow, data.rules), [flow, data.rules])
  const ruleById = new Map(rules.map((rule) => [rule.id, rule]))
  const saved = new Set(data.rules.map(({ id }) => id))
  const newSteps = rules.filter(({ id }) => !saved.has(id)).length
  const liveSteps = rules.filter(({ enabled }) => enabled).length

  const contact = data.contacts.find(({ id }) => id === contactId) ?? selectedContact
  const picker = useDealPicker(page, testing, contactId || undefined)
  const deals = picker.deals
  const deal = filters ? deals.find(({ id }) => id === dealId) : undefined
  const dealValue = deal ? deal.value : Number(value) || 0
  const paymentAmount = amount === '' || !Number.isFinite(Number(amount)) ? undefined : Number(amount)
  const outcomes = evaluateBranches(flow, { stageId, dealValue, amount: paymentAmount })
  const outcomeOf = (branchId: string) => outcomes.find((item) => item.branchId === branchId)
  const running = outcomes.filter(({ runs }) => runs).length
  const wouldSend = (step: FlowStep) => !step.replyMode || (step.replyMode === 'on-reply') === simulateReply
  const timeline = flow.branches
    .flatMap((branch) =>
      outcomeOf(branch.id)?.runs
        ? branch.steps.map((step) => ({ branch, step, rule: ruleById.get(step.id) }))
        : [],
    )
    .sort((a, b) => (a.rule?.delayMinutes ?? 0) - (b.rule?.delayMinutes ?? 0))

  function edit(next: Flow | ((previous: Flow) => Flow)) {
    if (readOnly) return
    setFlow(next)
    setDirty(true)
    setLeaving(false)
    setPreviews({})
    setError('')
  }

  function scenario(change: () => void) {
    change()
    setPreviews({})
  }

  function editBranch(branchId: string, patch: Partial<FlowBranch>) {
    edit((previous) => ({
      ...previous,
      branches: previous.branches.map((branch) =>
        branch.id === branchId ? { ...branch, ...patch } : branch,
      ),
    }))
  }

  function addStep(branchId: string, index: number, channel: Rule['channel']) {
    const step = newStep(flow, channel)
    edit((previous) => insertStep(previous, branchId, index, step))
    setSelected(step.id)
  }

  function drop(event: DragEvent, branchId: string, index: number) {
    event.preventDefault()
    if (dragging && 'stepId' in dragging)
      edit((previous) => moveStep(previous, dragging.stepId, branchId, index))
    else if (dragging) addStep(branchId, index, dragging.channel)
    setDragging(undefined)
    setOver('')
  }

  function dropZone(branch: FlowBranch, index: number, empty = false) {
    const key = `${branch.id}:${index}`
    return (
      <div
        key={`drop-${key}`}
        className={`wd-drop${dragging ? ' wd-drop-ready' : ''}${over === key ? ' wd-drop-over' : ''}${empty ? ' wd-drop-empty' : ''}`}
        onDragOver={(event) => {
          if (!dragging) return
          event.preventDefault()
          event.dataTransfer.dropEffect = 'stepId' in dragging ? 'move' : 'copy'
          if (over !== key) setOver(key)
        }}
        onDragLeave={() => setOver((current) => (current === key ? '' : current))}
        onDrop={(event) => drop(event, branch.id, index)}
      >
        {empty && <span>Drag a step here, or add one below.</span>}
      </div>
    )
  }

  async function runPreview() {
    setError('')
    setPending('preview')
    try {
      const results: Record<string, Preview> = {}
      for (const { step, rule } of timeline) {
        if (!rule || !wouldSend(step)) continue
        const chat = rule.channel === 'chat'
        const values = {
          stageName: data.stages.find(({ id }) => id === stageId)?.name,
          projectId: chat ? project || 'project-example' : undefined,
          projectName: chat ? undefined : project || undefined,
          amount: paymentAmount,
        }
        // The server check adds stored opt-outs. It reads the deal from the
        // workspace, so an example deal with a minimum is rendered locally.
        const serverCanJudge = !filters || Boolean(deal) || payment || rule.minimumAmount === undefined
        if (!demo && (chat || contactId) && serverCanJudge) {
          results[step.id] = await run(
            http.post(AutomationPreview, 'automation/preview', {
              rule: { ...rule, stageId },
              contactId: chat ? undefined : contactId,
              dealId: deal?.id,
              projectId: values.projectId,
              projectName: values.projectName,
              amount: values.amount,
            }),
          )
          continue
        }
        const person = contact ?? exampleContact
        const example: Deal | undefined = filters
          ? (deal ?? {
              id: 'deal-example',
              title: 'Example deal',
              contactId: person.id,
              stageId,
              value: dealValue,
              ownerId: '',
              updatedAt: '',
              notes: '',
            })
          : undefined
        const result = previewAutomation(rule, person, example, values)
        results[step.id] =
          !chat && demo && result.recipient && optedOut(`${rule.channel}:${result.recipient}`)
            ? { ...result, eligible: false, reason: 'This recipient has opted out of this channel.' }
            : result
      }
      setPreviews(results)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Preview could not be rendered.')
    } finally {
      setPending(undefined)
    }
  }

  async function submit() {
    if (readOnly || problems.length) return
    setPending('save')
    setError('')
    try {
      const message = newSteps
        ? `Flow saved. ${newSteps} new ${newSteps === 1 ? 'step is' : 'steps are'} paused`
        : 'Flow saved'
      if (await save({ rules: applyFlow(data.rules, flow, loadedIds) }, message)) close()
    } finally {
      setPending(undefined)
    }
  }

  function stepEditor(step: FlowStep, branch: FlowBranch) {
    const fields = workflowTemplateFields(step.channel, flow.trigger)
    const target = step.channel === 'email' ? field : 'body'
    const ready = providerReady(step.provider)
    return (
      <div className="wd-step-editor">
        <div className="wd-pair">
          <label className="field">
            <span>Channel</span>
            <select
              value={step.channel}
              onChange={(event) => {
                const channel = event.target.value as Rule['channel']
                setField('body')
                edit((previous) =>
                  updateStep(previous, step.id, {
                    channel,
                    provider: channelProviders[channel][0],
                    ...(channel === 'chat' && { replyMode: undefined, replyMemberId: undefined }),
                  }),
                )
              }}
            >
              <option value="email">Email</option>
              <option value="sms">SMS</option>
              {(admin || step.channel === 'chat') && <option value="chat">Team chat</option>}
            </select>
          </label>
          <label className="field">
            <span>Provider</span>
            <select
              value={step.provider}
              onChange={(event) =>
                edit((previous) =>
                  updateStep(previous, step.id, { provider: event.target.value as Rule['provider'] }),
                )
              }
            >
              {channelProviders[step.channel].map((provider) => (
                <option key={provider} value={provider}>
                  {providerLabels[provider]}
                </option>
              ))}
            </select>
          </label>
        </div>
        {admin && step.channel !== 'chat' && (
          <WorkflowReplies
            selection={step}
            members={data.members}
            onChange={(patch) => edit((previous) => updateStep(previous, step.id, patch))}
          />
        )}
        {!demo && ready === false && (
          <p className="label-hint">
            {providerLabels[step.provider]} still needs setup on the server before this step can deliver.
          </p>
        )}
        <div className="wd-step-tools">
          <button
            type="button"
            className="btn small"
            onClick={() =>
              edit((previous) =>
                updateStep(
                  previous,
                  step.id,
                  step.channel === 'chat'
                    ? { body: chatStarterMessages[flow.trigger] }
                    : step.channel === 'email'
                      ? starterMessages[flow.trigger]
                      : { body: starterMessages[flow.trigger].body },
                ),
              )
            }
          >
            Use starter message
          </button>
          {fields.length > 0 && (
            <select
              aria-label={`Insert field in ${target}`}
              value=""
              onChange={(event) => {
                const key = event.target.value
                if (key)
                  edit((previous) => updateStep(previous, step.id, { [target]: step[target] + `{{${key}}}` }))
              }}
            >
              <option value="">Insert field in {target}</option>
              {fields.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          )}
        </div>
        {step.channel === 'email' && (
          <label className="field">
            <span>Subject</span>
            <input
              value={step.subject}
              maxLength={250}
              onFocus={() => setField('subject')}
              onChange={(event) =>
                edit((previous) => updateStep(previous, step.id, { subject: event.target.value }))
              }
            />
          </label>
        )}
        <label className="field">
          <span>Message</span>
          <textarea
            rows={4}
            maxLength={workflowBodyLimits[step.channel]}
            value={step.body}
            onFocus={() => setField('body')}
            onChange={(event) =>
              edit((previous) => updateStep(previous, step.id, { body: event.target.value }))
            }
          />
        </label>
        {flow.branches.length > 1 && (
          <label className="field">
            <span>Branch</span>
            <select
              value={branch.id}
              onChange={(event) => {
                const to = flow.branches.find(({ id }) => id === event.target.value)
                if (to) edit((previous) => moveStep(previous, step.id, to.id, to.steps.length))
              }}
            >
              {flow.branches.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label || 'Unlabeled branch'}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
    )
  }

  function stepCard(branch: FlowBranch, step: FlowStep, index: number) {
    const Icon = channelIcons[step.channel]
    const rule = ruleById.get(step.id)
    const open = selected === step.id
    const problem = problems.find(({ stepId }) => stepId === step.id)
    const unit = units[step.id] ?? naturalUnit(step.waitMinutes)
    const preview = previews[step.id]
    const isNew = !saved.has(step.id)
    return (
      <div className="wd-step-slot" key={step.id}>
        <div className="wd-wait">
          <Clock3 size={14} aria-hidden="true" />
          <span>{index ? 'Then wait' : 'Wait'}</span>
          <input
            type="number"
            min={0}
            step={1}
            disabled={readOnly}
            aria-label={`Wait before step ${index + 1} of ${branch.label}`}
            value={Number.isFinite(step.waitMinutes) ? step.waitMinutes / unit : ''}
            onChange={(event) =>
              edit((previous) =>
                updateStep(previous, step.id, {
                  waitMinutes: event.target.value === '' ? 0 : event.target.valueAsNumber * unit,
                }),
              )
            }
          />
          <select
            disabled={readOnly}
            aria-label="Wait unit"
            value={unit}
            onChange={(event) => {
              const next = Number(event.target.value) as Unit
              setUnits((previous) => ({ ...previous, [step.id]: next }))
              edit((previous) =>
                updateStep(previous, step.id, { waitMinutes: (step.waitMinutes / unit) * next }),
              )
            }}
          >
            {unitLabels.map(([size, label]) => (
              <option key={size} value={size}>
                {label}
              </option>
            ))}
          </select>
          {!index && <span>after the trigger</span>}
        </div>
        <article
          className={`wd-step${open ? ' wd-step-open' : ''}${problem ? ' wd-step-problem' : ''}${
            dragging && 'stepId' in dragging && dragging.stepId === step.id ? ' wd-step-dragging' : ''
          }`}
        >
          <header>
            {!readOnly && (
              <span
                className="wd-grip"
                draggable
                title="Drag to reorder or move to another branch"
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = 'move'
                  event.dataTransfer.setData('text/plain', step.id)
                  const card = event.currentTarget.closest('article')
                  if (card) event.dataTransfer.setDragImage(card, 16, 16)
                  setDragging({ stepId: step.id })
                }}
                onDragEnd={() => {
                  setDragging(undefined)
                  setOver('')
                }}
              >
                <GripVertical size={16} aria-hidden="true" />
              </span>
            )}
            <button
              type="button"
              className="wd-step-summary"
              aria-expanded={open}
              onClick={() => {
                setField('body')
                setSelected(open ? undefined : step.id)
              }}
            >
              <span className={`wd-channel wd-channel-${step.channel}`}>
                <Icon size={15} aria-hidden="true" />
              </span>
              <span className="wd-step-text">
                <strong>{stepTitle(step)}</strong>
                <small>
                  {channelLabels[step.channel]} · {providerLabels[step.provider]} ·{' '}
                  {step.replyMode && replyLabel(step.replyMode) + ' · '}
                  {step.replyMode === 'on-reply' && 'by '}
                  {rule?.delayMinutes ? `${formatDuration(rule.delayMinutes)} after trigger` : 'Immediately'}
                </small>
              </span>
            </button>
            <span className={`wd-chip${rule?.enabled ? ' wd-chip-on' : ''}`}>
              {rule?.enabled ? 'Enabled' : isNew ? 'New · paused' : 'Paused'}
            </span>
            {!readOnly && (
              <span className="wd-step-actions">
                <button
                  type="button"
                  className="icon-btn"
                  title="Move up"
                  aria-label={`Move step ${index + 1} up`}
                  disabled={!index}
                  onClick={() => edit((previous) => moveStep(previous, step.id, branch.id, index - 1))}
                >
                  <ChevronUp size={15} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  title="Move down"
                  aria-label={`Move step ${index + 1} down`}
                  disabled={index === branch.steps.length - 1}
                  onClick={() => edit((previous) => moveStep(previous, step.id, branch.id, index + 2))}
                >
                  <ChevronDown size={15} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  title="Duplicate step"
                  aria-label={`Duplicate step ${index + 1}`}
                  disabled={branch.steps.length >= flowLimits.steps}
                  onClick={() => {
                    const copy = { ...step, id: newStep(flow, step.channel).id, enabled: false }
                    edit((previous) => insertStep(previous, branch.id, index + 1, copy))
                  }}
                >
                  <Copy size={15} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  title="Remove step"
                  aria-label={`Remove step ${index + 1}`}
                  onClick={() => edit((previous) => removeStep(previous, step.id))}
                >
                  <Trash2 size={15} />
                </button>
              </span>
            )}
          </header>
          {problem && <p className="wd-problem">{problem.message}</p>}
          {open && (
            <fieldset disabled={readOnly} className="wd-fieldset">
              {stepEditor(step, branch)}
            </fieldset>
          )}
          {testing && preview && (
            <div className="wd-step-preview" aria-live="polite">
              {preview.recipient && (
                <p>
                  <strong>To</strong> {preview.recipient}
                </p>
              )}
              {preview.subject && (
                <p>
                  <strong>Subject</strong> {preview.subject}
                </p>
              )}
              <div className="wd-preview-body">{preview.body || 'Message content will appear here.'}</div>
              <small className={preview.eligible ? 'muted' : 'wd-problem'}>
                {preview.eligible ? 'Passes the preview checks.' : preview.reason}
              </small>
            </div>
          )}
        </article>
      </div>
    )
  }

  function branchColumn(branch: FlowBranch, index: number) {
    const outcome = outcomeOf(branch.id)
    const together = coincidingBranches(flow, branch.id)
    const branchProblems = problems.filter(({ branchId, stepId }) => branchId === branch.id && !stepId)
    const full = branch.steps.length >= flowLimits.steps
    return (
      <section
        className={`wd-branch${testing ? (outcome?.runs ? ' wd-branch-runs' : ' wd-branch-skipped') : ''}`}
        key={branch.id}
        aria-label={`Branch ${index + 1}: ${branch.label}`}
      >
        <div className="wd-condition">
          <div className="wd-condition-head">
            <GitBranch size={15} aria-hidden="true" />
            <input
              className="wd-branch-label"
              aria-label={`Branch ${index + 1} label`}
              value={branch.label}
              maxLength={flowLimits.label}
              disabled={readOnly}
              placeholder="Branch label"
              onChange={(event) => editBranch(branch.id, { label: event.target.value })}
            />
            {!readOnly && flow.branches.length > 1 && (
              <button
                type="button"
                className="icon-btn"
                title="Remove branch"
                aria-label={`Remove branch ${branch.label}`}
                onClick={() =>
                  edit((previous) => ({
                    ...previous,
                    branches: previous.branches.filter(({ id }) => id !== branch.id),
                  }))
                }
              >
                <Trash2 size={15} />
              </button>
            )}
          </div>
          {filters ? (
            <>
              <label className="field">
                <span>Branch condition</span>
                <select
                  disabled={readOnly}
                  value={branch.otherwise ? 'otherwise' : branch.excludeStage ? 'exclude' : 'include'}
                  onChange={(event) => {
                    const value = event.target.value
                    editBranch(
                      branch.id,
                      value === 'otherwise'
                        ? { otherwise: true, excludeStage: undefined, stageId: '', minimumAmount: undefined }
                        : { otherwise: undefined, excludeStage: value === 'exclude' || undefined },
                    )
                  }}
                >
                  <option value="include">Stage is</option>
                  <option value="exclude">Stage is not</option>
                  <option value="otherwise">Otherwise</option>
                </select>
              </label>
              {branch.otherwise ? (
                <p className="wd-note">Runs only if no other branch matches. Paused branches still count.</p>
              ) : (
                <div className="wd-pair">
                  <label className="field">
                    <span>{branch.excludeStage ? 'If stage is not' : 'If stage is'}</span>
                    <select
                      value={branch.stageId}
                      disabled={readOnly || !data.stages.length}
                      onChange={(event) => editBranch(branch.id, { stageId: event.target.value })}
                    >
                      <option value="">{branch.excludeStage ? 'Choose a stage' : 'Any stage'}</option>
                      {data.stages.map((stage) => (
                        <option value={stage.id} key={stage.id}>
                          {[data.pipelines.find(({ id }) => id === stage.pipelineId)?.name, stage.name]
                            .filter(Boolean)
                            .join(' / ')}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span>{payment ? 'and payment is at least' : 'and deal value is at least'}</span>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      placeholder="Any amount"
                      disabled={readOnly}
                      value={branch.minimumAmount ?? ''}
                      onChange={(event) =>
                        editBranch(branch.id, {
                          minimumAmount: event.target.value === '' ? undefined : event.target.valueAsNumber,
                        })
                      }
                    />
                  </label>
                </div>
              )}
            </>
          ) : (
            <p className="wd-note">This trigger has no stage or amount filters. Every branch runs.</p>
          )}
          {testing && outcome ? (
            <p className={`wd-outcome${outcome.runs ? ' wd-outcome-runs' : ''}`}>
              {outcome.runs ? <CircleCheck size={15} /> : <CircleSlash size={15} />}
              <span>
                <strong>{outcome.runs ? 'Runs' : 'Skipped'}</strong> {outcome.reason}
              </span>
            </p>
          ) : (
            together.length > 0 && (
              <p className="wd-note">
                Can run together with {together.map(({ label }) => label || 'Unlabeled branch').join(', ')}.
              </p>
            )
          )}
          {branchProblems.map(({ message }) => (
            <p className="wd-problem" key={message}>
              {message}
            </p>
          ))}
        </div>
        <div className="wd-steps">
          {!branch.steps.length && dropZone(branch, 0, true)}
          {branch.steps.flatMap((step, position) => [
            dropZone(branch, position),
            stepCard(branch, step, position),
          ])}
          {branch.steps.length > 0 && dropZone(branch, branch.steps.length)}
        </div>
        {!readOnly && (
          <div className="wd-add" role="group" aria-label={`Add a step to ${branch.label}`}>
            <span>Add</span>
            {(['email', 'sms', 'chat'] as const)
              .filter((channel) => channel !== 'chat' || admin)
              .map((channel) => {
                const Icon = channelIcons[channel]
                return (
                  <button
                    type="button"
                    className="btn small"
                    key={channel}
                    disabled={full}
                    onClick={() => addStep(branch.id, branch.steps.length, channel)}
                  >
                    <Icon size={14} /> {channelLabels[channel]}
                  </button>
                )
              })}
          </div>
        )}
      </section>
    )
  }

  return (
    <div className="wd">
      <header className="wd-bar">
        <button
          type="button"
          className="btn"
          onClick={() => (dirty && !leaving ? setLeaving(true) : close())}
        >
          <ArrowLeft size={16} /> {dirty && leaving ? 'Discard changes?' : 'Workflows'}
        </button>
        <input
          className="wd-name"
          aria-label="Flow name"
          placeholder="Name this flow"
          autoFocus={!initial.name}
          maxLength={flowLimits.name}
          disabled={readOnly}
          value={flow.name}
          onChange={(event) => edit((previous) => ({ ...previous, name: event.target.value }))}
        />
        <button
          type="button"
          className={`btn${testing ? ' wd-testing' : ''}`}
          aria-pressed={testing}
          onClick={() => setTesting(!testing)}
        >
          <FlaskConical size={16} /> Test run
        </button>
        {!readOnly && (
          <button
            type="button"
            className="btn primary"
            disabled={Boolean(pending) || problems.length > 0 || !dirty}
            onClick={() => void submit()}
          >
            {pending === 'save' ? 'Saving…' : 'Save flow'}
          </button>
        )}
      </header>
      {readOnly && readOnlyReason && <p className="wd-banner">{readOnlyReason}</p>}
      <p className="wd-status" aria-live="polite">
        {problems.length
          ? (problems.find(({ branchId }) => !branchId)?.message ??
            `Fix ${problems.length} ${problems.length === 1 ? 'issue' : 'issues'} on the canvas to save.`)
          : `${rules.length} ${rules.length === 1 ? 'step' : 'steps'} in ${flow.branches.length} ${
              flow.branches.length === 1 ? 'branch' : 'branches'
            }. ${newSteps ? `${newSteps} new, saved paused. ` : ''}${
              liveSteps
                ? `${liveSteps} already enabled and stay live when saved.`
                : 'Nothing sends until you enable the steps.'
            }`}
      </p>
      {error && (
        <p className="wd-problem" role="alert">
          {error}
        </p>
      )}
      <div className={`wd-layout${testing ? ' wd-layout-testing' : ''}`}>
        <div className="wd-canvas">
          <div className="wd-trigger">
            <span className="wd-trigger-icon">
              <Zap size={17} aria-hidden="true" />
            </span>
            <label>
              <span>When</span>
              <select
                value={flow.trigger}
                disabled={readOnly}
                onChange={(event) => {
                  const trigger = event.target.value as Rule['trigger']
                  edit((previous) => ({
                    ...previous,
                    trigger,
                    branches: flowHasFilters(trigger)
                      ? previous.branches
                      : previous.branches.map((branch) => ({
                          ...branch,
                          stageId: '',
                          otherwise: undefined,
                          excludeStage: undefined,
                          minimumAmount: undefined,
                        })),
                  }))
                }}
              >
                {Object.entries(workflowTriggers).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {!readOnly && (
              <div className="wd-palette" aria-label="Step palette">
                <span>Drag onto a branch</span>
                {(['email', 'sms', 'chat'] as const)
                  .filter((channel) => channel !== 'chat' || admin)
                  .map((channel) => {
                    const Icon = channelIcons[channel]
                    return (
                      <span
                        key={channel}
                        className="wd-palette-item"
                        draggable
                        onDragStart={(event) => {
                          event.dataTransfer.effectAllowed = 'copy'
                          event.dataTransfer.setData('text/plain', channel)
                          setDragging({ channel })
                        }}
                        onDragEnd={() => {
                          setDragging(undefined)
                          setOver('')
                        }}
                      >
                        <Icon size={14} aria-hidden="true" /> {channelLabels[channel]}
                      </span>
                    )
                  })}
              </div>
            )}
          </div>
          <div className="wd-rail" aria-hidden="true" />
          <div className="wd-branches">
            {flow.branches.map(branchColumn)}
            {!readOnly && flow.branches.length < flowLimits.branches && (
              <button
                type="button"
                className="wd-add-branch"
                onClick={() =>
                  edit((previous) => ({
                    ...previous,
                    branches: [...previous.branches, newBranch(`Branch ${previous.branches.length + 1}`)],
                  }))
                }
              >
                <Plus size={17} /> Add branch
              </button>
            )}
          </div>
        </div>
        {testing && (
          <aside className="wd-test" aria-label="Test run">
            <h2>Test run</h2>
            <p className="muted">Pick an example event to see which branches start. Nothing is sent.</p>
            <ContactSelect
              data={data}
              demo={demo}
              value={contactId}
              contact={selectedContact}
              label="Contact"
              empty="Example contact"
              onChange={(id, contact) =>
                scenario(() => {
                  setContactId(id)
                  setSelectedContact(contact)
                  setDealId('')
                })
              }
            />
            {rules.some((rule) => rule.replyMode) && (
              <label className="field">
                <span>Simulate replies</span>
                <select
                  value={simulateReply ? 'yes' : 'no'}
                  onChange={(event) => scenario(() => setSimulateReply(event.target.value === 'yes'))}
                >
                  <option value="no">No replies</option>
                  <option value="yes">Replies before all deadlines</option>
                </select>
              </label>
            )}
            {filters && (
              <>
                {picker.search}
                <label className="field">
                  <span>Deal</span>
                  <select
                    value={deal?.id ?? ''}
                    onChange={(event) =>
                      scenario(() => {
                        setDealId(event.target.value)
                        const picked = deals.find(({ id }) => id === event.target.value)
                        if (picked) setStageId(picked.stageId)
                      })
                    }
                  >
                    <option value="">Example deal</option>
                    {picker.options(dealId).map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.title}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>Stage at the event</span>
                  <select
                    value={stageId}
                    onChange={(event) => scenario(() => setStageId(event.target.value))}
                  >
                    {!data.stages.length && <option value="">No stages</option>}
                    {data.stages.map((stage) => (
                      <option key={stage.id} value={stage.id}>
                        {stage.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>Deal value (USD)</span>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    disabled={Boolean(deal)}
                    value={deal ? deal.value : value}
                    placeholder="0"
                    onChange={(event) => scenario(() => setValue(event.target.value))}
                  />
                </label>
              </>
            )}
            {payment && (
              <label className="field">
                <span>Payment received (USD)</span>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={amount}
                  onChange={(event) => scenario(() => setAmount(event.target.value))}
                />
              </label>
            )}
            {flow.trigger === 'project.created' && (
              <label className="field">
                <span>Project name or ID</span>
                <input value={project} onChange={(event) => scenario(() => setProject(event.target.value))} />
              </label>
            )}
            <h3>
              {running} of {flow.branches.length}{' '}
              {flow.branches.length === 1 ? 'branch runs' : 'branches run'}
            </h3>
            <ul className="wd-outcomes">
              {flow.branches.map((branch) => {
                const outcome = outcomeOf(branch.id)
                return (
                  <li key={branch.id} className={outcome?.runs ? 'wd-outcome-runs' : ''}>
                    {outcome?.runs ? <CircleCheck size={15} /> : <CircleSlash size={15} />}
                    <span>
                      <strong>{branch.label || 'Unlabeled branch'}</strong>
                      <small>
                        {filters &&
                          [
                            branch.otherwise
                              ? 'Otherwise'
                              : branch.stageId
                                ? (branch.excludeStage ? 'Except ' : '') +
                                  (data.stages.find(({ id }) => id === branch.stageId)?.name ??
                                    'Deleted stage')
                                : 'Any stage',
                            branch.minimumAmount !== undefined && `${usd.format(branch.minimumAmount)}+`,
                          ]
                            .filter(Boolean)
                            .join(' · ') + ' — '}
                        {outcome?.reason}
                      </small>
                    </span>
                  </li>
                )
              })}
            </ul>
            <h3>Timeline</h3>
            {timeline.length ? (
              <ol className="wd-timeline">
                {timeline.map(({ branch, step, rule }) => {
                  const result = previews[step.id]
                  return (
                    <li key={step.id}>
                      <span className="wd-time">
                        {step.replyMode === 'on-reply' && 'By '}
                        {rule?.delayMinutes ? `+${formatDuration(rule.delayMinutes)}` : 'At once'}
                      </span>
                      <span>
                        <strong>{stepTitle(step)}</strong>
                        <small>
                          {step.replyMode &&
                            (wouldSend(step)
                              ? replyLabel(step.replyMode) + ' · '
                              : 'Skipped by reply condition · ')}
                          {branch.label} · {channelLabels[step.channel]}
                          {result ? (result.eligible ? ' · Would send' : ` · Blocked: ${result.reason}`) : ''}
                          {rule && !rule.enabled ? ' · Paused' : ''}
                        </small>
                      </span>
                    </li>
                  )
                })}
              </ol>
            ) : (
              <p className="muted">No step would be scheduled for this event.</p>
            )}
            <button
              type="button"
              className="btn small"
              disabled={Boolean(pending) || !timeline.length || problems.some(({ stepId }) => stepId)}
              onClick={() => void runPreview()}
            >
              {pending === 'preview' ? 'Rendering…' : 'Run dry preview'}
            </button>
            <small className="muted">
              The preview renders each message and checks the recipient, consent, and opt-outs. Paused steps
              are skipped at delivery.
            </small>
          </aside>
        )}
      </div>
    </div>
  )
}
