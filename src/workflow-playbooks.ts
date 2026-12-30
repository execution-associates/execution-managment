import type { Contact, Deal, Rule, Task, Workspace } from './model'
import { isWorkflowTrigger } from './workflow-template'

// A playbook is a bounded tree of typed steps. It has no expressions, code or
// free-form URLs: every action, field and outcome comes from the lists below.
// The browser preview and the worker use the same walker and record actions.

export const playbookLimits = {
  nodes: 40,
  depth: 4,
  items: 25,
  runSteps: 300,
  conditions: 8,
  labels: 4,
  waitMinutes: 129_600,
  dailyRuns: 1_000,
  name: 80,
  text: 2_000,
}

export const recordActions = {
  move_stage: 'Move deal to a stage',
  assign_owner: 'Assign deal owner',
  add_tag: 'Add contact tag',
  remove_tag: 'Remove contact tag',
  set_field: 'Set contact custom field',
  contact_note: 'Add note to contact',
  deal_note: 'Add note to deal',
  create_task: 'Create project task',
} as const
export type RecordAction = keyof typeof recordActions

export const loopSources = {
  'contact.deals': 'Deals for this contact',
  'company.contacts': 'Other contacts at this company',
} as const
export type LoopSource = keyof typeof loopSources

export const sharedFields = {
  'contact.id': 'Contact ID',
  'contact.name': 'Contact name',
  'contact.firstName': 'First name',
  'contact.company': 'Company',
  'contact.email': 'Email address',
  'contact.phone': 'Phone number',
  'contact.tags': 'Tags',
  'contact.notes': 'Contact notes',
  'deal.id': 'Deal ID',
  'deal.title': 'Deal name',
  'deal.value': 'Deal value',
  'deal.stage': 'Pipeline stage',
  'deal.notes': 'Deal notes',
  'payment.amount': 'Payment amount',
} as const

export const operatorLabels = {
  is: 'is',
  not: 'is not',
  gte: 'is at least',
  lt: 'is less than',
  has: 'includes',
  lacks: 'does not include',
  equals: 'equals',
  contains: 'contains',
  blank: 'is blank',
  present: 'has a value',
  within: 'is within the next (days)',
  past: 'is before today',
  yes: 'is on',
  no: 'is off',
} as const
export type Operator = keyof typeof operatorLabels

export interface Condition {
  /** deal.value, contact.tag, custom:<field name>, or ai:<step ID>. */
  field: string
  op: Operator
  value: string
}

interface Base {
  id: string
}
export interface ActionNode extends Base {
  kind: 'action'
  action: RecordAction
  /** Stage, member or project ID, tag, or custom field name. */
  target: string
  /** Text for notes, task titles and custom fields. */
  text: string
  assigneeId: string
  dueDays: number
}
export interface WaitNode extends Base {
  kind: 'wait'
  minutes: number
}
export interface BranchNode extends Base {
  kind: 'branch'
  mode: 'all' | 'any'
  conditions: Condition[]
  yes: PlaybookNode[]
  no: PlaybookNode[]
}
export interface EachNode extends Base {
  kind: 'each'
  source: LoopSource
  openOnly: boolean
  limit: number
  steps: PlaybookNode[]
}
export interface AiNode extends Base {
  kind: 'ai'
  provider: 'refuseless' | 'openrouter' | 'cheaperinference'
  question: string
  labels: string[]
  fields: string[]
  /** Hold the answer until a person confirms it. */
  confirm: boolean
}
export interface WebhookNode extends Base {
  kind: 'webhook'
  destinationId: string
  fields: string[]
  /** Hold the exact request until an administrator approves it. */
  confirm: boolean
}
export type PlaybookNode = ActionNode | WaitNode | BranchNode | EachNode | AiNode | WebhookNode
export type NodeKind = PlaybookNode['kind']

export interface Playbook {
  name: string
  trigger: Rule['trigger']
  stageId: string
  dailyLimit: number
  steps: PlaybookNode[]
}

export interface PlaybookProblem {
  nodeId?: string
  message: string
}

export const kindLabels: Record<NodeKind, string> = {
  action: 'Record action',
  wait: 'Wait',
  branch: 'If / else',
  each: 'For each',
  ai: 'AI review',
  webhook: 'Webhook',
}

export const nodeId = () => 'n' + crypto.randomUUID().replaceAll('-', '').slice(0, 11)
const customField = /^custom:[^\u0000-\u001f]{1,200}$/
const reservedFields = ['__proto__', 'prototype', 'constructor']
const isCustom = (field: string) => customField.test(field) && !reservedFields.includes(field.slice(7))

