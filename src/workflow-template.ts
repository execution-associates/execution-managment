import type { Contact, Deal, Rule } from './model'

export const channelProviders = {
  email: ['cloudflare', 'gmail', 'resend'],
  sms: ['twilio', 'textlink'],
} as const satisfies Record<Rule['channel'], readonly Rule['provider'][]>

export interface WorkflowTemplateValues {
  amount?: number
  projectName?: string
  stageName?: string
}

export const templateFields = {
  'contact.name': 'Contact name',
  'contact.firstName': 'First name',
  'contact.company': 'Company',
  'contact.email': 'Email address',
  'contact.phone': 'Phone number',
  'deal.title': 'Deal name',
  'deal.value': 'Deal value',
  'deal.stage': 'Pipeline stage',
  'project.name': 'Project name',
  'payment.amount': 'Payment amount',
}

export function normalizeRecipient(channel: Rule['channel'], value: string): string | null {
  if (channel === 'sms') {
    const phone = value.trim().replace(/[\s().-]/g, '')
    return /^\+[1-9]\d{7,14}$/.test(phone) ? phone : null
  }
  const email = value.trim().toLowerCase()
  return email.length <= 254 && /^[^\s@<>(),;:]+@[^\s@<>(),;:]+\.[^\s@<>(),;:]+$/.test(email) ? email : null
}

export function recipientFor(channel: Rule['channel'], contact: Contact): string | null {
  return normalizeRecipient(channel, channel === 'sms' ? contact.phone : contact.email)
}

export function hasConsent(channel: Rule['channel'], contact: Contact): boolean {
  return (channel === 'sms' ? contact.smsConsent : contact.emailConsent) === true
}

export function previewAutomation(
  rule: Rule,
  contact: Contact,
  deal?: Deal,
  values?: WorkflowTemplateValues,
) {
  const firstName = contact.name.trim().split(/\s+/, 1)[0] ?? ''
  const amount = values?.amount?.toFixed(2) ?? ''
  const fields: Record<string, string> = {
    name: contact.name,
    firstName,
    company: contact.company,
    email: contact.email,
    phone: contact.phone,
    deal: deal?.title ?? '',
    project: values?.projectName ?? '',
    amount,
    'contact.name': contact.name,
    'contact.firstName': firstName,
    'contact.company': contact.company,
    'contact.email': contact.email,
    'contact.phone': contact.phone,
    'deal.title': deal?.title ?? '',
    'deal.value': deal?.value.toFixed(2) ?? '',
    'deal.stage': values?.stageName ?? '',
    'project.name': values?.projectName ?? '',
    'payment.amount': amount,
  }
  const unknown = new Set<string>()
  const render = (template: string) =>
    template.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (match, key: string) => {
      if (Object.hasOwn(fields, key)) return fields[key]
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
  const recipient = recipientFor(rule.channel, contact)
  const providers: readonly Rule['provider'][] = channelProviders[rule.channel]
  let reason: string | null = null
  if (unknown.size) reason = `Unknown template fields: ${[...unknown].join(', ')}.`
  else if (!recipient) reason = 'A valid recipient address is required.'
  else if (!hasConsent(rule.channel, contact)) reason = 'This contact has not opted in to this channel.'
  else if (!body || (rule.channel === 'email' && !subject)) reason = 'The message content is incomplete.'
  else if (rule.channel === 'sms' && body.length > 1_600) reason = 'The SMS exceeds 1,600 characters.'
  else if (!providers.includes(rule.provider)) reason = 'The provider does not support this workflow channel.'
  return { recipient, subject, body, eligible: reason === null, reason, unknownFields: [...unknown] }
}
