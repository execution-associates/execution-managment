import { useEffect, useState, type FormEvent } from 'react'
import {
  Ban,
  Clock3,
  FlaskConical,
  Mail,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Workflow,
} from 'lucide-react'
import { newId, type Contact, type PageProps, type Rule } from './model'
import type { Status } from './providers'
import { api, Field, FormActions, Modal, PageHeader, Toggle } from './ui'
import { channelProviders, normalizeRecipient, previewAutomation, templateFields } from './workflow-template'
import './workflows.css'

const triggers: Record<Rule['trigger'], string> = {
  'deal.stage_changed': 'Deal changes stage',
  'contact.created': 'Contact is created',
  'payment.received': 'Payment is received',
  'project.created': 'Project is created',
}

const providerLabels: Record<Rule['provider'], string> = {
  cloudflare: 'Cloudflare Email',
  gmail: 'Gmail',
  resend: 'Resend',
  twilio: 'Twilio',
  textlink: 'TextLink',
}

const starterMessages: Record<Rule['trigger'], { subject: string; body: string }> = {
  'deal.stage_changed': {
    subject: 'Update on {{deal.title}}',
    body: 'Hi {{contact.firstName}}, we’ve moved {{deal.title}} to {{deal.stage}}. We’ll be in touch with next steps.',
  },
  'contact.created': {
    subject: 'Thanks for connecting',
    body: 'Hi {{contact.firstName}}, thanks for connecting. We look forward to working with you.',
  },
  'payment.received': {
    subject: 'Payment received for {{deal.title}}',
    body: 'Hi {{contact.firstName}}, we received your payment of ${{payment.amount}} for {{deal.title}}. Thank you!',
  },
  'project.created': {
    subject: 'Your project is ready',
    body: 'Hi {{contact.firstName}}, we’ve created {{project.name}} and will be in touch about next steps.',
  },
}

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
const exampleContact: Contact = {
  id: 'example',
  name: 'Taylor Morgan',
  company: 'Northline Studio',
  email: 'taylor@example.com',
  phone: '+14155550135',
  smsConsent: true,
  emailConsent: true,
  notes: '',
}
const dateLabel = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})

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