export function newNode(kind: NodeKind): PlaybookNode {
  const id = nodeId()
  switch (kind) {
    case 'action':
      return { id, kind, action: 'add_tag', target: '', text: '', assigneeId: '', dueDays: 3 }
    case 'wait':
      return { id, kind, minutes: 1_440 }
    case 'branch':
      return {
        id,
        kind,
        mode: 'all',
        conditions: [{ field: 'contact.tag', op: 'has', value: '' }],
        yes: [],
        no: [],
      }
    case 'each':
      return { id, kind, source: 'contact.deals', openOnly: true, limit: 10, steps: [] }
    case 'ai':
      return {
        id,
        kind,
        provider: 'openrouter',
        question: '',
        labels: ['Ready', 'Needs follow-up'],
        fields: ['contact.company', 'deal.title'],
        confirm: true,
      }
    case 'webhook':
      return { id, kind, destinationId: '', fields: ['contact.id'], confirm: true }
  }
}

export function newPlaybook(): Playbook {
  return { name: '', trigger: 'deal.stage_changed', stageId: '', dailyLimit: 100, steps: [] }
}

/** Membership renewals: update the record, triage with AI, cover the household or team, notify a system. */
export function membershipPlaybook(data: Pick<Workspace, 'stages' | 'members' | 'projects'>): Playbook {
  const triage = {
    ...newNode('ai'),
    question:
      'Does this membership look ready to renew as it is, or does a person need to follow up first? Notes about complaints, billing questions, downgrades or cancellation mean follow-up.',
    labels: ['Ready to renew', 'Needs follow-up'],
    fields: ['deal.title', 'deal.value', 'deal.notes', 'contact.notes'],
  } as AiNode
  const action = (patch: Partial<ActionNode>) => ({ ...newNode('action'), ...patch }) as ActionNode
  const project = data.projects[0]
  const owner = data.members.find((member) => member.active)
  const followUp: PlaybookNode[] = [
    action({ action: 'add_tag', target: 'renewal follow-up' }),
    action({ action: 'deal_note', text: 'Call {{contact.firstName}} about renewing {{deal.title}}.' }),
  ]
  if (project && owner)
    followUp.push(
      action({
        action: 'create_task',
        target: project.id,
        text: 'Call {{contact.name}} about membership renewal',
        assigneeId: owner.id,
        dueDays: 2,
      }),
    )
  return {
    name: 'Membership renewal',
    trigger: 'deal.stage_changed',
    stageId: '',
    dailyLimit: 100,
    steps: [
      {
        ...newNode('branch'),
        conditions: [{ field: 'custom:Renewal date', op: 'within', value: '30' }],
        yes: [
          action({ action: 'add_tag', target: 'renewal due' }),
          triage,
          {
            ...newNode('branch'),
            conditions: [{ field: 'ai:' + triage.id, op: 'is', value: 'Ready to renew' }],
            yes: [
              action({ action: 'set_field', target: 'Renewal status', text: 'Ready' }),
              {
                ...newNode('each'),
                source: 'company.contacts',
                limit: 10,
                steps: [action({ action: 'add_tag', target: 'member renewal in progress' })],
              } as EachNode,
            ],
            no: followUp,
          } as BranchNode,
        ],
        no: [action({ action: 'set_field', target: 'Renewal status', text: 'Not due' })],
      } as BranchNode,
    ],
  }
}

/** Visits every step in reading order. */
export function walk(
  steps: readonly PlaybookNode[],
  visit: (node: PlaybookNode, depth: number, loop?: EachNode) => void,
  depth = 1,
  loop?: EachNode,
) {
  for (const node of steps) {
    visit(node, depth, loop)
    if (node.kind === 'branch') {
      walk(node.yes, visit, depth + 1, loop)
      walk(node.no, visit, depth + 1, loop)
    } else if (node.kind === 'each') walk(node.steps, visit, depth + 1, node)
  }
}

export function allNodes(playbook: Pick<Playbook, 'steps'>) {
  const nodes: PlaybookNode[] = []
  walk(playbook.steps, (node) => nodes.push(node))
  return nodes
}

/** AI review and webhooks share data outside the CRM, so only administrators can manage them. */
export function needsAdmin(playbook: Pick<Playbook, 'steps'>) {
  return allNodes(playbook).some((node) => node.kind === 'ai' || node.kind === 'webhook')
}

export function maxRunSteps(steps: readonly PlaybookNode[]): number {
  return steps.reduce((sum, node) => {
    if (node.kind === 'branch') return sum + 1 + Math.max(maxRunSteps(node.yes), maxRunSteps(node.no))
    if (node.kind === 'each') return sum + 1 + node.limit * maxRunSteps(node.steps)
    return sum + 1
  }, 0)
}

export function operatorsFor(field: string): Operator[] {
  if (field === 'deal.value' || field === 'payment.amount') return ['gte', 'lt']
  if (field === 'deal.stage' || field.startsWith('ai:')) return ['is', 'not']
  if (field === 'contact.tag') return ['has', 'lacks']
  if (field === 'contact.emailConsent' || field === 'contact.smsConsent') return ['yes', 'no']
  if (field === 'contact.company') return ['equals', 'contains', 'blank', 'present']
  if (isCustom(field)) return ['equals', 'contains', 'blank', 'present', 'within', 'past']
  return []
}
export const takesValue = (op: Operator) => !['blank', 'present', 'past', 'yes', 'no'].includes(op)

