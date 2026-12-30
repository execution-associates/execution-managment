import { useEffect, useMemo, useState } from 'react'
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Clock3,
  FlaskConical,
  GitBranch,
  PencilLine,
  Plus,
  Repeat2,
  Sparkles,
  Trash2,
  Webhook,
  X,
  Zap,
} from 'lucide-react'
import ContactSelect from './ContactSelect'
import { useDealPicker } from './deal-picker'
import type { Contact, PageProps, Rule } from './model'
import { api, Field, Toggle } from './ui'
import { formatDuration } from './workflow-designer'
import {
  allNodes,
  conditionFields,
  insertNode,
  kindLabels,
  localItems,
  loopSources,
  newNode,
  operatorLabels,
  operatorsFor,
  patchNode,
  playbookLimits,
  playbookProblems,
  previewPlaybook,
  recordActions,
  removeNode,
  sharedFields,
  shiftNode,
  takesValue,
  textFields,
  usesText,
  walk,
  type ActionNode,
  type AiNode,
  type BranchNode,
  type Condition,
  type Destination,
  type EachNode,
  type Lane,
  type NodeKind,
  type Playbook,
  type PlaybookNode,
  type PlaybookProblem,
  type RecordAction,
  type TraceEntry,
  type WaitNode,
  type WebhookNode,
} from './workflow-playbooks'
import { workflowTriggers } from './workflow-template'
import './workflow-designer.css'
import './workflow-playbooks.css'

const icons = {
  action: PencilLine,
  wait: Clock3,
  branch: GitBranch,
  each: Repeat2,
  ai: Sparkles,
  webhook: Webhook,
}
const kinds = Object.keys(kindLabels) as NodeKind[]
const providers = { refuseless: 'Refuseless', openrouter: 'OpenRouter', cheaperinference: 'CheaperInference' }

type EditorProps<T extends PlaybookNode> = {
  node: T
  change: (patch: Partial<T>) => void
  page: PageProps
}

function stageName(page: PageProps, id: string) {
  const stage = page.data.stages.find((row) => row.id === id)
  const pipeline = page.data.pipelines.find((row) => row.id === stage?.pipelineId)
  return stage ? [pipeline?.name, stage.name].filter(Boolean).join(' / ') : ''
}

function StageOptions({ page }: { page: PageProps }) {
  return page.data.stages.map((stage) => (
    <option key={stage.id} value={stage.id}>
      {stageName(page, stage.id)}
    </option>
  ))
}

function describe(node: PlaybookNode, page: PageProps, destinations: Destination[], answers: AiNode[]) {
  switch (node.kind) {
    case 'action': {
      const named = {
        move_stage: stageName(page, node.target),
        assign_owner: page.data.members.find(({ id }) => id === node.target)?.name,
        create_task: node.text,
        add_tag: node.target,
        remove_tag: node.target,
        set_field: node.target && `${node.target} = ${node.text}`,
        contact_note: node.text,
        deal_note: node.text,
      }[node.action]
      return `${recordActions[node.action]}${named ? ': ' + named : ''}`
    }
    case 'wait':
      return 'Wait ' + formatDuration(node.minutes)
    case 'branch':
      return node.conditions
        .map(({ field, op, value }) => {
          const answer = answers.find(({ id }) => 'ai:' + id === field)
          const label = answer
            ? 'AI review'
            : field.startsWith('custom:')
              ? field.slice(7) || 'Custom field'
              : (conditionFields[field] ?? 'Field')
          const shown = field === 'deal.stage' ? stageName(page, value) : value
          return `${label} ${operatorLabels[op]}${takesValue(op) ? ' ' + (shown || '…') : ''}`
        })
        .join(node.mode === 'all' ? ' and ' : ' or ')
    case 'each':
      return `${loopSources[node.source]}, up to ${node.limit}`
    case 'ai':
      return node.question || 'Ask a question about this record'
    case 'webhook':
      return destinations.find(({ id }) => id === node.destinationId)?.name ?? 'Choose a destination'
  }
}

