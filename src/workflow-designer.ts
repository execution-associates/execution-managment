import type { Contact, Rule } from './model'
import { channelProviders, validateWorkflowDraft } from './workflow-template'
import { flowGroupOf, matchesStage } from './workflow-conditions'
export { flowGroupOf }

// The visual builder stores nothing of its own. A flow is a group of ordinary
// workflow rules: the group lives in the rule ID, the flow and branch labels
// in the rule name, the branch condition in the stage and minimum filters, and
// the sequence in each rule's delay from the trigger.

export const providerLabels: Record<Rule['provider'], string> = {
  cloudflare: 'Cloudflare Email',
  gmail: 'Gmail',
  resend: 'Resend',
  twilio: 'Twilio',
  textlink: 'TextLink',
  slack: 'Slack',
  mattermost: 'Mattermost',
}

export const channelLabels: Record<Rule['channel'], string> = {
  email: 'Email',
  sms: 'SMS',
  chat: 'Team chat',
}

export const starterMessages: Record<Rule['trigger'], { subject: string; body: string }> = {
  'deal.created': {
    subject: 'Next steps for {{deal.title}}',
    body: 'Hi {{contact.firstName}}, we’re getting started on {{deal.title}} and will be in touch with next steps.',
  },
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

export const chatStarterMessages: Record<Rule['trigger'], string> = {
  'deal.created': 'Deal {{deal.id}} was created in {{deal.stage}}.',
  'deal.stage_changed': 'Deal {{deal.id}} entered {{deal.stage}}.',
  'contact.created': 'A new contact was created in the CRM.',
  'payment.received': 'Received {{payment.amount}} USD for deal {{deal.id}}.',
  'project.created': 'Project {{project.id}} was created.',
}

export const exampleContact: Contact = {
  id: 'example',
  name: 'Taylor Morgan',
  company: 'Northline Studio',
  email: 'taylor@example.com',
  phone: '+14155550135',
  smsConsent: true,
  emailConsent: true,
  notes: '',
}

export const flowLimits = { branches: 6, steps: 10, name: 50, label: 40, delay: 525_600 }

const separator = ' › '

export interface FlowStep {
  /** Also the ID of the rule this step compiles to. */
  id: string
  channel: Rule['channel']
  provider: Rule['provider']
  subject: string
  body: string
  /** Minutes after the previous step, or after the trigger for the first step. */
  waitMinutes: number
  replyMode?: Rule['replyMode']
  replyMemberId?: string
  enabled: boolean
}

export interface FlowBranch {
  id: string
  label: string
  stageId: string
  excludeStage?: boolean
  otherwise?: boolean
  minimumAmount?: number
  steps: FlowStep[]
}

export interface Flow {
  groupId: string
  name: string
  trigger: Rule['trigger']
  branches: FlowBranch[]
}

export interface FlowProblem {
  branchId?: string
  stepId?: string
  message: string
}

export interface FlowScenario {
  stageId?: string
  dealValue?: number
  amount?: number
}

function hex() {
  return crypto.randomUUID().replaceAll('-', '').slice(0, 12)
}

function cleanLabel(value: string) {
  return value.replaceAll('›', ' ').replace(/\s+/g, ' ').trim()
}

export function flowHasFilters(trigger: Rule['trigger']) {
  return trigger !== 'contact.created'
}

export function newStep(flow: Pick<Flow, 'groupId' | 'trigger'>, channel: Rule['channel']): FlowStep {
  return {
    id: `flow_${flow.groupId}_${hex()}`,
    channel,
    provider: channelProviders[channel][0],
    subject: channel === 'email' ? starterMessages[flow.trigger].subject : '',
    body: channel === 'chat' ? chatStarterMessages[flow.trigger] : starterMessages[flow.trigger].body,
    waitMinutes: 0,
    enabled: false,
  }
}

export function newBranch(label: string): FlowBranch {
  return { id: hex(), label, stageId: '', steps: [] }
}

export function newFlow(trigger: Rule['trigger'] = 'deal.stage_changed'): Flow {
  return { groupId: hex(), name: '', trigger, branches: [newBranch('Main path')] }
}

/** A copy that saves as new, paused rules and leaves the original untouched. */
export function duplicateFlow(flow: Flow): Flow {
  const groupId = hex()
  return {
    ...flow,
    groupId,
    name: `${flow.name} copy`.slice(0, flowLimits.name),
    branches: flow.branches.map((branch) => ({
      ...branch,
      id: hex(),
      steps: branch.steps.map((step) => ({ ...step, id: `flow_${groupId}_${hex()}`, enabled: false })),
    })),
  }
}

/**
 * Turns a flow into independent rules. Each step becomes one rule that carries
 * its branch's filters and its cumulative delay from the trigger. A rule that
 * already exists keeps its enabled state; every new rule is saved paused.
 */
export function compileFlow(flow: Flow, current: readonly Rule[] = []): Rule[] {
  const enabled = new Map(current.map((rule) => [rule.id, rule.enabled]))
  const filters = flowHasFilters(flow.trigger)
  return flow.branches.flatMap((branch) => {
    let delayMinutes = 0
    return branch.steps.map((step, index) => {
      delayMinutes += step.waitMinutes
      const rule: Rule = {
        id: step.id,
        name: [
          cleanLabel(flow.name),
          cleanLabel(branch.label),
          `Step ${index + 1} · ${channelLabels[step.channel]}`,
        ].join(separator),
        trigger: flow.trigger,
        stageId: filters ? branch.stageId : '',
        channel: step.channel,
        provider: step.provider,
        subject: step.channel === 'email' ? step.subject.trim() : '',
        body: step.body.trim(),
        delayMinutes,
        enabled: enabled.get(step.id) ?? false,
      }
      if (filters && branch.minimumAmount !== undefined) rule.minimumAmount = branch.minimumAmount
      if (filters && branch.excludeStage) rule.excludeStage = true
      if (filters && branch.otherwise) rule.otherwise = true
      if (step.replyMode) {
        rule.replyMode = step.replyMode
        rule.replyMemberId = step.replyMemberId
      }
      return rule
    })
  })
}

/** Rebuilds the flows saved by the builder from the workspace rules. */
export function flowsFromRules(rules: readonly Rule[]): Flow[] {
  const groups = new Map<string, Rule[]>()
  for (const rule of rules) {
    const groupId = flowGroupOf(rule.id)
    if (!groupId) continue
    const members = groups.get(groupId)
    // A step moved to another trigger in the rule editor is a standalone rule again.
    if (!members) groups.set(groupId, [rule])
    else if (members[0].trigger === rule.trigger) members.push(rule)
  }
  return [...groups].map(([groupId, members]) => {
    const branches = new Map<string, { branch: FlowBranch; delays: number[] }>()
    for (const rule of members) {
      const parts = rule.name.split(separator)
      const label = parts.length >= 3 ? parts[1] : ''
      const key = JSON.stringify([
        rule.stageId,
        !!rule.excludeStage,
        !!rule.otherwise,
        rule.minimumAmount ?? null,
        label,
      ])
      let entry = branches.get(key)
      if (!entry) {
        const branch = newBranch(label || `Branch ${branches.size + 1}`)
        branch.stageId = rule.stageId
        if (rule.excludeStage) branch.excludeStage = true
        if (rule.otherwise) branch.otherwise = true
        if (rule.minimumAmount !== undefined) branch.minimumAmount = rule.minimumAmount
        entry = { branch, delays: [] }
        branches.set(key, entry)
      }
      entry.branch.steps.push({
        id: rule.id,
        channel: rule.channel,
        provider: rule.provider,
        subject: rule.subject,
        body: rule.body,
        waitMinutes: 0,
        enabled: rule.enabled,
        ...(rule.replyMode && { replyMode: rule.replyMode, replyMemberId: rule.replyMemberId }),
      })
      entry.delays.push(
        Number.isFinite(rule.delayMinutes)
          ? Math.min(flowLimits.delay, Math.max(0, Math.floor(rule.delayMinutes)))
          : 0,
      )
    }
    return {
      groupId,
      name: members[0].name.split(separator)[0],
      trigger: members[0].trigger,
      branches: [...branches.values()].map(({ branch, delays }) => {
        const order = branch.steps.map((_, index) => index).sort((a, b) => delays[a] - delays[b] || a - b)
        let previous = 0
        return {
          ...branch,
          steps: order.map((index) => {
            const step = { ...branch.steps[index], waitMinutes: delays[index] - previous }
            previous = delays[index]
            return step
          }),
        }
      }),
    }
  })
}

export function flowRuleIds(flow: Flow) {
  return flow.branches.flatMap((branch) => branch.steps.map((step) => step.id))
}

/**
 * Replaces the rules a flow was loaded from with its current steps. Rules that
 * belong to other flows or to the rule editor keep their position.
 */
export function applyFlow(rules: readonly Rule[], flow: Flow, loadedIds: readonly string[]): Rule[] {
  const compiled = compileFlow(flow, rules)
  const replaced = new Set([...loadedIds, ...compiled.map((rule) => rule.id)])
  const first = rules.findIndex((rule) => replaced.has(rule.id))
  const kept = rules.filter((rule) => !replaced.has(rule.id))
  const at = first < 0 ? kept.length : first
  return [...kept.slice(0, at), ...compiled, ...kept.slice(at)]
}

export function flowProblems(flow: Flow): FlowProblem[] {
  const problems: FlowProblem[] = []
  const name = cleanLabel(flow.name)
  if (!name || name.length > flowLimits.name)
    problems.push({ message: `Name the flow in up to ${flowLimits.name} characters.` })
  if (!flow.branches.length) problems.push({ message: 'Add a branch.' })
  if (flow.branches.length > flowLimits.branches)
    problems.push({ message: `A flow can have up to ${flowLimits.branches} branches.` })
  const fallbacks = flow.branches.filter((branch) => branch.otherwise)
  if (fallbacks.length > 1) problems.push({ message: 'Use only one Otherwise branch per flow.' })
  if (
    fallbacks.length &&
    (fallbacks.length === flow.branches.length ||
      flow.branches.some(
        (branch) => !branch.otherwise && !branch.stageId && branch.minimumAmount === undefined,
      ))
  )
    problems.push({
      message: 'Otherwise needs at least one other branch, with a filter on each other branch.',
    })
  const rules = new Map(compileFlow(flow).map((rule) => [rule.id, rule]))
  for (const branch of flow.branches) {
    const branchId = branch.id
    const label = cleanLabel(branch.label)
    if (!label || label.length > flowLimits.label)
      problems.push({ branchId, message: `Label the branch in up to ${flowLimits.label} characters.` })
    if (
      branch.minimumAmount !== undefined &&
      !(Number.isFinite(branch.minimumAmount) && branch.minimumAmount >= 0)
    )
      problems.push({ branchId, message: 'Use a nonnegative minimum amount.' })
    if (!branch.steps.length) problems.push({ branchId, message: 'Add a step to this branch.' })
    if (branch.steps.length > flowLimits.steps)
      problems.push({ branchId, message: `A branch can have up to ${flowLimits.steps} steps.` })
    for (const step of branch.steps) {
      const stepId = step.id
      const rule = rules.get(stepId)
      if (!Number.isInteger(step.waitMinutes) || step.waitMinutes < 0)
        problems.push({ branchId, stepId, message: 'Use a whole-number wait of zero or more.' })
      else if (rule && rule.delayMinutes > flowLimits.delay)
        problems.push({ branchId, stepId, message: 'This step lands more than 365 days after the trigger.' })
      else {
        const reason = rule && validateWorkflowDraft(rule)
        if (reason) problems.push({ branchId, stepId, message: reason })
      }
    }
  }
  return problems
}

function stagesCanCoincide(flow: Flow, a: FlowBranch, b: FlowBranch) {
  if (a.otherwise || b.otherwise) return false
  if (!flowHasFilters(flow.trigger) || !a.stageId || !b.stageId || (a.excludeStage && b.excludeStage))
    return true
  return a.excludeStage || b.excludeStage ? a.stageId !== b.stageId : a.stageId === b.stageId
}

/** The other branches that one event can start together with this one. */
export function coincidingBranches(flow: Flow, branchId: string): FlowBranch[] {
  const branch = flow.branches.find(({ id }) => id === branchId)
  if (!branch) return []
  return flow.branches.filter((other) => other.id !== branchId && stagesCanCoincide(flow, branch, other))
}

/** Which branches an example event starts, using the same filters as delivery. */
export function evaluateBranches(flow: Flow, scenario: FlowScenario) {
  const payment = flow.trigger === 'payment.received'
  function evaluate(branch: FlowBranch) {
    if (!flowHasFilters(flow.trigger))
      return { branchId: branch.id, runs: true, reason: 'Runs for every new contact.' }
    if (!matchesStage(branch, scenario.stageId))
      return {
        branchId: branch.id,
        runs: false,
        reason: branch.excludeStage
          ? 'The stage is missing or excluded.'
          : 'The event is in a different stage.',
      }
    if (branch.minimumAmount !== undefined) {
      const amount = payment ? scenario.amount : scenario.dealValue
      if (amount === undefined || amount < branch.minimumAmount)
        return {
          branchId: branch.id,
          runs: false,
          reason: payment ? 'The payment is below the minimum.' : 'The deal value is below the minimum.',
        }
    }
    return { branchId: branch.id, runs: true, reason: 'The stage and amount match.' }
  }
  const regular = flow.branches.filter((branch) => !branch.otherwise)
  const fallback = regular.length > 0 && !regular.some((branch) => evaluate(branch).runs)
  return flow.branches.map((branch) => {
    if (!branch.otherwise) return evaluate(branch)
    return {
      branchId: branch.id,
      runs: fallback,
      reason: fallback ? 'No other branch matches.' : 'Another branch matches or no filters are defined.',
    }
  })
}

export function insertStep(flow: Flow, branchId: string, index: number, step: FlowStep): Flow {
  return {
    ...flow,
    branches: flow.branches.map((branch) =>
      branch.id === branchId
        ? { ...branch, steps: [...branch.steps.slice(0, index), step, ...branch.steps.slice(index)] }
        : branch,
    ),
  }
}

/** Moves a step to a position in any branch. The step keeps its own wait. */
export function moveStep(flow: Flow, stepId: string, branchId: string, index: number): Flow {
  const source = flow.branches.find((branch) => branch.steps.some(({ id }) => id === stepId))
  const step = source?.steps.find(({ id }) => id === stepId)
  if (!source || !step || !flow.branches.some(({ id }) => id === branchId)) return flow
  const from = source.steps.indexOf(step)
  const target = source.id === branchId && from < index ? index - 1 : index
  const removed = {
    ...flow,
    branches: flow.branches.map((branch) =>
      branch === source ? { ...branch, steps: branch.steps.filter(({ id }) => id !== stepId) } : branch,
    ),
  }
  return insertStep(removed, branchId, Math.max(0, target), step)
}

export function updateStep(flow: Flow, stepId: string, patch: Partial<FlowStep>): Flow {
  return {
    ...flow,
    branches: flow.branches.map((branch) => ({
      ...branch,
      steps: branch.steps.map((step) => (step.id === stepId ? { ...step, ...patch } : step)),
    })),
  }
}

export function removeStep(flow: Flow, stepId: string): Flow {
  return {
    ...flow,
    branches: flow.branches.map((branch) => ({
      ...branch,
      steps: branch.steps.filter(({ id }) => id !== stepId),
    })),
  }
}

export function formatDuration(minutes: number) {
  if (!Number.isFinite(minutes) || minutes <= 0) return '0 min'
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  const rest = Math.round(minutes % 60)
  return [days && `${days} d`, hours && `${hours} h`, rest && `${rest} min`].filter(Boolean).join(' ')
}