export const conditionFields: Record<string, string> = {
  'deal.stage': 'Deal stage',
  'deal.value': 'Deal value (USD)',
  'payment.amount': 'Payment amount (USD)',
  'contact.tag': 'Contact tag',
  'contact.company': 'Company',
  'contact.emailConsent': 'Email consent',
  'contact.smsConsent': 'SMS consent',
}

const dealActions: RecordAction[] = ['move_stage', 'assign_owner', 'deal_note']
const textActions: RecordAction[] = ['set_field', 'contact_note', 'deal_note', 'create_task']
export const usesText = (action: RecordAction) => textActions.includes(action)
const templatePattern = /\{\{\s*([\w.-]+)\s*\}\}/g
/** Notes stay out of templates so private text is never copied between records. */
export const textFields = Object.entries(sharedFields).filter(([key]) => !key.endsWith('.notes'))
const textKeys = new Set(textFields.map(([key]) => key))

export type PlaybookReferences = Pick<Workspace, 'stages' | 'members' | 'projects'> & {
  destinations?: { id: string; ready: boolean }[]
}

export function playbookProblems(playbook: Playbook, refs?: PlaybookReferences): PlaybookProblem[] {
  const problems: PlaybookProblem[] = []
  const limits = playbookLimits
  if (!playbook.name.trim() || playbook.name.length > limits.name)
    problems.push({ message: `Name the playbook in up to ${limits.name} characters.` })
  if (
    !Number.isInteger(playbook.dailyLimit) ||
    playbook.dailyLimit < 1 ||
    playbook.dailyLimit > limits.dailyRuns
  )
    problems.push({ message: `Choose a daily limit from 1 to ${limits.dailyRuns}.` })
  const stageTrigger = playbook.trigger === 'deal.created' || playbook.trigger === 'deal.stage_changed'
  if (playbook.stageId && !stageTrigger)
    problems.push({ message: 'Only deal triggers can start from a specific stage.' })
  const missing = (rows: { id: string }[] | undefined, id: string) => !!rows && !rows.some((r) => r.id === id)
  if (playbook.stageId && missing(refs?.stages, playbook.stageId))
    problems.push({ message: 'The starting stage no longer exists.' })
  const nodes = allNodes(playbook)
  if (!nodes.length) problems.push({ message: 'Add at least one step.' })
  if (nodes.length > limits.nodes) problems.push({ message: `Use up to ${limits.nodes} steps.` })
  if (new Set(nodes.map((node) => node.id)).size !== nodes.length)
    problems.push({ message: 'Each step needs a unique ID.' })
  if (maxRunSteps(playbook.steps) > limits.runSteps)
    problems.push({
      message: `One run could take more than ${limits.runSteps} steps. Lower a loop limit or remove steps from the loop.`,
    })

  function check(
    steps: PlaybookNode[],
    depth: number,
    loop: EachNode | undefined,
    seen: Map<string, AiNode>,
  ) {
    // Later siblings can use an earlier answer. Answers inside a loop stay in that loop.
    const known = seen
    for (const node of steps) {
      const add = (message: string) => problems.push({ nodeId: node.id, message })
      if (depth > limits.depth) add(`Nest steps up to ${limits.depth} levels.`)
      const hasDeal = loop ? loop.source === 'contact.deals' : playbook.trigger !== 'contact.created'
      if (node.kind === 'wait') {
        if (loop) add('Move this wait outside the loop.')
        if (!Number.isInteger(node.minutes) || node.minutes < 1 || node.minutes > limits.waitMinutes)
          add('Wait between 1 minute and 90 days.')
      } else if (node.kind === 'action') {
        if (dealActions.includes(node.action) && !hasDeal) add('This action needs a deal.')
        if (!node.target.trim() && !['contact_note', 'deal_note'].includes(node.action))
          add('Finish setting up this action.')
        else if (node.action === 'move_stage' && missing(refs?.stages, node.target))
          add('Choose an existing stage.')
        else if (
          node.action === 'assign_owner' &&
          missing(
            refs?.members.filter((m) => m.active),
            node.target,
          )
        )
          add('Choose an active teammate.')
        else if (node.action === 'create_task') {
          if (missing(refs?.projects, node.target)) add('Choose an existing project.')
          if (
            !node.assigneeId ||
            missing(
              refs?.members.filter((m) => m.active),
              node.assigneeId,
            )
          )
            add('Choose an active teammate for the task.')
          if (!Number.isInteger(node.dueDays) || node.dueDays < 0 || node.dueDays > 365)
            add('Make the task due within 365 days.')
        } else if (node.action === 'set_field' && !isCustom('custom:' + node.target))
          add('Use a custom field name of up to 200 characters.')
        else if (
          ['add_tag', 'remove_tag'].includes(node.action) &&
          (/[,;\r\n]/.test(node.target) || node.target.length > 100)
        )
          add('Use one tag of up to 100 characters, without commas or semicolons.')
        if (usesText(node.action)) {
          if (!node.text.trim() || node.text.length > limits.text)
            add(`Enter text of up to ${limits.text} characters.`)
          const unknown = [...node.text.matchAll(templatePattern)]
            .map(([, key]) => key)
            .filter((key) => !textKeys.has(key))
          if (unknown.length) add('Unknown fields: ' + [...new Set(unknown)].join(', ') + '.')
        }
      } else if (node.kind === 'branch') {
        if (!node.conditions.length || node.conditions.length > limits.conditions)
          add(`Add 1 to ${limits.conditions} conditions.`)
        if (!node.yes.length && !node.no.length) add('Add a step to at least one path.')
        for (const { field, op, value } of node.conditions) {
          const answer = field.startsWith('ai:') ? known.get(field.slice(3)) : undefined
          if (!operatorsFor(field).includes(op)) add('Choose a field and comparison for each condition.')
          else if (field.startsWith('ai:')) {
            if (!answer) add('Use an AI review that comes before this step.')
            else if (!answer.labels.includes(value)) add('Choose one of the AI review’s answers.')
          } else if (field.startsWith('deal.') && !hasDeal) add('This condition needs a deal.')
          else if (field === 'payment.amount' && playbook.trigger !== 'payment.received')
            add('Payment amounts are available only for the payment trigger.')
          else if (takesValue(op) && (!value.trim() || value.length > 256))
            add('Enter a value for each condition.')
          else if (field === 'deal.stage' && missing(refs?.stages, value)) add('Choose an existing stage.')
          else if ((op === 'gte' || op === 'lt') && !(Number(value) >= 0)) add('Use a nonnegative amount.')
          else if (op === 'within' && !(Number.isInteger(Number(value)) && +value >= 0 && +value <= 3_650))
            add('Use a whole number of days up to 3,650.')
        }
        // An answer from one path is missing on the other, which simply makes its condition false.
        check(node.yes, depth + 1, loop, known)
        check(node.no, depth + 1, loop, known)
      } else if (node.kind === 'each') {
        if (loop) add('Move this loop outside the other loop.')
        if (!Number.isInteger(node.limit) || node.limit < 1 || node.limit > limits.items)
          add(`Limit the loop to 1–${limits.items} records.`)
        if (!node.steps.length) add('Add a step to repeat.')
        check(node.steps, depth + 1, node, new Map(known))
      } else {
        if (!node.fields.length) add('Choose at least one field to share.')
        if (
          node.fields.some(
            (field) =>
              !(Object.hasOwn(sharedFields, field) || isCustom(field)) ||
              (node.kind === 'webhook' && field.endsWith('.notes')),
          )
        )
          add('Remove fields that cannot be shared.')
        if (node.fields.length > 20) add('Share up to 20 fields.')
        if (node.kind === 'webhook') {
          if (!node.destinationId) add('Choose an approved destination.')
          else if (
            refs?.destinations &&
            !refs.destinations.some((d) => d.id === node.destinationId && d.ready)
          )
            add('This destination is not approved or its host is no longer allowed.')
        } else {
          if (!node.question.trim() || node.question.length > limits.text)
            add(`Enter a question of up to ${limits.text} characters.`)
          const labels = node.labels.map((label) => label.trim().toLowerCase())
          if (
            labels.length < 2 ||
            labels.length > limits.labels ||
            new Set(labels).size !== labels.length ||
            node.labels.some((label) => !label.trim() || label !== label.trim() || label.length > 40)
          )
            add(`Give the review 2 to ${limits.labels} different answers of up to 40 characters.`)
          known.set(node.id, node)
        }
      }
    }
  }
  check(playbook.steps, 1, undefined, new Map())
  return problems
}

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Rebuilds an untrusted value from known fields. Throws when its structure is wrong. */
export function readPlaybook(value: unknown): Playbook {
  const fail = (): never => {
    throw new Error('The playbook contains invalid fields.')
  }
  const text = (v: unknown, max = 2_000): string => (typeof v === 'string' && v.length <= max ? v : fail())
  const number = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : fail())
  const flag = (v: unknown): boolean => (typeof v === 'boolean' ? v : fail())
  const list = <T>(v: unknown, max: number, item: (v: unknown) => T): T[] =>
    Array.isArray(v) && v.length <= max ? v.map(item) : fail()
  const choice = <T extends string>(v: unknown, options: object): T =>
    typeof v === 'string' && Object.hasOwn(options, v) ? (v as T) : fail()
  const steps = (v: unknown, depth: number): PlaybookNode[] =>
    depth > playbookLimits.depth
      ? Array.isArray(v) && !v.length
        ? []
        : fail()
      : list(v, playbookLimits.nodes, (raw) => {
          if (!object(raw)) return fail()
          const id = text(raw.id, 40)
          if (!/^[\w-]{1,40}$/.test(id)) return fail()
          const kind = choice<NodeKind>(raw.kind, kindLabels)
          switch (kind) {
            case 'wait':
              return { id, kind, minutes: number(raw.minutes) }
            case 'action':
              return {
                id,
                kind,
                action: choice<RecordAction>(raw.action, recordActions),
                target: text(raw.target, 200).trim(),
                text: text(raw.text),
                assigneeId: text(raw.assigneeId, 100),
                dueDays: number(raw.dueDays),
              }
            case 'branch':
              return {
                id,
                kind,
                mode: choice<'all' | 'any'>(raw.mode, { all: 1, any: 1 }),
                conditions: list(raw.conditions, playbookLimits.conditions, (item) =>
                  object(item)
                    ? {
                        field: text(item.field, 210),
                        op: choice<Operator>(item.op, operatorLabels),
                        value: text(item.value, 256).trim(),
                      }
                    : fail(),
                ),
                yes: steps(raw.yes, depth + 1),
                no: steps(raw.no, depth + 1),
              }
            case 'each':
              return {
                id,
                kind,
                source: choice<LoopSource>(raw.source, loopSources),
                openOnly: flag(raw.openOnly),
                limit: number(raw.limit),
                steps: steps(raw.steps, depth + 1),
              }
            case 'ai':
              return {
                id,
                kind,
                provider: choice<AiNode['provider']>(raw.provider, {
                  refuseless: 1,
                  openrouter: 1,
                  cheaperinference: 1,
                }),
                question: text(raw.question),
                labels: list(raw.labels, playbookLimits.labels, (v) => text(v, 40)),
                fields: [...new Set(list(raw.fields, 20, (v) => text(v, 210)))],
                confirm: flag(raw.confirm),
              }
            case 'webhook':
              return {
                id,
                kind,
                destinationId: text(raw.destinationId, 100),
                fields: [...new Set(list(raw.fields, 20, (v) => text(v, 210)))],
                confirm: flag(raw.confirm),
              }
          }
        })
  if (!object(value) || !isWorkflowTrigger(value.trigger)) return fail()
  return {
    name: text(value.name, 200).trim(),
    trigger: value.trigger,
    stageId: text(value.stageId, 100),
    dailyLimit: number(value.dailyLimit),
    steps: steps(value.steps, 1),
  }
}

