import type { ChatWorkflowProvider, Contact, ContactChannel, Deal, Rule } from './model'
import { workflowConditionProblem } from './workflow-conditions'

export const workflowTriggers: Record<Rule['trigger'], string> = {
  'deal.created': 'Deal is created',
  'deal.stage_changed': 'Deal changes stage',
  'contact.created': 'Contact is created',
  'payment.received': 'Payment is received',
  'project.created': 'Project is created',
}

export const channelProviders = {
  email: ['cloudflare', 'gmail', 'resend'],
  sms: ['twilio', 'textlink'],
  chat: ['slack', 'mattermost'],
} as const satisfies Record<Rule['channel'], readonly Rule['provider'][]>

export function isChatWorkflowProvider(value: Rule['provider']): value is ChatWorkflowProvider {
  return value === 'slack' || value === 'mattermost'
}

export const workflowBodyLimits: Record<Rule['channel'], number> = { email: 10_000, sms: 1_600, chat: 3_000 }

export interface WorkflowTemplateValues {
  amount?: number
  projectId?: string
  projectName?: string
  stageName?: string
}

export const templateFields = {
  'contact.name': 'Contact name',
  'contact.firstName': 'First name',
  'contact.company': 'Company',
  'contact.email': 'Email address',
  'contact.phone': 'Phone number',
  'deal.id': 'Deal ID',
  'deal.title': 'Deal name',
  'deal.value': 'Deal value',
  'deal.stage': 'Pipeline stage',
  'project.id': 'Project ID',
  'project.name': 'Project name',
  'payment.amount': 'Payment amount',
}

const chatTemplateFields = new Set(['deal.id', 'deal.value', 'deal.stage', 'project.id', 'payment.amount'])
const contactTemplateAliases = new Set([
  'name',
  'firstName',
  'company',
  'email',
  'phone',
  'deal',
  'project',
  'amount',
])
const templateFieldPattern = /\{\{\s*([\w.-]+)\s*\}\}/g

export function workflowTemplateFields(channel: Rule['channel'], trigger: Rule['trigger']) {
  return Object.entries(templateFields).filter(([key]) => {
    if (channel === 'chat' && !chatTemplateFields.has(key)) return false
    if (key.startsWith('project.')) return trigger === 'project.created'
    if (key.startsWith('payment.')) return trigger === 'payment.received'
    return trigger !== 'contact.created' || !key.startsWith('deal.')
  })
}

export function isWorkflowChannel(value: unknown): value is Rule['channel'] {
  return typeof value === 'string' && Object.hasOwn(channelProviders, value)
}

export function isWorkflowTrigger(value: unknown): value is Rule['trigger'] {
  return typeof value === 'string' && Object.hasOwn(workflowTriggers, value)
}

export function isWorkflowProvider(channel: Rule['channel'], value: unknown): value is Rule['provider'] {
  return (channelProviders[channel] as readonly unknown[]).includes(value)
}

function hasMinimumAmount(trigger: Rule['trigger'], minimumAmount: unknown): minimumAmount is number {
  return (
    trigger !== 'contact.created' &&
    typeof minimumAmount === 'number' &&
    Number.isFinite(minimumAmount) &&
    minimumAmount >= 0
  )
}

export function validatesMinimumAmount(trigger: Rule['trigger'], minimumAmount: unknown) {
  return minimumAmount === undefined || hasMinimumAmount(trigger, minimumAmount)
}

export function meetsWorkflowMinimum(rule: Rule, deal?: Deal, amount?: number) {
  if (rule.minimumAmount === undefined) return true
  const eventAmount = rule.trigger === 'payment.received' ? amount : deal?.value
  return eventAmount !== undefined && eventAmount >= rule.minimumAmount
}

function unknownTemplateFields(rule: Rule) {
  const permitted = new Set(workflowTemplateFields(rule.channel, rule.trigger).map(([key]) => key))
  const content = rule.channel === 'email' ? rule.subject + '\n' + rule.body : rule.body
  return [
    ...new Set(
      [...content.matchAll(templateFieldPattern)]
        .map(([, key]) => key)
        .filter(
          (key) => !permitted.has(key) && !(rule.channel !== 'chat' && contactTemplateAliases.has(key)),
        ),
    ),
  ]
}

