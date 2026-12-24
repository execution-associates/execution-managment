import CampaignButton from './CampaignButton'
import { hasStudio, allowed, canToggleDraft } from './agent-permissions'
import { useDealPicker } from './deal-picker'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import {
  Ban,
  Clock3,
  Copy,
  FlaskConical,
  GitBranch,
  Mail,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  Workflow,
} from 'lucide-react'
import { newId, type ChatWorkflowProvider, type ContactChannel, type PageProps, type Rule } from './model'
import type { Status } from './providers'
import { api, Field, FormActions, Modal, PageHeader, Toggle } from './ui'
import {
  channelProviders,
  isChatWorkflowProvider,
  normalizeRecipient,
  previewAutomation,
  validateWorkflowDraft,
  workflowBodyLimits,
  workflowTemplateFields,
  workflowTriggers,
} from './workflow-template'
import WorkflowDesigner from './WorkflowDesigner'
import WorkflowPlaybooks from './WorkflowPlaybooks'
import WorkflowReplies, { replyLabel } from './WorkflowReplies'
import ContactSelect from './ContactSelect'
import type { Contact } from './model'
import {
  chatStarterMessages,
  duplicateFlow,
  exampleContact,
  flowRuleIds,
  flowsFromRules,
  newFlow,
  providerLabels,
  starterMessages,
  type Flow,
} from './workflow-designer'
import './workflows.css'

type WorkflowStatus = Status & { workflowChat?: Record<ChatWorkflowProvider, boolean> }

const deliveryLabels = {
  queued: 'Queued',
  sending: 'Sending',
  accepted: 'Accepted',
  skipped: 'Skipped',
  failed: 'Failed',
  uncertain: 'Needs review',
}

interface Delivery {
  id: string
  ruleId: string
  ruleName: string
  recipient: string
  subject: string
  status: keyof typeof deliveryLabels
  provider: Rule['provider']
  dueAt: number
  updatedAt: number
  attempts: number
  error: string | null
}

type Preview = ReturnType<typeof previewAutomation>

const demoOptOutKey = 'execution-workflow-opt-outs'
const dateLabel = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})
const usd = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' })

function configuredProvider(status: WorkflowStatus, provider: Rule['provider']) {
  return isChatWorkflowProvider(provider) ? status.workflowChat?.[provider] : status.configured[provider]
}

function blankRule(): Rule {
  return {
    id: newId(),
    name: '',
    trigger: 'deal.stage_changed',
    stageId: '',
    enabled: false,
    delayMinutes: 0,
    channel: 'email',
    provider: 'cloudflare',
    subject: '',
    body: '',
  }
}