// ---------------------------------------------------------------- execution

export interface RecordContext {
  contact?: Contact
  deal?: Deal
  amount?: number
}
export interface LoopItem {
  contactId: string
  dealId: string
}
export interface JournalEntry {
  status: 'done' | 'skipped' | 'waiting' | 'approved' | 'sending' | 'uncertain' | 'failed'
  /** yes/no for a branch, the answer for AI, and the frozen item list for a loop. */
  output: string
}
export type Journal = ReadonlyMap<string, JournalEntry>
export interface NextStep {
  key: string
  node: PlaybookNode
  scope: string
  item?: LoopItem
}

/**
 * Finds the first step without a settled journal entry. Branch decisions and
 * loop items are read from the journal, so later record edits can't change a
 * path that has already been taken or repeat work that is already done.
 */
export function nextStep(steps: readonly PlaybookNode[], journal: Journal): NextStep | null {
  function find(list: readonly PlaybookNode[], scope: string, item?: LoopItem): NextStep | null {
    for (const node of list) {
      const key = scope + node.id
      const entry = journal.get(key)
      if (!entry || (entry.status !== 'done' && entry.status !== 'skipped')) return { key, node, scope, item }
      if (entry.status === 'skipped') continue
      if (node.kind === 'branch') {
        const inner = find(entry.output === 'yes' ? node.yes : node.no, scope, item)
        if (inner) return inner
      } else if (node.kind === 'each') {
        const items = JSON.parse(entry.output) as LoopItem[]
        for (const [index, row] of items.slice(0, playbookLimits.items).entries()) {
          const inner = find(node.steps, `${key}[${index}]/`, row)
          if (inner) return inner
        }
      }
    }
    return null
  }
  return find(steps, '')
}