function ActionEditor({ node, change, page }: EditorProps<ActionNode>) {
  const { data } = page
  const members = data.members.filter((member) => member.active)
  const tag = node.action === 'add_tag' || node.action === 'remove_tag'
  return (
    <>
      <Field label="Action">
        <select
          value={node.action}
          onChange={(event) => change({ action: event.target.value as RecordAction, target: '' })}
        >
          {Object.entries(recordActions).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      {node.action === 'move_stage' && (
        <Field label="Stage">
          <select value={node.target} onChange={(event) => change({ target: event.target.value })}>
            <option value="">Choose a stage</option>
            <StageOptions page={page} />
          </select>
        </Field>
      )}
      {node.action === 'assign_owner' && (
        <Field label="Owner">
          <select value={node.target} onChange={(event) => change({ target: event.target.value })}>
            <option value="">Choose a teammate</option>
            {members.map((member) => (
              <option key={member.id} value={member.id}>
                {member.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      {(tag || node.action === 'set_field') && (
        <Field label={tag ? 'Tag' : 'Custom field name'}>
          <input
            value={node.target}
            maxLength={tag ? 100 : 200}
            placeholder={tag ? 'renewal due' : 'Renewal status'}
            onChange={(event) => change({ target: event.target.value })}
          />
        </Field>
      )}
      {node.action === 'create_task' && (
        <>
          <Field label="Project">
            <select value={node.target} onChange={(event) => change({ target: event.target.value })}>
              <option value="">Choose a project</option>
              {data.projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </Field>
          <div className="wd-pair">
            <Field label="Assignee">
              <select
                value={node.assigneeId}
                onChange={(event) => change({ assigneeId: event.target.value })}
              >
                <option value="">Choose a teammate</option>
                {members.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Due in days">
              <input
                type="number"
                min={0}
                max={365}
                value={node.dueDays}
                onChange={(event) => change({ dueDays: Number(event.target.value) })}
              />
            </Field>
          </div>
        </>
      )}
      {usesText(node.action) && (
        <>
          <Field
            label={{ create_task: 'Task title', set_field: 'New value' }[node.action as string] ?? 'Note'}
          >
            <textarea
              rows={2}
              maxLength={playbookLimits.text}
              value={node.text}
              onChange={(event) => change({ text: event.target.value })}
            />
          </Field>
          <select
            className="pb-insert"
            aria-label="Insert a record field"
            value=""
            onChange={(event) => change({ text: node.text + `{{${event.target.value}}}` })}
          >
            <option value="">Insert field</option>
            {textFields.map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </>
      )}
    </>
  )
}

function WaitEditor({ node, change }: EditorProps<WaitNode>) {
  const [unit, setUnit] = useState(node.minutes % 1440 === 0 ? 1440 : node.minutes % 60 === 0 ? 60 : 1)
  return (
    <div className="wd-pair">
      <Field label="Wait for">
        <input
          type="number"
          min={1}
          value={node.minutes / unit}
          onChange={(event) => change({ minutes: Math.round(Number(event.target.value) * unit) })}
        />
      </Field>
      <Field label="Unit">
        <select
          value={unit}
          onChange={(event) => {
            const next = Number(event.target.value)
            change({ minutes: Math.round((node.minutes / unit) * next) })
            setUnit(next)
          }}
        >
          <option value={1}>minutes</option>
          <option value={60}>hours</option>
          <option value={1440}>days</option>
        </select>
      </Field>
    </div>
  )
}

function BranchEditor({
  node,
  change,
  page,
  answers,
  customFields,
}: EditorProps<BranchNode> & { answers: AiNode[]; customFields: string[] }) {
  const update = (index: number, patch: Partial<Condition>) =>
    change({ conditions: node.conditions.map((row, i) => (i === index ? { ...row, ...patch } : row)) })
  return (
    <>
      <Field label="Take the Yes path when">
        <select value={node.mode} onChange={(event) => change({ mode: event.target.value as 'all' | 'any' })}>
          <option value="all">All conditions match</option>
          <option value="any">Any condition matches</option>
        </select>
      </Field>
      {node.conditions.map((condition, index) => {
        const { field, op, value } = condition
        const custom = field.startsWith('custom:')
        const answer = answers.find(({ id }) => 'ai:' + id === field)
        const options = custom ? operatorsFor('custom:x') : operatorsFor(field)
        const number = ['gte', 'lt', 'within'].includes(op)
        return (
          <fieldset className="pb-condition" key={index}>
            <legend className="pb-hidden">Condition {index + 1}</legend>
            <select
              aria-label="Field"
              value={custom ? 'custom:' : field}
              onChange={(event) => {
                const next = event.target.value
                const first = operatorsFor(next === 'custom:' ? 'custom:x' : next)[0]
                update(index, { field: next, op: first, value: '' })
              }}
            >
              {Object.entries(conditionFields).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
              <option value="custom:">Contact custom field</option>
              {answers.map((item, i) => (
                <option key={item.id} value={'ai:' + item.id}>
                  AI review {answers.length > 1 ? i + 1 : ''} answer
                </option>
              ))}
              {field.startsWith('ai:') && !answer && <option value={field}>Unavailable AI review</option>}
            </select>
            {custom && (
              <input
                aria-label="Custom field name"
                list="playbook-custom-fields"
                placeholder="Renewal date"
                maxLength={200}
                value={field.slice(7)}
                onChange={(event) => update(index, { field: 'custom:' + event.target.value })}
              />
            )}
            <select
              aria-label="Comparison"
              value={op}
              onChange={(event) => update(index, { op: event.target.value as Condition['op'] })}
            >
              {options.map((item) => (
                <option key={item} value={item}>
                  {operatorLabels[item]}
                </option>
              ))}
            </select>
            {takesValue(op) &&
              (field === 'deal.stage' || field.startsWith('ai:') ? (
                <select
                  aria-label="Value"
                  value={value}
                  onChange={(event) => update(index, { value: event.target.value })}
                >
                  <option value="">Choose</option>
                  {field === 'deal.stage' ? (
                    <StageOptions page={page} />
                  ) : (
                    answer?.labels.map((label) => <option key={label}>{label}</option>)
                  )}
                </select>
              ) : (
                <input
                  aria-label="Value"
                  type={number ? 'number' : 'text'}
                  min={number ? 0 : undefined}
                  maxLength={256}
                  value={value}
                  onChange={(event) => update(index, { value: event.target.value })}
                />
              ))}
            <button
              type="button"
              className="icon-btn"
              aria-label={`Remove condition ${index + 1}`}
              disabled={node.conditions.length === 1}
              onClick={() => change({ conditions: node.conditions.filter((_, i) => i !== index) })}
            >
              <X size={15} />
            </button>
          </fieldset>
        )
      })}
      <datalist id="playbook-custom-fields">
        {customFields.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <button
        type="button"
        className="btn small"
        disabled={node.conditions.length >= playbookLimits.conditions}
        onClick={() =>
          change({ conditions: [...node.conditions, { field: 'contact.tag', op: 'has', value: '' }] })
        }
      >
        <Plus size={14} /> Add condition
      </button>
    </>
  )
}

function SharedFields({
  node,
  change,
  customFields,
}: {
  node: AiNode | WebhookNode
  change: (patch: { fields: string[] }) => void
  customFields: string[]
}) {
  const options = [
    ...Object.entries(sharedFields).filter(([key]) => node.kind === 'ai' || !key.endsWith('.notes')),
    ...[
      ...new Set([
        ...customFields,
        ...node.fields.filter((f) => f.startsWith('custom:')).map((f) => f.slice(7)),
      ]),
    ]
      .slice(0, 40)
      .map((name): [string, string] => ['custom:' + name, name]),
  ]
  return (
    <fieldset className="pb-fields">
      <legend>{node.kind === 'ai' ? 'Fields to send to the AI provider' : 'Fields to send'}</legend>
      {options.map(([key, label]) => (
        <Toggle
          key={key}
          label={label}
          checked={node.fields.includes(key)}
          onChange={(on) =>
            change({ fields: on ? [...node.fields, key] : node.fields.filter((field) => field !== key) })
          }
        />
      ))}
    </fieldset>
  )
}

export interface PlaybookBuilderProps {
  initial: Playbook
  page: PageProps
  destinations: Destination[]
  ai: Record<AiNode['provider'], boolean>
  readOnlyReason?: string
  /** A new playbook can be saved before anything is changed. */
  unsaved?: boolean
  save: (playbook: Playbook) => Promise<void>
  close: () => void
}

export default function PlaybookBuilder({
  initial,
  page,
  destinations,
  ai,
  readOnlyReason,
  unsaved = false,
  save,
  close,
}: PlaybookBuilderProps) {
  const { data, demo, me } = page
  const [playbook, setPlaybook] = useState(initial)
  const [open, setOpen] = useState('')
  const [adding, setAdding] = useState('')
  const [testing, setTesting] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [pending, setPending] = useState<'save' | 'test'>()
  const [error, setError] = useState('')
  const [trace, setTrace] = useState<TraceEntry[]>()
  const [contactId, setContactId] = useState(data.contacts[0]?.id ?? '')
  const [contact, setContact] = useState<Contact>()
  const [dealId, setDealId] = useState('')
  const [amount, setAmount] = useState('')
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const usesDeal = playbook.trigger !== 'contact.created'
  const picker = useDealPicker(page, testing && usesDeal)
  const selectedDeal = picker.deals.find(({ id }) => id === dealId) ?? picker.deals[0]
  const readOnly = Boolean(readOnlyReason)
  const dirty = playbook !== initial

  const customFields = useMemo(
    () =>
      [...new Set(data.contacts.flatMap((row) => Object.keys(row.customFields ?? {})))]
        .sort((a, b) => a.localeCompare(b))
        .slice(0, 100),
    [data.contacts],
  )
  const problems = useMemo(
    () => playbookProblems(playbook, { ...data, destinations: demo ? undefined : destinations }),
    [playbook, data, destinations, demo],
  )
  const byNode = useMemo(() => {
    const map = new Map<string, PlaybookProblem>()
    for (const problem of problems)
      if (problem.nodeId && !map.has(problem.nodeId)) map.set(problem.nodeId, problem)
    return map
  }, [problems])
  const aiNodes = allNodes(playbook).filter((node): node is AiNode => node.kind === 'ai')
  const traced = useMemo(() => {
    const map = new Map<string, TraceEntry[]>()
    for (const row of trace ?? []) map.set(row.nodeId, [...(map.get(row.nodeId) ?? []), row])
    return map
  }, [trace])

  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  function change(patch: Partial<Playbook>) {
    setPlaybook((current) => ({ ...current, ...patch }))
    setTrace(undefined)
    setError('')
  }
  const editSteps = (edit: (steps: PlaybookNode[]) => PlaybookNode[]) => {
    setPlaybook((current) => ({ ...current, steps: edit(current.steps) }))
    setTrace(undefined)
    setError('')
  }

  async function submit() {
    setPending('save')
    setError('')
    try {
      await save(playbook)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The playbook could not be saved.')
      setPending(undefined)
    }
  }

  async function test() {
    setPending('test')
    setError('')
    try {
      const value = amount === '' ? undefined : Number(amount)
      if (demo) {
        const deal = usesDeal ? selectedDeal : undefined
        const row = data.contacts.find(({ id }) => id === (deal ? deal.contactId : contactId))
        if (!deal && !row) throw new Error('Choose a record to test.')
        setTrace(
          await previewPlaybook(playbook, {
            refs: data,
            context: { contact: row, deal, amount: value },
            answers,
            loadItems: (node, context) => localItems(node, context, data),
          }),
        )
      } else {
        const result = await api<{ problems: PlaybookProblem[]; trace: TraceEntry[] }>('workflow-playbooks', {
          action: 'preview',
          playbook,
          contactId: usesDeal ? undefined : contactId,
          dealId: usesDeal ? selectedDeal?.id : undefined,
          amount: value,
          answers,
        })
        if (result.problems.length) throw new Error(result.problems[0].message)
        setTrace(result.trace)
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The test run failed.')
    } finally {
      setPending(undefined)
    }
  }

  // Answers from reviews that come before a step, inside the same loop or outside every loop.
  function earlierAnswers(id: string) {
    const seen: { node: AiNode; loop?: string }[] = []
    let result: AiNode[] = []
    walk(playbook.steps, (node, _depth, loop) => {
      if (node.id === id)
        result = seen.filter((row) => !row.loop || row.loop === loop?.id).map((row) => row.node)
      if (node.kind === 'ai') seen.push({ node, loop: loop?.id })
    })
    return result
  }

  function addMenu(
    parentId: string,
    lane: Lane,
    index: number,
    depth: number,
    loop: boolean,
    empty: boolean,
  ) {
    if (readOnly) return null
    const place = `${parentId}/${lane}/${index}`
    if (adding !== place)
      return (
        <button
          type="button"
          className={empty ? 'pb-add pb-add-empty' : 'pb-add'}
          aria-label="Add a step here"
          onClick={() => setAdding(place)}
        >
          <Plus size={14} /> {empty && 'Add a step'}
        </button>
      )
    const available = kinds.filter(
      (kind) =>
        !(loop && (kind === 'each' || kind === 'wait')) &&
        !(depth >= playbookLimits.depth && (kind === 'branch' || kind === 'each')) &&
        !(me.role !== 'admin' && (kind === 'ai' || kind === 'webhook')),
    )
    return (
      <div className="pb-menu" role="group" aria-label="Choose a step">
        {available.map((kind) => {
          const Icon = icons[kind]
          return (
            <button
              key={kind}
              type="button"
              className="btn small"
              onClick={() => {
                const node = newNode(kind)
                if (node.kind === 'ai' && ai.refuseless) node.provider = 'refuseless'
                editSteps((steps) => insertNode(steps, parentId, lane, index, node))
                setOpen(node.id)
                setAdding('')
              }}
            >
              <Icon size={14} /> {kindLabels[kind]}
            </button>
          )
        })}
        <button type="button" className="icon-btn" aria-label="Close step menu" onClick={() => setAdding('')}>
          <X size={15} />
        </button>
      </div>
    )
  }

  function lane(steps: PlaybookNode[], parentId: string, side: Lane, depth: number, loop: boolean) {
    return (
      <ol className="pb-lane">
        {steps.map((node, index) => (
          <li key={node.id}>
            {addMenu(parentId, side, index, depth, loop, false)}
            {card(node, index, steps.length, depth, loop)}
          </li>
        ))}
        <li>{addMenu(parentId, side, steps.length, depth, loop, !steps.length)}</li>
      </ol>
    )
  }

  function editor(node: PlaybookNode) {
    const patch = (next: Partial<PlaybookNode>) => editSteps((steps) => patchNode(steps, node.id, next))
    switch (node.kind) {
      case 'action':
        return <ActionEditor node={node} change={patch} page={page} />
      case 'wait':
        return <WaitEditor node={node} change={patch} page={page} />
      case 'branch':
        return (
          <BranchEditor
            node={node}
            change={patch}
            page={page}
            answers={earlierAnswers(node.id)}
            customFields={customFields}
          />
        )
      case 'each':
        return (
          <>
            <Field label="Repeat for">
              <select
                value={node.source}
                onChange={(event) => patch({ source: event.target.value as EachNode['source'] })}
              >
                {Object.entries(loopSources).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={`Stop after (up to ${playbookLimits.items})`}>
              <input
                type="number"
                min={1}
                max={playbookLimits.items}
                value={node.limit}
                onChange={(event) => patch({ limit: Number(event.target.value) })}
              />
            </Field>
            {node.source === 'contact.deals' && (
              <Toggle
                label="Open deals only"
                checked={node.openOnly}
                onChange={(openOnly) => patch({ openOnly })}
              />
            )}
          </>
        )
      case 'ai':
        return (
          <>
            <Field label="Question">
              <textarea
                rows={3}
                maxLength={playbookLimits.text}
                value={node.question}
                placeholder="Is this member ready to renew?"
                onChange={(event) => patch({ question: event.target.value })}
              />
            </Field>
            <fieldset className="pb-answers">
              <legend>Allowed answers</legend>
              {node.labels.map((label, index) => (
                <input
                  key={index}
                  aria-label={`Answer ${index + 1}`}
                  maxLength={40}
                  value={label}
                  onChange={(event) =>
                    patch({ labels: node.labels.map((row, i) => (i === index ? event.target.value : row)) })
                  }
                />
              ))}
              <div className="wd-step-tools">
                <button
                  type="button"
                  className="btn small"
                  disabled={node.labels.length >= playbookLimits.labels}
                  onClick={() => patch({ labels: [...node.labels, ''] })}
                >
                  Add answer
                </button>
                <button
                  type="button"
                  className="btn small"
                  disabled={node.labels.length <= 2}
                  onClick={() => patch({ labels: node.labels.slice(0, -1) })}
                >
                  Remove last
                </button>
              </div>
            </fieldset>
            <Field label="Provider">
              <select
                value={node.provider}
                onChange={(event) => patch({ provider: event.target.value as AiNode['provider'] })}
              >
                {(Object.keys(providers) as AiNode['provider'][]).map((key) => (
                  <option key={key} value={key}>
                    {providers[key]}
                    {demo || ai[key] ? '' : ' (not connected)'}
                  </option>
                ))}
              </select>
            </Field>
            <SharedFields node={node} change={patch} customFields={customFields} />
            <Toggle
              label="A person confirms each answer"
              checked={node.confirm}
              onChange={(confirm) => patch({ confirm })}
            />
            {!node.confirm && (
              <p className="wd-note">
                Listed answers continue without review. Anything else waits for a person.
              </p>
            )}
          </>
        )
      case 'webhook':
        return (
          <>
            <Field label="Approved destination">
              <select
                value={node.destinationId}
                onChange={(event) => patch({ destinationId: event.target.value })}
              >
                <option value="">Choose a destination</option>
                {destinations.map((row) => (
                  <option key={row.id} value={row.id} disabled={!row.ready}>
                    {row.name} ({row.host}){row.ready ? '' : ' unavailable'}
                  </option>
                ))}
              </select>
            </Field>
            {!destinations.length && (
              <p className="wd-note">
                {demo
                  ? 'Destinations are available in a connected workspace.'
                  : 'Add a destination from the Playbooks page first.'}
              </p>
            )}
            <SharedFields node={node} change={patch} customFields={customFields} />
            <Toggle
              label="An administrator approves each request"
              checked={node.confirm}
              onChange={(confirm) => patch({ confirm })}
            />
          </>
        )
    }
  }

  function card(node: PlaybookNode, index: number, count: number, depth: number, loop: boolean) {
    const Icon = icons[node.kind]
    const problem = byNode.get(node.id)
    const expanded = open === node.id
    const rows = traced.get(node.id)
    const status = rows?.some((row) => row.status === 'problem')
      ? 'problem'
      : rows?.some((row) => row.status === 'held')
        ? 'held'
        : rows?.some((row) => row.status === 'done')
          ? 'done'
          : rows && 'skipped'
    const title = describe(node, page, destinations, aiNodes)
    const count2 = rows && rows.length > 1 ? ` ×${rows.length}` : ''
    return (
      <div className={trace && !rows ? 'pb-node pb-node-idle' : 'pb-node'}>
        <article
          className={`wd-step${expanded ? ' wd-step-open' : ''}${problem || status === 'problem' ? ' wd-step-problem' : ''}`}
        >
          <header>
            <button
              type="button"
              className="wd-step-summary"
              aria-expanded={expanded}
              onClick={() => setOpen(expanded ? '' : node.id)}
            >
              <span className={`wd-channel pb-icon-${node.kind}`}>
                <Icon size={16} />
              </span>
              <span className="wd-step-text">
                <small>{kindLabels[node.kind]}</small>
                <strong title={title}>{title}</strong>
              </span>
            </button>
            {status && (
              <span className={`wd-chip${status === 'done' ? ' wd-chip-on' : ''}`}>
                {{ done: 'Runs', held: 'Holds for approval', skipped: 'Skipped', problem: 'Stops' }[status]}
                {count2}
              </span>
            )}
            {!status && (node.kind === 'ai' || node.kind === 'webhook') && node.confirm && (
              <span className="wd-chip">Needs approval</span>
            )}
            {!readOnly && (
              <span className="wd-step-actions">
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`Move ${title} up`}
                  disabled={!index}
                  onClick={() => editSteps((steps) => shiftNode(steps, node.id, -1))}
                >
                  <ArrowUp size={14} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`Move ${title} down`}
                  disabled={index === count - 1}
                  onClick={() => editSteps((steps) => shiftNode(steps, node.id, 1))}
                >
                  <ArrowDown size={14} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`Delete ${title}`}
                  onClick={() => editSteps((steps) => removeNode(steps, node.id))}
                >
                  <Trash2 size={14} />
                </button>
              </span>
            )}
          </header>
          {problem && <p className="wd-problem">{problem.message}</p>}
          {expanded && (
            <fieldset className="wd-fieldset" disabled={readOnly}>
              <div className="wd-step-editor">{editor(node)}</div>
            </fieldset>
          )}
        </article>
        {node.kind === 'branch' && (
          <div className="pb-split">
            {(['yes', 'no'] as const).map((side) => (
              <section key={side} aria-label={side === 'yes' ? 'Yes path' : 'No path'}>
                <h4 className={`pb-path pb-path-${side}`}>{side === 'yes' ? 'Yes' : 'No'}</h4>
                {lane(node[side], node.id, side, depth + 1, loop)}
              </section>
            ))}
          </div>
        )}
        {node.kind === 'each' && (
          <section className="pb-loop" aria-label="Repeated steps">
            <h4 className="pb-path">Repeat for each record</h4>
            {lane(node.steps, node.id, 'steps', depth + 1, true)}
          </section>
        )}
      </div>
    )
  }

  const general = problems.filter((problem) => !problem.nodeId)
  const stageTrigger = playbook.trigger === 'deal.created' || playbook.trigger === 'deal.stage_changed'
  return (
    <div className="wd">
      <div className="wd-bar">
        <button
          type="button"
          className="icon-btn"
          aria-label="Back to playbooks"
          onClick={() => (dirty && !readOnly ? setLeaving(true) : close())}
        >
          <ArrowLeft size={18} />
        </button>
        <input
          className="wd-name"
          aria-label="Playbook name"
          placeholder="Name this playbook"
          maxLength={playbookLimits.name}
          disabled={readOnly}
          value={playbook.name}
          onChange={(event) => change({ name: event.target.value })}
        />
        <button
          type="button"
          className={testing ? 'btn wd-testing' : 'btn'}
          aria-pressed={testing}
          onClick={() => {
            setTesting(!testing)
            setTrace(undefined)
          }}
        >
          <FlaskConical size={16} /> Test run
        </button>
        {!readOnly && (
          <button
            type="button"
            className="btn primary"
            disabled={Boolean(pending) || !(dirty || unsaved) || !playbook.name.trim()}
            onClick={() => void submit()}
          >
            {pending === 'save' ? 'Saving…' : 'Save draft'}
          </button>
        )}
      </div>
      {leaving && (
        <div className="wd-banner pb-leave" role="alert">
          <span>Leave without saving your changes?</span>
          <button type="button" className="btn small" onClick={() => setLeaving(false)}>
            Keep editing
          </button>
          <button type="button" className="btn small" onClick={close}>
            Discard changes
          </button>
        </div>
      )}
      {readOnlyReason && <p className="wd-banner">{readOnlyReason}</p>}
      {error && (
        <p className="wf-error" role="alert">
          {error}
        </p>
      )}
      <p className="wd-status" aria-live="polite">
        {problems.length
          ? (general[0]?.message ??
            `${problems.length} ${problems.length === 1 ? 'item needs' : 'items need'} attention before this can be turned on.`)
          : 'Ready to turn on after saving.'}
      </p>
      <div className={testing ? 'wd-layout wd-layout-testing' : 'wd-layout'}>
        <div className="wd-canvas">
          <div className="wd-trigger">
            <span className="wd-trigger-icon">
              <Zap size={17} />
            </span>
            <label>
              When
              <select
                value={playbook.trigger}
                disabled={readOnly}
                onChange={(event) => change({ trigger: event.target.value as Rule['trigger'], stageId: '' })}
              >
                {Object.entries(workflowTriggers).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {stageTrigger && (
              <label>
                in
                <select
                  aria-label="Starting stage"
                  value={playbook.stageId}
                  disabled={readOnly}
                  onChange={(event) => change({ stageId: event.target.value })}
                >
                  <option value="">Any stage</option>
                  <StageOptions page={page} />
                </select>
              </label>
            )}
            <label>
              Daily limit
              <input
                className="pb-limit"
                type="number"
                min={1}
                max={playbookLimits.dailyRuns}
                disabled={readOnly}
                value={playbook.dailyLimit}
                onChange={(event) => change({ dailyLimit: Number(event.target.value) })}
              />
            </label>
          </div>
          <div className="pb-root">{lane(playbook.steps, '', 'steps', 1, false)}</div>
        </div>
        {testing && (
          <aside className="card pb-test" aria-label="Test run">
            <h3>Test run</h3>
            <p className="wd-note">Changes no records, sends no webhooks, and calls no AI model.</p>
            {usesDeal ? (
              <>
                {picker.search}
                <Field label="Example deal">
                  <select
                    value={selectedDeal?.id ?? ''}
                    onChange={(event) => {
                      setDealId(event.target.value)
                      setTrace(undefined)
                    }}
                  >
                    {!selectedDeal && <option value="">No deals yet</option>}
                    {picker.options(selectedDeal?.id ?? '').map((deal) => (
                      <option key={deal.id} value={deal.id}>
                        {deal.title}
                      </option>
                    ))}
                  </select>
                </Field>
              </>
            ) : (
              <ContactSelect
                data={data}
                demo={demo}
                label="Example contact"
                empty="Choose a contact"
                value={contactId}
                contact={contact}
                onChange={(id, row) => {
                  setContactId(id)
                  setContact(row)
                  setTrace(undefined)
                }}
              />
            )}
            {playbook.trigger === 'payment.received' && (
              <Field label="Example payment (USD)">
                <input
                  type="number"
                  min={0}
                  value={amount}
                  onChange={(event) => {
                    setAmount(event.target.value)
                    setTrace(undefined)
                  }}
                />
              </Field>
            )}
            {aiNodes.map((node, index) => (
              <Field
                key={node.id}
                label={`Example answer${aiNodes.length > 1 ? ` for review ${index + 1}` : ''}`}
              >
                <select
                  value={answers[node.id] ?? node.labels[0]}
                  onChange={(event) => {
                    setAnswers({ ...answers, [node.id]: event.target.value })
                    setTrace(undefined)
                  }}
                >
                  {node.labels.map((label, i) => (
                    <option key={i}>{label}</option>
                  ))}
                </select>
              </Field>
            ))}
            <button
              type="button"
              className="btn"
              disabled={
                Boolean(pending) || problems.some((problem) => problem.nodeId) || !playbook.steps.length
              }
              onClick={() => void test()}
            >
              {pending === 'test' ? 'Testing…' : 'Run test'}
            </button>
            {trace && (
              <ol className="pb-trace" aria-live="polite">
                {trace.map((row) => (
                  <li key={row.key} className={`pb-trace-${row.status}`}>
                    <strong>{row.detail}</strong>
                    <small>
                      {kindLabels[row.kind]} · {row.at ? formatDuration(row.at) + ' later' : 'right away'}
                    </small>
                    {row.payload && (
                      <details>
                        <summary>Shared fields</summary>
                        <pre>{JSON.stringify(row.payload, null, 2)}</pre>
                      </details>
                    )}
                  </li>
                ))}
                {!trace.length && <li>No steps ran.</li>}
              </ol>
            )}
          </aside>
        )}
      </div>
    </div>
  )
}