function RuleEditor({ existing, props, close }: { existing?: Rule; props: PageProps; close: () => void }) {
  const { data, save, demo } = props
  const [rule, setRule] = useState(() => existing ?? blankRule())
  const [contactId, setContactId] = useState(data.contacts[0]?.id ?? '')
  const [dealId, setDealId] = useState('')
  const [project, setProject] = useState('')
  const [amount, setAmount] = useState('')
  const [field, setField] = useState<'subject' | 'body'>('body')
  const [preview, setPreview] = useState<Preview>()
  const [previewOpen, setPreviewOpen] = useState(false)
  const [pending, setPending] = useState<'preview' | 'save'>()
  const [error, setError] = useState('')
  const deals = data.deals.filter((deal) => deal.contactId === contactId)
  const stageFilter = rule.trigger !== 'contact.created'
  const fields = Object.entries(templateFields).filter(([key]) => {
    if (key.startsWith('project.')) return rule.trigger === 'project.created'
    if (key.startsWith('payment.')) return rule.trigger === 'payment.received'
    return rule.trigger !== 'contact.created' || !key.startsWith('deal.')
  })

  function change(patch: Partial<Rule>) {
    setRule((previous) => ({ ...previous, ...patch }))
    setPreview(undefined)
  }

  async function runPreview() {
    setError('')
    setPending('preview')
    try {
      const contact = data.contacts.find(({ id }) => id === contactId) ?? exampleContact
      const deal = deals.find(({ id }) => id === dealId) ?? deals[0]
      const paymentAmount = amount === '' ? undefined : Number(amount)
      const values = {
        stageName: data.stages.find(({ id }) => id === (rule.stageId || deal?.stageId))?.name,
        projectName: project || undefined,
        amount: Number.isFinite(paymentAmount) ? paymentAmount : undefined,
      }
      if (demo || !contactId) {
        const result = previewAutomation(rule, contact, deal, values)
        const optedOut =
          result.recipient && demo && demoOptOuts().includes(`${rule.channel}:${result.recipient}`)
        setPreview(
          optedOut
            ? { ...result, eligible: false, reason: 'This recipient has opted out of this channel.' }
            : result,
        )
        return
      }
      setPreview(
        await api<Preview>('automation/preview', {
          rule,
          contactId,
          dealId: deal?.id,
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
    setPending('save')
    setError('')
    const next = { ...rule, name: rule.name.trim(), subject: rule.subject.trim(), body: rule.body.trim() }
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
              onChange={(event) => change({ trigger: event.target.value as Rule['trigger'], stageId: '' })}
            >
              {Object.entries(triggers).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Pipeline stage">
            <select
              value={rule.stageId}
              disabled={!stageFilter || !data.stages.length}
              onChange={(event) => change({ stageId: event.target.value })}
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
          <Field label="Channel">
            <select
              value={rule.channel}
              onChange={(event) => {
                const channel = event.target.value as Rule['channel']
                setField('body')
                change({ channel, provider: channelProviders[channel][0] })
              }}
            >
              <option value="email">Email</option>
              <option value="sms">SMS</option>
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
          <Field wide label="Delay in minutes">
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
          <div className="wf-editor-tools span-2">
            <button type="button" className="btn small" onClick={() => change(starterMessages[rule.trigger])}>
              Use starter message
            </button>
            <select
              key={rule.trigger + field}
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
              maxLength={rule.channel === 'sms' ? 1600 : 10_000}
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
              <Field label="Preview contact">
                <select
                  value={contactId}
                  onChange={(event) => {
                    setContactId(event.target.value)
                    setDealId('')
                    setPreview(undefined)
                  }}
                >
                  <option value="">Example contact</option>
                  {data.contacts.map((contact) => (
                    <option key={contact.id} value={contact.id}>
                      {contact.name}
                    </option>
                  ))}
                </select>
              </Field>
              {!!deals.length && rule.trigger !== 'contact.created' && (
                <Field label="Preview deal">
                  <select
                    value={dealId || deals[0].id}
                    onChange={(event) => {
                      setDealId(event.target.value)
                      setPreview(undefined)
                    }}
                  >
                    {deals.map((deal) => (
                      <option key={deal.id} value={deal.id}>
                        {deal.title}
                      </option>
                    ))}
                  </select>
                </Field>
              )}
              {rule.trigger === 'project.created' && (
                <Field label="Example project name">
                  <input
                    value={project}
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
                  {preview.eligible ? 'The recipient and message pass the preview checks.' : preview.reason}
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
  const [channel, setChannel] = useState<Rule['channel']>('email')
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
                setChannel(event.target.value as Rule['channel'])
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

export default function Workflows(props: PageProps) {
  const { data, me, save, demo, go, notify } = props
  const [tab, setTab] = useState<'rules' | 'outbox'>('rules')
  const [editor, setEditor] = useState<Rule | 'new'>()
  const [deleting, setDeleting] = useState<Rule>()
  const [optOut, setOptOut] = useState(false)
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState<Status>()
  const [items, setItems] = useState<Delivery[]>([])
  const [loading, setLoading] = useState(false)
  const [readError, setReadError] = useState('')
  const [filter, setFilter] = useState<Delivery['status'] | ''>('')
  const [loadVersion, reload] = useState(0)
  const canManage = me.role !== 'member'
  const canOptOut = me.role === 'admin' || me.access.includes('Contacts')
  const canSettings = me.role === 'admin'
  const enabled = data.rules.filter((rule) => rule.enabled).length

  useEffect(() => {
    if (demo) return
    let current = true
    setLoading(true)
    setReadError('')
    const result =
      tab === 'rules'
        ? api<Status>('integrations').then((value) => {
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

  return (
    <div className="workflows-page">
      <PageHeader
        title="Workflows"
        description="Send email or SMS when a CRM event occurs."
        actions={
          <>
            {canOptOut && (
              <button className="btn" onClick={() => setOptOut(true)}>
                <Ban size={16} /> Record opt-out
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
                        {status && !status.configured[rule.provider] ? ' · Setup needed' : ''}
                      </span>
                    </div>
                  </div>
                  <div className="wf-rule-trigger">
                    <strong>{triggers[rule.trigger]}</strong>
                    <span>
                      {stage ? stage.name + ' · ' : ''}
                      {rule.delayMinutes ? `${rule.delayMinutes} min delay` : 'Immediately'}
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
      ) : (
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
                    <th>Recipient</th>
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
      )}
      {editor && (
        <RuleEditor
          existing={editor === 'new' ? undefined : editor}
          props={props}
          close={() => setEditor(undefined)}
        />
      )}
      {optOut && <OptOutEditor demo={demo} close={() => setOptOut(false)} notify={notify} />}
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