export const tagList = (contact?: Contact) =>
  (contact?.tags ?? '')
    .split(/[,;\n]/)
    .map((tag) => tag.trim())
    .filter(Boolean)

function dayNumber(value: string) {
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(value.trim())
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value.trim())
  const parts = iso ? [+iso[1], +iso[2], +iso[3]] : us ? [+us[3], +us[1], +us[2]] : null
  if (!parts) return null
  const time = Date.UTC(parts[0], parts[1] - 1, parts[2])
  const check = new Date(time)
  return check.getUTCMonth() === parts[1] - 1 && check.getUTCDate() === parts[2] ? time / 86_400_000 : null
}

export function evaluateBranch(
  node: BranchNode,
  context: RecordContext,
  journal: Journal,
  scope: string,
  now: number,
): boolean {
  const { contact, deal, amount } = context
  const test = ({ field, op, value }: Condition): boolean => {
    if (field.startsWith('ai:')) {
      const id = field.slice(3)
      const answer = journal.get(scope + id) ?? journal.get(id)
      if (answer?.status !== 'done') return false
      return (answer.output === value) === (op === 'is')
    }
    if (field === 'deal.value' || field === 'payment.amount') {
      const actual = field === 'deal.value' ? deal?.value : amount
      return actual !== undefined && (op === 'gte' ? actual >= Number(value) : actual < Number(value))
    }
    if (field === 'deal.stage') return !!deal && (deal.stageId === value) === (op === 'is')
    if (!contact) return false
    if (field === 'contact.tag')
      return tagList(contact).some((tag) => tag.toLowerCase() === value.toLowerCase()) === (op === 'has')
    if (field === 'contact.emailConsent') return contact.emailConsent === (op === 'yes')
    if (field === 'contact.smsConsent') return contact.smsConsent === (op === 'yes')
    const custom = field.slice(7)
    const actual = (
      field === 'contact.company'
        ? contact.company
        : contact.customFields && Object.hasOwn(contact.customFields, custom)
          ? contact.customFields[custom]
          : ''
    ).trim()
    if (op === 'blank' || op === 'present') return !actual === (op === 'blank')
    if (op === 'equals') return actual.toLowerCase() === value.toLowerCase()
    if (op === 'contains') return actual.toLowerCase().includes(value.toLowerCase())
    const day = dayNumber(actual)
    if (day === null) return false
    const today = Math.floor(now / 86_400_000)
    return op === 'past' ? day < today : day >= today && day <= today + Number(value)
  }
  return node.mode === 'all' ? node.conditions.every(test) : node.conditions.some(test)
}