export function validateWorkflowDraft(rule: Rule): string | null {
  const problem = workflowConditionProblem(rule)
  if (problem) return problem
  if (!isWorkflowChannel(rule.channel) || !isWorkflowProvider(rule.channel, rule.provider))
    return 'Choose a provider that supports this workflow channel.'
  if (!isWorkflowTrigger(rule.trigger)) return 'Choose a workflow trigger.'
  if (!rule.name.trim() || rule.name.length > 120) return 'Enter a workflow name up to 120 characters.'
  if (!validatesMinimumAmount(rule.trigger, rule.minimumAmount))
    return 'Use a nonnegative minimum amount with a deal, project, or payment trigger.'
  if (!Number.isInteger(rule.delayMinutes) || rule.delayMinutes < 0 || rule.delayMinutes > 525_600)
    return 'Enter a whole-number delay between 0 and 525,600 minutes.'
  if (rule.stageId && rule.trigger === 'contact.created') return 'This trigger has no pipeline stage.'
  if (rule.channel === 'email' && (!rule.subject.trim() || rule.subject.length > 250))
    return 'Enter an email subject up to 250 characters.'
  if (!rule.body.trim() || rule.body.length > workflowBodyLimits[rule.channel])
    return (
      'Enter a message up to ' + workflowBodyLimits[rule.channel].toLocaleString('en-US') + ' characters.'
    )
  const unknown = unknownTemplateFields(rule)
  return unknown.length ? 'Template fields unavailable for this workflow: ' + unknown.join(', ') + '.' : null
}

export function normalizeRecipient(channel: ContactChannel, value: string): string | null {
  if (channel === 'sms') {
    const phone = value.trim().replace(/[\s().-]/g, '')
    return /^\+[1-9]\d{7,14}$/.test(phone) ? phone : null
  }
  const email = value.trim().toLowerCase()
  return email.length <= 254 && /^[^\s@<>(),;:]+@[^\s@<>(),;:]+\.[^\s@<>(),;:]+$/.test(email) ? email : null
}

export function recipientFor(channel: ContactChannel, contact: Contact): string | null {
  return normalizeRecipient(channel, channel === 'sms' ? contact.phone : contact.email)
}

export function hasConsent(channel: ContactChannel, contact: Contact): boolean {
  return (channel === 'sms' ? contact.smsConsent : contact.emailConsent) === true
}

export function previewAutomation(
  rule: Rule,
  contact?: Contact,
  deal?: Deal,
  values?: WorkflowTemplateValues,
) {
  const firstName = contact?.name.trim().split(/\s+/, 1)[0] ?? ''
  const amount = values?.amount?.toFixed(2) ?? ''
  const fields: Record<string, string> = {
    name: contact?.name ?? '',
    firstName,
    company: contact?.company ?? '',
    email: contact?.email ?? '',
    phone: contact?.phone ?? '',
    deal: deal?.title ?? '',
    project: values?.projectName ?? '',
    amount,
    'contact.name': contact?.name ?? '',
    'contact.firstName': firstName,
    'contact.company': contact?.company ?? '',
    'contact.email': contact?.email ?? '',
    'contact.phone': contact?.phone ?? '',
    'deal.id': deal?.id ?? '',
    'deal.title': deal?.title ?? '',
    'deal.value': deal?.value.toFixed(2) ?? '',
    'deal.stage': values?.stageName ?? '',
    'project.id': values?.projectId ?? '',
    'project.name': values?.projectName ?? '',
    'payment.amount': amount,
  }
  const { channel } = rule
  const chat = channel === 'chat'
  const permitted = chat && new Set(workflowTemplateFields('chat', rule.trigger).map(([key]) => key))
  const unknown = new Set<string>()
  const render = (template: string) =>
    template.replace(templateFieldPattern, (match, key: string) => {
      if (Object.hasOwn(fields, key) && (!permitted || permitted.has(key))) return fields[key]
      unknown.add(key)
      return match
    })
  const subject =
    rule.channel === 'email'
      ? render(rule.subject)
          .replace(/[\r\n]+/g, ' ')
          .trim()
      : ''
  const body = render(rule.body).trim()
  const recipient = chat ? 'Configured channel' : contact ? recipientFor(channel, contact) : null
  let reason: string | null = null
  if (unknown.size) reason = `Unknown template fields: ${[...unknown].join(', ')}.`
  else if (!meetsWorkflowMinimum(rule, deal, values?.amount))
    reason = 'The example does not meet the minimum amount.'
  else if (!recipient) reason = 'A valid recipient address is required.'
  else if (!chat && contact && !hasConsent(channel, contact))
    reason = 'This contact has not opted in to this channel.'
  else if (!body || (rule.channel === 'email' && !subject)) reason = 'The message content is incomplete.'
  else if (rule.channel === 'sms' && body.length > 1_600) reason = 'The SMS exceeds 1,600 characters.'
  else if (chat && body.length > workflowBodyLimits.chat)
    reason = 'The chat message exceeds 3,000 characters.'
  else if (!isWorkflowProvider(rule.channel, rule.provider))
    reason = 'The provider does not support this workflow channel.'
  return { recipient, subject, body, eligible: reason === null, reason, unknownFields: [...unknown] }
}