function demoOptOuts(): string[] {
  try {
    const result: unknown = JSON.parse(localStorage.getItem(demoOptOutKey) || '[]')
    return Array.isArray(result) ? result.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

function RuleEditor({
  existing,
  props,
  status,
  close,
}: {
  existing?: Rule
  props: PageProps
  status?: WorkflowStatus
  close: () => void
}) {
  const { data, save, demo, me } = props
  const [rule, setRule] = useState(() => existing ?? blankRule())
  const [contactId, setContactId] = useState(data.contacts[0]?.id ?? '')
  const [selectedContact, setSelectedContact] = useState<Contact>()
  const [dealId, setDealId] = useState('')
  const [project, setProject] = useState('')
  const [amount, setAmount] = useState('')
  const [field, setField] = useState<'subject' | 'body'>('body')
  const [preview, setPreview] = useState<Preview>()
  const [previewOpen, setPreviewOpen] = useState(false)
  const [pending, setPending] = useState<'preview' | 'save'>()
  const [error, setError] = useState('')
  const chat = rule.channel === 'chat'
  const picker = useDealPicker(props, previewOpen, chat ? undefined : contactId)
  const deals = picker.deals
  const stageFilter = rule.trigger !== 'contact.created'
  const fields = workflowTemplateFields(rule.channel, rule.trigger)
  const chatConfigured = isChatWorkflowProvider(rule.provider) && status?.workflowChat?.[rule.provider]

  function change(patch: Partial<Rule>) {
    setRule((previous) => ({ ...previous, ...patch }))
    setPreview(undefined)
  }

  async function runPreview() {
    setError('')
    setPending('preview')
    try {
      const contact = data.contacts.find(({ id }) => id === contactId) ?? selectedContact ?? exampleContact
      const deal = stageFilter ? (deals.find(({ id }) => id === dealId) ?? deals[0]) : undefined
      const paymentAmount = amount === '' ? undefined : Number(amount)
      const values = {
        stageName: data.stages.find(
          ({ id }) => id === ((!rule.excludeStage && rule.stageId) || deal?.stageId),
        )?.name,
        projectId: chat ? project || 'project-example' : undefined,
        projectName: !chat ? project || undefined : undefined,
        amount: Number.isFinite(paymentAmount) ? paymentAmount : undefined,
      }
      if (demo || (!chat && !contactId)) {
        const result = previewAutomation(rule, contact, deal, values)
        const optedOut =
          !chat && result.recipient && demo && demoOptOuts().includes(`${rule.channel}:${result.recipient}`)
        setPreview(
          optedOut
            ? { ...result, eligible: false, reason: 'This recipient has opted out of this channel.' }
            : result,
        )
        return
      }
      setPreview(
        await api<Preview>('automation/preview', {
          rule: rule.excludeStage ? { ...rule, stageId: '' } : rule,
          contactId: chat ? undefined : contactId,
          dealId: deal?.id,
          projectId: values.projectId,
          projectName: values.projectName,
          amount: values.amount,
        }),
      )
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Preview could not be rendered.')
    } finally {
      setPending(undefined)
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const next = { ...rule, name: rule.name.trim(), subject: rule.subject.trim(), body: rule.body.trim() }
    const problem = validateWorkflowDraft(next)
    if (problem) {
      setError(problem)
      return
    }
    setPending('save')
    setError('')
    try {
      const rules = existing
        ? data.rules.map((item) => (item.id === next.id ? next : item))
        : [...data.rules, next]
      if (await save({ rules }, existing ? 'Workflow saved' : 'Workflow created')) close()
    } finally {
      setPending(undefined)
    }
  }

  return (
    <Modal title={existing ? 'Edit workflow' : 'New workflow'} onClose={close} wide>
      <form onSubmit={submit}>
        <div className="form-grid">
          <Field label="Name" wide>
            <input
              required
              autoFocus
              value={rule.name}
              maxLength={120}
              placeholder="Confirm a deposit"
              onChange={(event) => change({ name: event.target.value })}
            />
          </Field>
          <Field label="Trigger">
            <select
              value={rule.trigger}
              disabled={rule.otherwise}
              onChange={(event) =>
                change({
                  trigger: event.target.value as Rule['trigger'],
                  stageId: '',
                  excludeStage: undefined,
                  minimumAmount: undefined,
                })
              }
            >
              {Object.entries(workflowTriggers).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Pipeline stage">
            <select
              value={rule.stageId}
              disabled={!stageFilter || !data.stages.length || rule.otherwise}
              onChange={(event) =>
                change({
                  stageId: event.target.value,
                  excludeStage: event.target.value ? rule.excludeStage : undefined,
                })
              }
            >
              <option value="">Any stage</option>
              {data.stages.map((stage) => (
                <option value={stage.id} key={stage.id}>
                  {[data.pipelines.find(({ id }) => id === stage.pipelineId)?.name, stage.name]
                    .filter(Boolean)
                    .join(' / ')}
                </option>
              ))}
            </select>
          </Field>
          {rule.stageId && (
            <Field label="Stage condition">
              <select
                value={rule.excludeStage ? 'exclude' : 'include'}
                onChange={(event) => change({ excludeStage: event.target.value === 'exclude' || undefined })}
              >
                <option value="include">Stage is</option>
                <option value="exclude">Stage is not</option>
              </select>
            </Field>
          )}
          {rule.otherwise && (
            <p className="label-hint span-2">
              Otherwise runs when no other branch matches. Edit this condition in the visual builder.
            </p>
          )}
          <Field label="Channel">
            <select
              value={rule.channel}
              onChange={(event) => {
                const channel = event.target.value as Rule['channel']
                setField('body')
                change({
                  channel,
                  provider: channelProviders[channel][0],
                  ...(channel === 'chat' && { replyMode: undefined, replyMemberId: undefined }),
                })
              }}
            >
              <option value="email">Email</option>
              <option value="sms">SMS</option>
              {me.role === 'admin' && <option value="chat">Team chat</option>}
            </select>
          </Field>
          <Field label="Provider">
            <select
              value={rule.provider}
              onChange={(event) => change({ provider: event.target.value as Rule['provider'] })}
            >
              {channelProviders[rule.channel].map((provider) => (
                <option key={provider} value={provider}>
                  {providerLabels[provider]}
                </option>
              ))}
            </select>
          </Field>
          {chat && !demo && status && !chatConfigured && (
            <p className="label-hint span-2">
              Set up the {providerLabels[rule.provider]} webhook on the server to deliver this workflow.
            </p>
          )}
          <Field label="Delay in minutes" wide={!stageFilter}>
            <input
              type="number"
              min={0}
              max={525600}
              step={1}
              required
              value={rule.delayMinutes}
              onChange={(event) => change({ delayMinutes: Number(event.target.value) })}
            />
          </Field>
          {me.role === 'admin' && !chat && (
            <WorkflowReplies selection={rule} members={data.members} onChange={change} />
          )}
          {stageFilter && !rule.otherwise && (
            <Field
              label={
                rule.trigger === 'payment.received' ? 'Minimum payment (USD)' : 'Minimum deal value (USD)'
              }
            >
              <input
                type="number"
                min={0}
                step="0.01"
                placeholder="Any amount"
                value={rule.minimumAmount ?? ''}
                onChange={(event) =>
                  change({
                    minimumAmount: event.target.value === '' ? undefined : event.target.valueAsNumber,
                  })
                }
              />
            </Field>
          )}
          <div className="wf-editor-tools span-2">
            <button
              type="button"
              className="btn small"
              onClick={() =>
                change(chat ? { body: chatStarterMessages[rule.trigger] } : starterMessages[rule.trigger])
              }
            >
              Use starter message
            </button>
            {fields.length > 0 && (
              <select
                key={rule.channel + rule.trigger + field}
                aria-label={`Insert field in ${field}`}
                defaultValue=""
                onChange={(event) => {
                  if (event.target.value) change({ [field]: rule[field] + `{{${event.target.value}}}` })
                  event.target.value = ''
                }}
              >
                <option value="">Insert field in {field}</option>
                {fields.map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            )}
          </div>
          {rule.channel === 'email' && (
            <Field wide label="Subject">
              <input
                required
                value={rule.subject}
                maxLength={250}
                onFocus={() => setField('subject')}
                onChange={(event) => change({ subject: event.target.value })}
              />
            </Field>
          )}
          <Field wide label="Message">
            <textarea
              rows={5}
              required
              maxLength={workflowBodyLimits[rule.channel]}
              value={rule.body}
              onFocus={() => setField('body')}
              onChange={(event) => change({ body: event.target.value })}
            />
          </Field>
          <div className="wf-editor-tools span-2">
            <Toggle
              label="Enable workflow"
              checked={rule.enabled}
              onChange={(enabled) => change({ enabled })}
            />
            <button
              type="button"
              className="btn small"
              aria-expanded={previewOpen}
              onClick={() => setPreviewOpen(!previewOpen)}
            >
              <FlaskConical size={15} /> Preview message
            </button>
          </div>
        </div>
        {previewOpen && (
          <section className="wf-preview" aria-label="Message preview">
            <div className="form-grid">
              {!chat && (
                <ContactSelect
                  data={data}
                  demo={demo}
                  label="Preview contact"
                  empty="Example contact"
                  value={contactId}
                  contact={selectedContact}
                  onChange={(id, contact) => {
                    setContactId(id)
                    setSelectedContact(contact)
                    setDealId('')
                    setPreview(undefined)
                  }}
                />
              )}
              {stageFilter && picker.search}
              {!!deals.length && stageFilter && (
                <Field label="Preview deal">
                  <select
                    value={dealId || deals[0].id}
                    onChange={(event) => {
                      setDealId(event.target.value)
                      setPreview(undefined)
                    }}
                  >
                    {picker.options(dealId || deals[0].id).map((deal) => (
                      <option key={deal.id} value={deal.id}>
                        {deal.title}
                      </option>
                    ))}
                  </select>
                </Field>
              )}
              {rule.trigger === 'project.created' && (
                <Field label={chat ? 'Example project ID' : 'Example project name'}>
                  <input
                    value={project}
                    placeholder={chat ? 'project-example' : undefined}
                    onChange={(event) => {
                      setProject(event.target.value)
                      setPreview(undefined)
                    }}
                  />
                </Field>
              )}
              {rule.trigger === 'payment.received' && (
                <Field label="Example payment (USD)">
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={amount}
                    onChange={(event) => {
                      setAmount(event.target.value)
                      setPreview(undefined)
                    }}
                  />
                </Field>
              )}
            </div>
            <div className="wf-preview-action">
              <button
                type="button"
                className="btn small"
                disabled={Boolean(pending)}
                onClick={() => void runPreview()}
              >
                {pending === 'preview' ? 'Rendering…' : 'Run dry preview'}
              </button>
              <small className="muted">Preview sends no messages.</small>
            </div>
            {preview && (
              <div className="wf-preview-result" aria-live="polite">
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
                <div className="wf-preview-body">{preview.body || 'Message content will appear here.'}</div>
                <small className={preview.eligible ? 'muted' : 'wf-error'}>
                  {preview.eligible
                    ? chat
                      ? 'The message passes the preview checks.'
                      : 'The recipient and message pass the preview checks.'
                    : preview.reason}
                </small>
              </div>
            )}
          </section>
        )}
        {error && (
          <p className="wf-error" role="alert">
            {error}
          </p>
        )}
        <FormActions
          close={close}
          submit={existing ? 'Save workflow' : 'Create workflow'}
          disabled={
            Boolean(pending) ||
            !rule.name.trim() ||
            !rule.body.trim() ||
            (rule.channel === 'email' && !rule.subject.trim())
          }
        />
      </form>
    </Modal>
  )
}

function OptOutEditor({ demo, close, notify }: Pick<PageProps, 'demo' | 'notify'> & { close: () => void }) {
  const [channel, setChannel] = useState<ContactChannel>('email')
  const [recipient, setRecipient] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setPending(true)
    try {
      const normalized = normalizeRecipient(channel, recipient)
      if (!normalized)
        throw new Error(
          channel === 'email' ? 'Enter a valid email address.' : 'Use a phone number with its country code.',
        )
      if (demo) {
        localStorage.setItem(
          demoOptOutKey,
          JSON.stringify([...new Set([...demoOptOuts(), `${channel}:${normalized}`])]),
        )
      } else {
        await api('automation/opt-out', { channel, recipient: normalized })
      }
      notify('Opt-out recorded')
      close()
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Opt-out could not be saved.')
    } finally {
      setPending(false)
    }
  }
  return (
    <Modal title="Record an opt-out" onClose={close}>
      <form onSubmit={submit}>
        <p className="muted">
          Stop automated messages to this address or phone number on the selected channel.
        </p>
        <div className="form-grid">
          <Field label="Channel">
            <select
              value={channel}
              onChange={(event) => {
                setChannel(event.target.value as ContactChannel)
                setRecipient('')
              }}
            >
              <option value="email">Email</option>
              <option value="sms">SMS</option>
            </select>
          </Field>
          <Field label={channel === 'email' ? 'Email address' : 'Phone number'}>
            <input
              required
              type={channel === 'email' ? 'email' : 'tel'}
              value={recipient}
              placeholder={channel === 'sms' ? '+14155550135' : undefined}
              onChange={(event) => setRecipient(event.target.value)}
            />
          </Field>
        </div>
        {error && (
          <p className="wf-error" role="alert">
            {error}
          </p>
        )}
        <FormActions close={close} submit="Record opt-out" disabled={pending || !recipient.trim()} />
      </form>
    </Modal>
  )
}

/** Matches the server's check for the playbook endpoints. */
function canUsePlaybooks(me: PageProps['me']) {
  return (
    me.role === 'admin' ||
    (me.role === 'manager' &&
      (['Workflows', 'Contacts', 'Pipeline'] as const).every((section) => me.access.includes(section)))
  )
}

export default function Workflows(
  props: PageProps & {
    describe: () => void
    openId?: string
    /** Opens the visual builder on a new flow, for deep links from other pages. */
    designerRequested?: boolean
    onDesignerOpened?: () => void
  },
) {
  const { data, me, save, demo, go, notify, designerRequested, onDesignerOpened } = props
  const [designer, setDesigner] = useState<{ flow: Flow; loadedIds: string[] }>()
  const [deletingFlow, setDeletingFlow] = useState<Flow>()
  const [tab, setTab] = useState<'rules' | 'playbooks' | 'outbox'>(() =>
    props.openId === 'outbox'
      ? 'outbox'
      : props.openId === 'playbooks' && canUsePlaybooks(me)
        ? 'playbooks'
        : 'rules',
  )
  useEffect(() => {
    if (props.openId === 'outbox') {
      setDesigner(undefined)
      setTab('outbox')
    } else if (props.openId === 'playbooks' && canUsePlaybooks(me)) {
      setDesigner(undefined)
      setTab('playbooks')
    }
  }, [props.openId, me])
  const [editor, setEditor] = useState<Rule | 'new' | undefined>(() =>
    me.role === 'admin' && props.openId?.startsWith('rule:')
      ? data.rules.find((r) => r.id === props.openId?.slice(5))
      : undefined,
  )
  const [deleting, setDeleting] = useState<Rule>()
  const [optOut, setOptOut] = useState(false)
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState<WorkflowStatus>()
  const [items, setItems] = useState<Delivery[]>([])
  const [loading, setLoading] = useState(false)
  const [readError, setReadError] = useState('')
  const [filter, setFilter] = useState<Delivery['status'] | ''>('')
  const [loadVersion, reload] = useState(0)
  const canManage = me.role !== 'member'
  const canOptOut = me.role === 'admin' || me.access.includes('Contacts')
  const canSettings = me.role === 'admin'
  const enabled = data.rules.filter((rule) => rule.enabled).length
  const flows = useMemo(() => flowsFromRules(data.rules), [data.rules])

  useEffect(() => {
    if (!designerRequested) return
    if (canManage) setDesigner((current) => current ?? { flow: newFlow(), loadedIds: [] })
    onDesignerOpened?.()
  }, [designerRequested, canManage, onDesignerOpened])

  useEffect(() => {
    if (demo || tab === 'playbooks') return
    let current = true
    setLoading(true)
    setReadError('')
    const result =
      tab === 'rules'
        ? api<WorkflowStatus>('integrations').then((value) => {
            if (current) setStatus(value)
          })
        : api<{ items: Delivery[] }>('outbox').then((value) => {
            if (current) setItems(value.items)
          })
    void result
      .catch((error: unknown) => {
        if (current)
          setReadError(
            error instanceof Error ? error.message : 'Workflow delivery information is unavailable.',
          )
      })
      .finally(() => {
        if (current) setLoading(false)
      })
    return () => {
      current = false
    }
  }, [demo, loadVersion, tab])

  const visible = items.filter((item) => !filter || item.status === filter)
  const deliveryState = demo
    ? 'Demo mode'
    : status
      ? status.automationEnabled
        ? 'Delivery enabled'
        : 'Delivery paused'
      : ''

  async function toggleRule(rule: Rule) {
    setSaving(true)
    try {
      await save(
        {
          rules: data.rules.map((item) => (item.id === rule.id ? { ...item, enabled: !rule.enabled } : item)),
        },
        rule.enabled ? 'Workflow paused' : 'Workflow enabled',
      )
    } finally {
      setSaving(false)
    }
  }

  async function toggleFlow(flow: Flow, on: boolean) {
    const ids = new Set(flowRuleIds(flow))
    setSaving(true)
    try {
      await save(
        { rules: data.rules.map((item) => (ids.has(item.id) ? { ...item, enabled: on } : item)) },
        on ? 'Flow enabled' : 'Flow paused',
      )
    } finally {
      setSaving(false)
    }
  }

  if (designer) {
    const hasChat = designer.flow.branches.some(({ steps }) =>
      steps.some(({ channel, replyMode }) => channel === 'chat' || replyMode),
    )
    const readOnlyReason = !canManage
      ? 'You can view this flow and test it. Managers and administrators can change it.'
      : hasChat && !canSettings
        ? 'Only administrators can change flows with team chat or reply conditions. You can view and test this flow.'
        : undefined
    return (
      <div className="workflows-page">
        <WorkflowDesigner
          key={designer.flow.groupId}
          initial={designer.flow}
          loadedIds={designer.loadedIds}
          page={props}
          readOnly={Boolean(readOnlyReason)}
          readOnlyReason={readOnlyReason}
          providerReady={(provider) => (status ? Boolean(configuredProvider(status, provider)) : undefined)}
          optedOut={(key) => demoOptOuts().includes(key)}
          close={() => setDesigner(undefined)}
        />
      </div>
    )
  }

  return (
    <div className="workflows-page">
      <PageHeader
        title="Workflows"
        description="Send messages and update records when a CRM event occurs."
        actions={
          <>
            <CampaignButton me={me} demo={demo} />
            {(canSettings || (hasStudio(me) && allowed(me, 'email'))) && (
              <button className="btn" onClick={props.describe}>
                <Sparkles size={16} /> Describe a workflow
              </button>
            )}
            {canOptOut && (
              <button className="btn" onClick={() => setOptOut(true)}>
                <Ban size={16} /> Record opt-out
              </button>
            )}
            {canManage && (
              <button className="btn" onClick={() => setDesigner({ flow: newFlow(), loadedIds: [] })}>
                <GitBranch size={16} /> Visual builder
              </button>
            )}
            {canManage && (
              <button className="btn primary" onClick={() => setEditor('new')}>
                <Plus size={17} /> New workflow
              </button>
            )}
          </>
        }
      />
      <div className="wf-toolbar">
        <div className="tabs" aria-label="Workflow views">
          <button
            aria-current={tab === 'rules' ? 'page' : undefined}
            className={tab === 'rules' ? 'selected' : ''}
            onClick={() => setTab('rules')}
          >
            Rules
          </button>
          {canUsePlaybooks(me) && (
            <button
              aria-current={tab === 'playbooks' ? 'page' : undefined}
              className={tab === 'playbooks' ? 'selected' : ''}
              onClick={() => setTab('playbooks')}
            >
              Playbooks
            </button>
          )}
          <button
            aria-current={tab === 'outbox' ? 'page' : undefined}
            className={tab === 'outbox' ? 'selected' : ''}
            onClick={() => setTab('outbox')}
          >
            Delivery log
          </button>
        </div>
        {deliveryState && (
          <div className="wf-delivery-state">
            <span className={status?.automationEnabled ? 'wf-state wf-state-green' : 'wf-state'}>
              {deliveryState}
            </span>
            {!demo && canSettings && (
              <button className="btn small" onClick={() => go('Settings', 'integrations')}>
                Provider settings
              </button>
            )}
          </div>
        )}
      </div>
      {readError && (
        <div className="card wf-load-error" role="alert">
          {readError}
          <button className="btn small" onClick={() => reload(loadVersion + 1)}>
            Try again
          </button>
        </div>
      )}
      {tab === 'playbooks' && <WorkflowPlaybooks page={props} />}
      {tab === 'rules' && flows.length > 0 && (
        <section className="card wf-list wf-flows" aria-label="Visual flows">
          <div className="wf-list-header">
            <h2>Flows</h2>
            <span className="muted">Each step is also a rule below</span>
          </div>
          {flows.map((flow) => {
            const steps = flow.branches.flatMap((branch) => branch.steps)
            const live = steps.filter((step) => step.enabled).length
            const name = flow.name || 'Untitled flow'
            return (
              <div className="wf-flow-row" key={flow.groupId}>
                <div className="wf-rule-name">
                  <span className="wf-channel-icon">
                    <GitBranch size={17} />
                  </span>
                  <div>
                    <strong>{name}</strong>
                    <span>
                      {workflowTriggers[flow.trigger]} · {flow.branches.length}{' '}
                      {flow.branches.length === 1 ? 'branch' : 'branches'} · {steps.length}{' '}
                      {steps.length === 1 ? 'step' : 'steps'} · {live} enabled
                    </span>
                  </div>
                </div>
                <div className="wf-rule-actions">
                  {canManage && (
                    <button
                      type="button"
                      className={`btn small wf-state${live === steps.length ? ' wf-state-green' : ''}`}
                      disabled={saving}
                      aria-label={live ? `Pause every step of ${name}` : `Enable every step of ${name}`}
                      onClick={() => void toggleFlow(flow, !live)}
                    >
                      {live ? 'Pause all' : 'Enable all'}
                    </button>
                  )}
                  <button
                    className="btn small"
                    onClick={() => setDesigner({ flow, loadedIds: flowRuleIds(flow) })}
                  >
                    {canManage ? 'Open builder' : 'View flow'}
                  </button>
                  {canManage && (
                    <>
                      <button
                        className="icon-btn"
                        aria-label={`Duplicate ${name}`}
                        title="Duplicate as a new paused flow"
                        onClick={() => setDesigner({ flow: duplicateFlow(flow), loadedIds: [] })}
                      >
                        <Copy size={16} />
                      </button>
                      <button
                        className="icon-btn"
                        aria-label={`Delete ${name}`}
                        title="Delete flow"
                        onClick={() => setDeletingFlow(flow)}
                      >
                        <Trash2 size={16} />
                      </button>
                    </>
                  )}
                </div>
              </div>
            )
          })}
        </section>
      )}
      {tab === 'rules' ? (
        <section className="card wf-list" aria-label="Workflow rules">
          <div className="wf-list-header">
            <h2>Rules</h2>
            <span className="muted">{enabled} enabled</span>
          </div>
          {!data.rules.length ? (
            <div className="empty wf-empty">
              <Workflow size={24} />
              <p>Create a rule to automate a follow-up.</p>
            </div>
          ) : (
            data.rules.map((rule) => {
              const Icon = rule.channel === 'email' ? Mail : MessageSquare
              const stage = data.stages.find(({ id }) => id === rule.stageId)
              return (
                <div className="wf-rule-row" key={rule.id}>
                  <div className="wf-rule-name">
                    <span className="wf-channel-icon">
                      <Icon size={17} />
                    </span>
                    <div>
                      <strong>{rule.name}</strong>
                      <span>
                        {providerLabels[rule.provider]}
                        {status && !configuredProvider(status, rule.provider) ? ' · Setup needed' : ''}
                      </span>
                    </div>
                  </div>
                  <div className="wf-rule-trigger">
                    <strong>{workflowTriggers[rule.trigger]}</strong>
                    <span>
                      {rule.otherwise && 'Otherwise · '}
                      {rule.excludeStage && 'Except '}
                      {stage ? stage.name + ' · ' : ''}
                      {rule.minimumAmount !== undefined ? usd.format(rule.minimumAmount) + '+ · ' : ''}
                      {rule.delayMinutes ? `${rule.delayMinutes} min delay` : 'Immediately'}
                      {rule.replyMode && ' · ' + replyLabel(rule.replyMode)}
                    </span>
                  </div>
                  <div className="wf-rule-actions">
                    {canManage ? (
                      <>
                        <button
                          type="button"
                          disabled={saving}
                          className={`btn small wf-state${rule.enabled ? ' wf-state-green' : ''}`}
                          aria-label={rule.enabled ? `Pause ${rule.name}` : `Enable ${rule.name}`}
                          aria-pressed={rule.enabled}
                          onClick={() => void toggleRule(rule)}
                        >
                          {rule.enabled ? 'Enabled' : 'Paused'}
                        </button>
                        <button
                          className="icon-btn"
                          aria-label={`Edit ${rule.name}`}
                          title="Edit workflow"
                          onClick={() => setEditor(rule)}
                        >
                          <Pencil size={16} />
                        </button>
                        <button
                          className="icon-btn"
                          aria-label={`Delete ${rule.name}`}
                          title="Delete workflow"
                          onClick={() => setDeleting(rule)}
                        >
                          <Trash2 size={16} />
                        </button>
                      </>
                    ) : canToggleDraft(me, rule) ? (
                      <details>
                        <summary className="btn small">
                          {rule.enabled ? 'Review & pause' : 'Review & enable'}
                        </summary>
                        <p>
                          <strong>{rule.subject}</strong>
                        </p>
                        <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{rule.body}</p>
                        <p>
                          {rule.enabled
                            ? 'Pause future deliveries.'
                            : 'Enabling can send real email to consenting contacts.'}
                        </p>
                        <button className="btn small" disabled={saving} onClick={() => void toggleRule(rule)}>
                          {rule.enabled ? 'Pause email automation' : 'Enable email automation'}
                        </button>
                      </details>
                    ) : (
                      <span className={`wf-state${rule.enabled ? ' wf-state-green' : ''}`}>
                        {rule.enabled ? 'Enabled' : 'Paused'}
                      </span>
                    )}
                  </div>
                </div>
              )
            })
          )}
        </section>
      ) : tab === 'outbox' ? (
        <section className="card wf-list" aria-label="Workflow delivery log">
          <div className="wf-list-header">
            <h2>Delivery log</h2>
            {items.length > 0 && (
              <select
                aria-label="Filter delivery status"
                value={filter}
                onChange={(event) => setFilter(event.target.value as typeof filter)}
              >
                <option value="">All statuses</option>
                {Object.entries(deliveryLabels).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            )}
            {!demo && (
              <button
                className="icon-btn"
                title="Refresh delivery log"
                aria-label="Refresh delivery log"
                disabled={loading}
                onClick={() => reload(loadVersion + 1)}
              >
                <RefreshCw size={16} />
              </button>
            )}
          </div>
          {!visible.length ? (
            <div className="empty wf-empty">
              <Clock3 size={23} />
              <p>
                {demo
                  ? 'Delivery history is available in a connected workspace.'
                  : loading
                    ? 'Loading delivery history…'
                    : readError
                      ? 'Delivery history is unavailable.'
                      : filter
                        ? 'No deliveries match this status.'
                        : 'No automated deliveries yet.'}
              </p>
            </div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Workflow</th>
                    <th>Destination</th>
                    <th>Status</th>
                    <th>Updated</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((item) => (
                    <tr key={item.id}>
                      <td>
                        <strong>
                          {data.rules.find((rule) => rule.id === item.ruleId)?.name ??
                            item.ruleName ??
                            'Deleted workflow'}
                        </strong>
                        <small>{item.subject || providerLabels[item.provider]}</small>
                      </td>
                      <td>{item.recipient || 'Unavailable'}</td>
                      <td>
                        <span className={`wf-state${item.status === 'accepted' ? ' wf-state-green' : ''}`}>
                          {deliveryLabels[item.status]}
                        </span>
                        {item.error && <small>{item.error}</small>}
                      </td>
                      <td>
                        {dateLabel.format(item.status === 'queued' ? item.dueAt : item.updatedAt)}
                        {item.status === 'queued' && <small>Due</small>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}
      {editor && (
        <RuleEditor
          existing={editor === 'new' ? undefined : editor}
          props={props}
          status={status}
          close={() => setEditor(undefined)}
        />
      )}
      {optOut && <OptOutEditor demo={demo} close={() => setOptOut(false)} notify={notify} />}
      {deletingFlow && (
        <Modal title="Delete flow" onClose={() => setDeletingFlow(undefined)}>
          <form
            onSubmit={async (event) => {
              event.preventDefault()
              const ids = new Set(flowRuleIds(deletingFlow))
              setSaving(true)
              try {
                if (await save({ rules: data.rules.filter(({ id }) => !ids.has(id)) }, 'Flow deleted'))
                  setDeletingFlow(undefined)
              } finally {
                setSaving(false)
              }
            }}
          >
            <p>
              Delete <strong>{deletingFlow.name || 'this flow'}</strong> and its{' '}
              {flowRuleIds(deletingFlow).length} steps? Past deliveries stay in the delivery log. Queued
              messages for these steps will be skipped.
            </p>
            <FormActions close={() => setDeletingFlow(undefined)} submit="Delete flow" disabled={saving} />
          </form>
        </Modal>
      )}
      {deleting && (
        <Modal title="Delete workflow" onClose={() => setDeleting(undefined)}>
          <form
            onSubmit={async (event) => {
              event.preventDefault()
              setSaving(true)
              try {
                if (
                  await save({ rules: data.rules.filter(({ id }) => id !== deleting.id) }, 'Workflow deleted')
                )
                  setDeleting(undefined)
              } finally {
                setSaving(false)
              }
            }}
          >
            <p>
              Delete <strong>{deleting.name}</strong>? Past deliveries stay in the delivery log. Queued
              messages for this rule will be skipped.
            </p>
            <FormActions close={() => setDeleting(undefined)} submit="Delete workflow" disabled={saving} />
          </form>
        </Modal>
      )}
    </div>
  )
}