export function recordValues(context: RecordContext, stages: Workspace['stages'], fields: readonly string[]) {
  const { contact, deal, amount } = context
  const known: Record<string, string | undefined> = {
    'contact.id': contact?.id,
    'contact.name': contact?.name,
    'contact.firstName': contact?.name.trim().split(/\s+/, 1)[0],
    'contact.company': contact?.company,
    'contact.email': contact?.email,
    'contact.phone': contact?.phone,
    'contact.tags': tagList(contact).join(', '),
    'contact.notes': contact?.notes,
    'deal.id': deal?.id,
    'deal.title': deal?.title,
    'deal.value': deal?.value.toFixed(2),
    'deal.stage': stages.find(({ id }) => id === deal?.stageId)?.name,
    'deal.notes': deal?.notes,
    'payment.amount': amount?.toFixed(2),
  }
  return Object.fromEntries(
    fields.map((field) => {
      const custom = field.slice(7)
      const value = Object.hasOwn(known, field)
        ? known[field]
        : contact?.customFields && Object.hasOwn(contact.customFields, custom)
          ? contact.customFields[custom]
          : ''
      return [field, (value ?? '').slice(0, 4_000)]
    }),
  )
}

export interface ActionResult {
  detail: string
  contact?: Contact
  deal?: Deal
  task?: Task
  /** The step was not applicable to this record and can be passed over. */
  skipped?: boolean
  /** The step can't continue until someone changes the setup. */
  problem?: string
}

