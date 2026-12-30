import { allowed } from './agent-permissions'
import { asRule, campaignAccess, senders, type Letter, type Sender } from './campaigns'
import {
  emptyFilters,
  fields,
  operators,
  parseCriteria,
  type Criteria,
  type FieldKey,
} from './contact-filters'
import type { Member } from './model'
import { normalizeRecipient, validateWorkflowDraft } from './workflow-template'

type ListFilters = Omit<Criteria, 'list'>
export type CrmAction =
  | { type: 'contactList'; kind: 'empty'; name: string }
  | { type: 'contactList'; kind: 'smart' | 'snapshot'; name: string; filters: ListFilters }
  | { type: 'mailDraft'; to?: string; subject: string; body: string }
  | { type: 'campaign'; name: string; listName: string; start: string; provider: Sender; steps: Letter[] }

const examples = {
  contactList:
    'For a contact list, use "crmAction":{"type":"contactList","kind":"empty","name":"List name"}. To populate it with explicitly requested filters use kind "smart" (updates automatically) or "snapshot" (saves current matches), and include "filters":{"q":"","mode":"all","rules":[{"field":"tag","op":"equals","value":"Example"}]}. Use "any" for OR conditions. Every rule requires a string value. For present, blank, yes and no use "value":"". Fields and supported operators: ' +
    JSON.stringify(
      Object.fromEntries(Object.keys(fields).map((field) => [field, operators(field as FieldKey)])),
    ),
  mailDraft:
    'For a personal email draft, use "crmAction":{"type":"mailDraft","subject":"...","body":"plain text","to":"recipient@example.org"}. Include one email address only if the user supplied it. The draft is saved in the signed-in person’s Inbox for later review.',
  campaign:
    'For a scheduled email campaign, use "crmAction":{"type":"campaign","name":"...","listName":"exact saved contact list name","start":"YYYY-MM-DDTHH:mm:ssZ","provider":"cloudflare|resend|gmail","steps":[{"subject":"...","body":"plain text","wait":0}]}. Confirm which existing list and sender to use. Ask for any missing date, time or time zone. Convert the user’s chosen time to UTC. Use wait 0 for the first email and whole minutes after the previous email for any later emails. Do not propose an immediate send. The CRM separately reviews and confirms the eligible audience before scheduling.',
} satisfies Record<CrmAction['type'], string>

export function availableCrmActions(member: Member): CrmAction['type'][] {
  if (!member.active) return []
  return [
    ...(allowed(member, 'contactList') ? ['contactList' as const] : []),
    ...(allowed(member, 'mailDraft') ? ['mailDraft' as const] : []),
    ...(campaignAccess(member) && allowed(member, 'campaign') ? ['campaign' as const] : []),
  ]
}

export function crmActionPrompt(actions: CrmAction['type'][]) {
  if (!actions.length) return ''
  return [
    'For the CRM actions below, use only "reply" and one "crmAction" object. When the request is specific, always include the crmAction now so the person can review it. A description alone creates no review button. Do not request confirmation in chat. Only an attached pending proposal can be revised. Other assistant turns are summaries. Ask for missing details and never claim an action has been completed. If the user requests several, work on one at a time.',
    ...actions.map((action) => examples[action]),
    ...(actions.includes('campaign') ? ['Current UTC time is ' + new Date().toISOString() + '.'] : []),
  ].join('\n')
}

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function allowedFields(value: Record<string, unknown>, ...fields: string[]) {
  return Object.keys(value).every((key) => fields.includes(key))
}

function text(value: unknown, limit: number) {
  if (typeof value !== 'string' || value.length > limit || !value.trim())
    throw Error('Check the proposed name, subject or message.')
  return value.trim()
}

function subject(value: unknown, limit: number) {
  const result = text(value, limit)
  if (/[\r\n]/.test(result)) throw Error('Use a single-line subject.')
  return result
}

export function parseCrmAction(value: unknown): CrmAction {
  if (object(value)) {
    if (value.type === 'contactList' && allowedFields(value, 'type', 'kind', 'name', 'filters')) {
      const name = text(value.name, 80).replace(/\s+/g, ' ')
      if (value.kind === 'empty' && value.filters === undefined)
        return { type: 'contactList', kind: 'empty', name }
      if (
        (value.kind === 'smart' || value.kind === 'snapshot') &&
        object(value.filters) &&
        allowedFields(value.filters, 'q', 'mode', 'rules')
      ) {
        const rules = value.filters.rules
        const filters = parseCriteria({
          ...emptyFilters,
          ...value.filters,
          rules: Array.isArray(rules)
            ? rules.map((r) =>
                object(r) && r.value === undefined && ['present', 'blank', 'yes', 'no'].includes(String(r.op))
                  ? { ...r, value: '' }
                  : r,
              )
            : rules,
        })
        if (filters && (filters.q || filters.rules.length))
          return {
            type: 'contactList',
            kind: value.kind,
            name,
            filters: { q: filters.q, mode: filters.mode, rules: filters.rules },
          }
      }
    }
    if (value.type === 'mailDraft' && allowedFields(value, 'type', 'to', 'subject', 'body')) {
      const to = value.to === undefined ? undefined : text(value.to, 254)
      if (to && !normalizeRecipient('email', to)) throw Error('Check the email address.')
      return { type: 'mailDraft', to, subject: subject(value.subject, 250), body: text(value.body, 10000) }
    }
    if (
      value.type === 'campaign' &&
      allowedFields(value, 'type', 'name', 'listName', 'start', 'provider', 'steps')
    ) {
      const { start, steps } = value
      const time = typeof start === 'string' ? Date.parse(start) : NaN
      if (
        typeof start !== 'string' ||
        !Number.isFinite(time) ||
        new Date(time).toISOString().replace('.000Z', 'Z') !== start ||
        typeof value.provider !== 'string' ||
        !Object.hasOwn(senders, value.provider) ||
        !Array.isArray(steps) ||
        !steps.length ||
        steps.length > 10
      )
        throw Error('Check the campaign sender, scheduled time and emails.')
      const provider = value.provider as Sender
      const letters = steps.map((step, i) => {
        if (
          !object(step) ||
          !allowedFields(step, 'wait', 'subject', 'body') ||
          typeof step.wait !== 'number' ||
          (i === 0 ? step.wait !== 0 : step.wait < 1)
        )
          throw Error('Check the time between campaign emails.')
        const letter = { wait: step.wait, subject: subject(step.subject, 250), body: text(step.body, 10000) }
        const error = validateWorkflowDraft(asRule(letter, provider))
        if (error) throw Error(error)
        return letter
      })
      return {
        type: 'campaign',
        name: text(value.name, 120),
        listName: text(value.listName, 80),
        start,
        provider,
        steps: letters,
      }
    }
  }
  throw Error('Check the proposed CRM action.')
}