/** Works out a record change without writing it. Preview and live runs share this function. */
export function applyRecordAction(
  node: ActionNode,
  context: RecordContext,
  refs: Pick<Workspace, 'stages' | 'members' | 'projects'>,
  now: number,
  taskId: string,
): ActionResult {
  const { contact, deal } = context
  const text = () => {
    const values = recordValues(context, refs.stages, [...textKeys])
    return node.text.replace(templatePattern, (_, key: string) => values[key] ?? '').trim()
  }
  const skip = (detail: string) => ({ detail, skipped: true })
  const note = (before: string, added: string) => (before.trim() ? before.trimEnd() + '\n' + added : added)
  const updatedAt = new Date(now).toISOString()
  if (dealActions.includes(node.action)) {
    if (!deal) return skip('No deal is linked to this record.')
    if (node.action === 'move_stage') {
      const stage = refs.stages.find(({ id }) => id === node.target)
      if (!stage) return { detail: '', problem: 'The selected stage no longer exists.' }
      if (deal.stageId === stage.id) return { detail: `${deal.title} is already in ${stage.name}.` }
      return {
        detail: `Moved ${deal.title} to ${stage.name}.`,
        deal: { ...deal, stageId: stage.id, updatedAt },
      }
    }
    if (node.action === 'assign_owner') {
      const owner = refs.members.find((member) => member.id === node.target && member.active)
      if (!owner) return { detail: '', problem: 'The selected teammate is not active.' }
      if (deal.ownerId === owner.id) return { detail: `${owner.name} already owns ${deal.title}.` }
      return {
        detail: `Assigned ${deal.title} to ${owner.name}.`,
        deal: { ...deal, ownerId: owner.id, updatedAt },
      }
    }
    const notes = note(deal.notes, text())
    if (notes.length > 50_000) return { detail: '', problem: 'The deal notes are full.' }
    return { detail: `Added a note to ${deal.title}.`, deal: { ...deal, notes, updatedAt } }
  }
  if (node.action === 'create_task') {
    const project = refs.projects.find(({ id }) => id === node.target)
    const assignee = refs.members.find((member) => member.id === node.assigneeId && member.active)
    if (!project) return { detail: '', problem: 'The selected project no longer exists.' }
    if (!assignee) return { detail: '', problem: 'The task’s assignee is not active.' }
    const title = text().replace(/\s+/g, ' ').slice(0, 500)
    if (!title) return skip('The task title was empty for this record.')
    const due = new Date(now + node.dueDays * 86_400_000).toISOString().slice(0, 10)
    return {
      detail: `Created “${title}” in ${project.name} for ${assignee.name}, due ${due}.`,
      task: {
        id: taskId,
        title,
        projectId: project.id,
        assigneeId: assignee.id,
        due,
        done: false,
        milestone: false,
      },
    }
  }
  if (!contact) return skip('No contact is linked to this record.')
  if (node.action === 'contact_note') {
    const notes = note(contact.notes, text())
    if (notes.length > 50_000) return { detail: '', problem: 'The contact notes are full.' }
    return { detail: `Added a note to ${contact.name}.`, contact: { ...contact, notes } }
  }
  if (node.action === 'set_field') {
    const value = text()
    const customFields = { ...contact.customFields }
    if (Object.hasOwn(customFields, node.target) && customFields[node.target] === value)
      return { detail: `${node.target} is already set.` }
    if (!Object.hasOwn(customFields, node.target) && Object.keys(customFields).length >= 200)
      return { detail: '', problem: 'The contact already has 200 custom fields.' }
    customFields[node.target] = value
    return { detail: `Set ${node.target} to “${value.slice(0, 80)}”.`, contact: { ...contact, customFields } }
  }
  const tags = tagList(contact)
  const present = tags.some((tag) => tag.toLowerCase() === node.target.toLowerCase())
  if (node.action === 'add_tag')
    return present
      ? { detail: `${contact.name} already has “${node.target}”.` }
      : {
          detail: `Tagged ${contact.name} “${node.target}”.`,
          contact: { ...contact, tags: [...tags, node.target].join(', ') },
        }
  return present
    ? {
        detail: `Removed “${node.target}” from ${contact.name}.`,
        contact: {
          ...contact,
          tags: tags.filter((tag) => tag.toLowerCase() !== node.target.toLowerCase()).join(', '),
        },
      }
    : { detail: `${contact.name} does not have “${node.target}”.` }
}

export interface TraceEntry {
  key: string
  nodeId: string
  kind: NodeKind
  status: 'done' | 'skipped' | 'held' | 'problem'
  detail: string
  /** Minutes after the trigger, assuming holds are confirmed right away. */
  at: number
  payload?: Record<string, string>
}

/** Finds loop records in loaded data. The worker queries the database for the same records. */
export function localItems(
  node: EachNode,
  { contact, amount }: RecordContext,
  data: Pick<Workspace, 'contacts' | 'deals' | 'stages'>,
): RecordContext[] {
  if (!contact) return []
  if (node.source === 'contact.deals') {
    const open = new Set(data.stages.filter((stage) => stage.outcome === 'open').map((stage) => stage.id))
    return data.deals
      .filter((deal) => deal.contactId === contact.id && (!node.openOnly || open.has(deal.stageId)))
      .map((deal) => ({ contact, deal, amount }))
  }
  const company = contact.company.trim().toLowerCase()
  if (!company) return []
  return data.contacts
    .filter((row) => row.id !== contact.id && row.company.trim().toLowerCase() === company)
    .map((row) => ({ contact: row, amount }))
}

export interface PreviewSources {
  refs: Pick<Workspace, 'stages' | 'members' | 'projects'>
  context: RecordContext
  /** Example answers by AI step. The first answer is used when one is missing. */
  answers?: Record<string, string>
  loadItems: (node: EachNode, context: RecordContext) => Promise<RecordContext[]> | RecordContext[]
}

/** Runs the real walker on copies of the records. Nothing is written, sent or shared with an AI model. */
export async function previewPlaybook(playbook: Playbook, sources: PreviewSources, now = Date.now()) {
  const journal = new Map<string, JournalEntry>()
  const contacts = new Map<string, Contact>()
  const deals = new Map<string, Deal>()
  const trace: TraceEntry[] = []
  const base = sources.context
  const remember = ({ contact, deal }: RecordContext) => {
    if (contact && !contacts.has(contact.id)) contacts.set(contact.id, contact)
    if (deal && !deals.has(deal.id)) deals.set(deal.id, deal)
  }
  remember(base)
  let at = 0
  for (let count = 0; count < playbookLimits.runSteps; count++) {
    const step = nextStep(playbook.steps, journal)
    if (!step) break
    const { node, key, scope, item } = step
    const context: RecordContext = {
      contact: contacts.get(item ? item.contactId : (base.contact?.id ?? '')),
      deal: deals.get(item ? item.dealId : (base.deal?.id ?? '')),
      amount: base.amount,
    }
    const add = (status: TraceEntry['status'], detail: string, payload?: Record<string, string>) =>
      trace.push({ key, nodeId: node.id, kind: node.kind, status, detail, at, ...(payload && { payload }) })
    let output = ''
    if (node.kind === 'wait') {
      at += node.minutes
      add('done', 'Continues after the wait.')
    } else if (node.kind === 'branch') {
      output = evaluateBranch(node, context, journal, scope, now + at * 60_000) ? 'yes' : 'no'
      add('done', output === 'yes' ? 'Conditions match.' : 'Conditions do not match.')
    } else if (node.kind === 'each') {
      const rows = (await sources.loadItems(node, context)).slice(0, node.limit)
      rows.forEach(remember)
      output = JSON.stringify(
        rows.map((row) => ({ contactId: row.contact?.id ?? '', dealId: row.deal?.id ?? '' })),
      )
      add('done', `Repeats for ${rows.length} ${rows.length === 1 ? 'record' : 'records'}.`)
    } else if (node.kind === 'ai') {
      const chosen = sources.answers?.[node.id]
      output = chosen && node.labels.includes(chosen) ? chosen : node.labels[0]
      add(
        node.confirm ? 'held' : 'done',
        `Example answer: ${output}.${node.confirm ? ' A person confirms the real answer.' : ''}`,
        recordValues(context, sources.refs.stages, node.fields),
      )
    } else if (node.kind === 'webhook') {
      add(
        node.confirm ? 'held' : 'done',
        node.confirm ? 'Waits for approval, then sends these fields.' : 'Sends these fields.',
        recordValues(context, sources.refs.stages, node.fields),
      )
    } else {
      const result = applyRecordAction(node, context, sources.refs, now + at * 60_000, 'preview')
      if (result.problem) {
        add('problem', result.problem)
        break
      }
      if (result.contact) contacts.set(result.contact.id, result.contact)
      if (result.deal) deals.set(result.deal.id, result.deal)
      add(result.skipped ? 'skipped' : 'done', result.detail)
    }
    journal.set(key, { status: 'done', output })
  }
  return trace
}

// ----------------------------------------------------------------- editing

export type Lane = 'yes' | 'no' | 'steps'

function mapLists(
  steps: PlaybookNode[],
  edit: (list: PlaybookNode[], parentId: string, lane: Lane) => PlaybookNode[],
  parentId = '',
  lane: Lane = 'steps',
): PlaybookNode[] {
  return edit(steps, parentId, lane).map((node) => {
    if (node.kind === 'branch')
      return {
        ...node,
        yes: mapLists(node.yes, edit, node.id, 'yes'),
        no: mapLists(node.no, edit, node.id, 'no'),
      }
    if (node.kind === 'each') return { ...node, steps: mapLists(node.steps, edit, node.id, 'steps') }
    return node
  })
}

export function insertNode(
  steps: PlaybookNode[],
  parentId: string,
  lane: Lane,
  index: number,
  node: PlaybookNode,
) {
  return mapLists(steps, (list, parent, side) =>
    parent === parentId && side === lane ? [...list.slice(0, index), node, ...list.slice(index)] : list,
  )
}
export function patchNode(steps: PlaybookNode[], id: string, patch: Partial<PlaybookNode>) {
  return mapLists(steps, (list) =>
    list.map((node) => (node.id === id ? ({ ...node, ...patch } as PlaybookNode) : node)),
  )
}
export function removeNode(steps: PlaybookNode[], id: string) {
  return mapLists(steps, (list) => list.filter((node) => node.id !== id))
}
export function shiftNode(steps: PlaybookNode[], id: string, by: -1 | 1) {
  return mapLists(steps, (list) => {
    const from = list.findIndex((node) => node.id === id)
    const to = from + by
    if (from < 0 || to < 0 || to >= list.length) return list
    const next = [...list]
    next.splice(to, 0, ...next.splice(from, 1))
    return next
  })
}

export type PlaybookStatus = 'draft' | 'active' | 'paused'
export interface SavedPlaybook {
  id: string
  revision: string
  status: PlaybookStatus
  notice: string
  playbook: Playbook
  owner: string
  open: number
  waiting: number
}
export type RunStatus = 'queued' | 'running' | 'waiting' | 'attention' | 'done' | 'cancelled'
export interface RunSummary {
  id: string
  playbookId: string
  name: string
  status: RunStatus
  record: string
  notice: string
  dueAt: number
  updatedAt: number
}
export interface RunStep {
  key: string
  kind: NodeKind
  title: string
  status: JournalEntry['status']
  detail: string
  updatedAt: number
  /** Only for a step that needs a decision. */
  labels?: string[]
  payload?: string
  destination?: string
}
export interface Destination {
  id: string
  name: string
  host: string
  enabled: boolean
  ready: boolean
}
export interface PlaybookOverview {
  playbooks: SavedPlaybook[]
  runs: RunSummary[]
  destinations: Destination[]
  allowedHosts: string[]
  ai: Record<AiNode['provider'], boolean>
  delivery: boolean
  canStoreSecrets: boolean
}
