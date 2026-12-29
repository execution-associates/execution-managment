import { videoHref } from '../src/video-link'
import { agentKeys, canToggleDraft } from '../src/agent-permissions'
import { assignRole, eligible, personalTools, roleNames } from '../src/mcp-policy'
import { flowGroupOf, workflowConditionProblem } from '../src/workflow-conditions'
import type { Member, Section, Workspace } from '../src/model'
import {
  isChatWorkflowProvider,
  validateWorkflowDraft,
  validatesMinimumAmount,
  workflowTriggers,
} from '../src/workflow-template'
import { HttpError, isObject } from './http'
import { planProblem } from '../src/project-health'

export const adminId = 'administrator'
export const sections = [
  'Overview',
  'Pipeline',
  'Contacts',
  'Projects',
  'Inbox',
  'Calendar',
  'Social',
  'Files',
  'Workflows',
  'Payments',
  'Team',
  'Settings',
] as const satisfies readonly Section[]

export function canAccess(member: Member, section: Section) {
  return (
    member.active &&
    (member.role === 'admin' ||
      section === 'Overview' ||
      (section !== 'Team' && section !== 'Settings' && member.access.includes(section)))
  )
}

const text = (value: unknown) => typeof value === 'string' && value.length <= 50_000
const identifier = (value: unknown) => typeof value === 'string' && /^[\w.-]{1,100}$/.test(value)
const bool = (value: unknown) => typeof value === 'boolean'
const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0
const option =
  (...choices: readonly string[]) =>
  (value: unknown) =>
    typeof value === 'string' && choices.includes(value)
const list = (item: Check) => (value: unknown) =>
  Array.isArray(value) && value.length <= 10_000 && value.every(item)
const optional = (item: Check) => (value: unknown) => value === undefined || item(value)

type Check = (value: unknown) => boolean
function shape(fields: Record<string, Check>): Check {
  return (value) =>
    isObject(value) &&
    Object.keys(value).every((key) => Object.hasOwn(fields, key)) &&
    Object.entries(fields).every(([key, check]) => check(value[key]))
}

const collections = {
  members: shape({
    customRoleId: optional(identifier),
    id: identifier,
    name: text,
    email: text,
    role: option('admin', 'manager', 'member'),
    access: list(option(...sections)),
    agentAccess: optional(list(option(...agentKeys))),
    quotaGB: number,
    active: bool,
  }),
  contacts: shape({
    tags: optional(text),
    customFields: optional(
      (value) =>
        isObject(value) &&
        Object.keys(value).length <= 200 &&
        Object.entries(value).every(
          ([k, v]) => k.length <= 200 && !['__proto__', 'prototype', 'constructor'].includes(k) && text(v),
        ),
    ),
    id: identifier,
    name: text,
    company: text,
    email: text,
    phone: text,
    smsConsent: bool,
    emailConsent: bool,
    notes: text,
  }),
  pipelines: shape({ id: identifier, name: text }),
  stages: shape({
    id: identifier,
    name: text,
    pipelineId: text,
    color: text,
    outcome: option('open', 'won', 'lost'),
  }),
  deals: shape({
    id: identifier,
    title: text,
    contactId: text,
    stageId: text,
    value: number,
    ownerId: text,
    updatedAt: text,
    notes: text,
  }),
  projects: shape({ id: identifier, name: text, dealId: text, ownerId: text, due: text, description: text }),
  tasks: shape({
    id: identifier,
    title: text,
    projectId: text,
    assigneeId: text,
    due: text,
    done: bool,
    milestone: bool,
    dependsOn: optional(list(identifier)),
    blocker: optional(
      shape({
        ownerId: identifier,
        reason: (value) => typeof value === 'string' && !!value.trim() && value.length <= 500,
      }),
    ),
    waitingOnTeam: optional((value) => value === true),
    blockingTeam: optional((value) => value === true),
  }),
  events: shape({
    meetingUrl: optional((s) => typeof s === 'string' && (!s || !!videoHref(s))),
    id: identifier,
    title: text,
    start: text,
    end: text,
    memberId: identifier,
    shared: bool,
    notes: text,
  }),
  posts: shape({
    id: identifier,
    text,
    platform: option('LinkedIn', 'Instagram', 'Facebook', 'TikTok', 'X', 'Google Business Profile'),
    scheduledAt: text,
    status: option('draft', 'scheduled', 'publishing', 'published', 'failed', 'review'),
    fileId: text,
    provider: optional(
      option('zernio', 'composio', 'adaptlypost', 'robinreach', 'facebook', 'instagram', 'linkedin', 'x'),
    ),
    accountId: optional(identifier),
    mediaUrl: optional(text),
    mediaApproved: optional(bool),
    tiktok: optional(
      shape({
        privacyLevel: text,
        allowComment: bool,
        allowDuet: bool,
        allowStitch: bool,
        contentPreviewConfirmed: bool,
        expressConsentGiven: bool,
        acceptProviderDefaults: optional(bool),
        commercialContentType: option('none', 'brand_organic', 'brand_content'),
        videoMadeWithAi: bool,
      }),
    ),
    url: optional(text),
    error: optional(text),
  }),
  files: shape({
    id: identifier,
    name: text,
    size: number,
    type: text,
    ownerId: identifier,
    shared: bool,
    createdAt: text,
  }),
  messages: shape({
    id: identifier,
    memberId: identifier,
    from: text,
    to: text,
    subject: text,
    body: text,
    createdAt: text,
    read: bool,
    fileIds: list(identifier),
    direction: optional(option('sent')),
  }),
  rules: shape({
    draftedBy: optional(identifier),
    excludeStage: optional(bool),
    otherwise: optional(bool),
    replyMode: optional(option('on-reply', 'unless-reply')),
    replyMemberId: optional(identifier),
    id: identifier,
    name: text,
    trigger: option(...Object.keys(workflowTriggers)),
    stageId: text,
    minimumAmount: optional(number),
    channel: option('email', 'sms', 'chat'),
    provider: option('cloudflare', 'twilio', 'textlink', 'resend', 'gmail', 'slack', 'mattermost'),
    subject: text,
    body: text,
    delayMinutes: number,
    enabled: bool,
  }),
  payments: shape({
    id: identifier,
    dealId: text,
    contactId: optional(identifier),
    amount: number,
    status: option('pending', 'paid', 'failed'),
    url: text,
    createdAt: text,
  }),
}

type Collection = keyof typeof collections
type Row = Workspace[Collection][number]
const collectionKeys = Object.keys(collections) as Collection[]
const workspaceShape = shape({
  customRoles: optional(
    list(
      shape({
        id: identifier,
        name: text,
        base: option('member', 'manager'),
        access: list(option(...sections)),
        agentAccess: list(option(...agentKeys)),
        tools: list(option(...personalTools)),
      }),
    ),
  ),
  company: text,
  setupComplete: bool,
  proposal: optional(shape({ company: text, pipeline: text, stages: list(text), questions: list(text) })),
  ...Object.fromEntries(collectionKeys.map((key) => [key, list(collections[key])])),
})

export function validateWorkspace(value: unknown): Workspace {
  if (!workspaceShape(value)) throw new HttpError(400, 'The workspace contains invalid fields.')
  const workspace = value as Workspace
  const roles = workspace.customRoles ?? []
  if (roles.length > 100 || new Set(roles.map((r) => r.id)).size !== roles.length)
    throw new HttpError(400, 'Use up to 100 roles with unique IDs.')
  const names = new Set(Object.values(roleNames).map((n) => n.toLowerCase()))
  for (const r of roles) {
    const name = r.name.trim().replace(/\s+/g, ' ').toLowerCase()
    if (!name || r.name.length > 60 || names.has(name) || Object.hasOwn(roleNames, r.id))
      throw new HttpError(400, 'Give each role a unique name of up to 60 characters.')
    names.add(name)
    const subject = { role: r.base, access: r.access, active: true }
    if (
      !r.access.includes('Overview') ||
      r.access.some((s) => s === 'Team' || s === 'Settings') ||
      [r.access, r.agentAccess, r.tools].some((a) => new Set<string>(a).size !== a.length) ||
      r.tools.some((k) => !eligible(subject, k)) ||
      (r.agentAccess.includes('activate') &&
        (r.base !== 'member' || !r.agentAccess.includes('email') || !r.access.includes('Workflows')))
    )
      throw new HttpError(400, 'Choose tools and actions compatible with this role and its modules.')
  }
  for (const key of collectionKeys) {
    const ids = new Set(workspace[key].map((row) => row.id))
    if (ids.size !== workspace[key].length) throw new HttpError(400, `Duplicate ${key} IDs are unavailable.`)
  }
  for (const rule of workspace.rules) {
    const problem = workflowConditionProblem(rule)
    if (problem) throw new HttpError(400, problem)
    if (!validatesMinimumAmount(rule.trigger, rule.minimumAmount))
      throw new HttpError(400, 'This trigger does not support a minimum amount.')
    if (rule.channel === 'chat') {
      const reason = validateWorkflowDraft(rule)
      if (reason) throw new HttpError(400, reason)
    } else if (isChatWorkflowProvider(rule.provider)) {
      throw new HttpError(400, 'Chat providers require the team chat workflow channel.')
    }
  }
  return workspace
}

export function validateMembers(workspace: Workspace) {
  const admin = workspace.members.find((member) => member.id === adminId)
  if (!admin?.active || admin.role !== 'admin')
    throw new HttpError(400, 'The bootstrap administrator must stay active.')
  const emails = new Set<string>()
  for (const member of workspace.members) {
    const email = member.email.trim().toLowerCase()
    if (!member.name.trim() || (member.id !== adminId && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
      throw new HttpError(400, 'Each team member needs a name and a valid email address.')
    }
    if (email && emails.has(email)) throw new HttpError(400, 'Member email addresses must be unique.')
    if (email) emails.add(email)
  }
}

// Otherwise steps depend on all the filters in their flow. Keep a manager
// from indirectly changing a private step via a sibling or an injected rule.
function restrictedFlowIds(workspace: Workspace) {
  const ids = new Set<string>()
  for (const rule of workspace.rules) {
    const group = flowGroupOf(rule.id)
    if (group && (rule.channel === 'chat' || rule.replyMode)) ids.add(group)
  }
  return ids
}

function memberTasks(tasks: Workspace['tasks'], memberId: string) {
  const all = new Map(tasks.map((t) => [t.id, t]))
  const blocksOthers = new Set<string>()
  for (const t of tasks) {
    if (!t.done && t.assigneeId !== memberId) for (const id of t.dependsOn ?? []) blocksOthers.add(id)
  }
  return tasks
    .filter((t) => t.assigneeId === memberId)
    .map(({ dependsOn, ...task }) => {
      const visible = dependsOn?.filter((id) => all.get(id)?.assigneeId === memberId)
      return {
        ...task,
        ...(visible?.length ? { dependsOn: visible } : {}),
        ...(dependsOn?.some((id) => all.get(id)?.assigneeId !== memberId && !all.get(id)?.done)
          ? { waitingOnTeam: true as const }
          : {}),
        ...(!task.done && blocksOthers.has(task.id) ? { blockingTeam: true as const } : {}),
      }
    })
}

export function scopeWorkspace(workspace: Workspace, member: Member): Workspace {
  const admin = member.role === 'admin'
  const expanded = member.role !== 'member'
  const can = (section: Section) => canAccess(member, section)
  const deals = workspace.deals.filter((deal) => expanded || deal.ownerId === member.id)
  const tasks = !can('Projects') ? [] : expanded ? workspace.tasks : memberTasks(workspace.tasks, member.id)
  const assignedProjectIds = new Set(tasks.map((task) => task.projectId))
  const dealIds = new Set(deals.map((deal) => deal.id))
  const restricted = !admin && can('Workflows') ? restrictedFlowIds(workspace) : null
  return {
    company: workspace.company,
    setupComplete: workspace.setupComplete,
    ...(admin && workspace.proposal ? { proposal: workspace.proposal } : {}),
    ...(admin && workspace.customRoles ? { customRoles: workspace.customRoles } : {}),
    members: admin
      ? workspace.members
      : workspace.members
          .filter((row) => row.active)
          .map((row) =>
            row.id === member.id
              ? row
              : {
                  id: row.id,
                  name: row.name,
                  active: row.active,
                  role: row.role,
                  email: '',
                  access: [],
                  quotaGB: 0,
                },
          ),
    contacts: can('Contacts') ? workspace.contacts : [],
    pipelines: can('Pipeline') || can('Settings') ? workspace.pipelines : [],
    stages: can('Pipeline') || can('Settings') ? workspace.stages : [],
    deals: can('Pipeline') ? deals : [],
    projects: can('Projects')
      ? workspace.projects.filter(
          (project) => expanded || project.ownerId === member.id || assignedProjectIds.has(project.id),
        )
      : [],
    tasks: can('Projects') ? tasks : [],
    events: can('Calendar')
      ? workspace.events.filter((event) => event.shared || event.memberId === member.id)
      : [],
    posts: can('Social') ? workspace.posts : [],
    files: can('Files') ? workspace.files.filter((file) => file.shared || file.ownerId === member.id) : [],
    messages: can('Inbox') ? workspace.messages.filter((message) => message.memberId === member.id) : [],
    rules: can('Workflows')
      ? workspace.rules.filter(
          (rule) =>
            admin ||
            (rule.channel !== 'chat' && !rule.replyMode && !restricted?.has(flowGroupOf(rule.id) ?? '')),
        )
      : [],
    payments: can('Payments')
      ? workspace.payments.filter((payment) => expanded || dealIds.has(payment.dealId))
      : [],
  }
}

function equal(first: unknown, second: unknown): boolean {
  if (first === second) return true
  if (Array.isArray(first) && Array.isArray(second)) {
    return first.length === second.length && first.every((item, index) => equal(item, second[index]))
  }
  return (
    isObject(first) &&
    isObject(second) &&
    Object.keys(first).length === Object.keys(second).length &&
    Object.keys(first).every((key) => Object.hasOwn(second, key) && equal(first[key], second[key]))
  )
}

function canChange(key: Collection, before: Row | undefined, after: Row | undefined, member: Member) {
  const admin = member.role === 'admin'
  const elevated = member.role !== 'member'
  const row = after ?? before
  const owned = (section: Section, field: string) =>
    canAccess(member, section) &&
    Boolean(
      row &&
      (!before || (before as unknown as Record<string, unknown>)[field] === member.id) &&
      (!after || (after as unknown as Record<string, unknown>)[field] === member.id),
    )
  switch (key) {
    case 'members':
    case 'pipelines':
    case 'stages':
      return admin
    case 'contacts':
      return canAccess(member, 'Contacts')
    case 'deals':
      return (elevated && canAccess(member, 'Pipeline')) || owned('Pipeline', 'ownerId')
    case 'projects':
      return (elevated && canAccess(member, 'Projects')) || owned('Projects', 'ownerId')
    case 'tasks':
      return (elevated && canAccess(member, 'Projects')) || owned('Projects', 'assigneeId')
    case 'events':
      return owned('Calendar', 'memberId')
    case 'messages':
      return Boolean(
        before &&
        after &&
        owned('Inbox', 'memberId') &&
        equal({ ...before, read: false }, { ...after, read: false }),
      )
    case 'files':
      return Boolean(
        before &&
        after &&
        owned('Files', 'ownerId') &&
        equal({ ...before, shared: false }, { ...after, shared: false }),
      )
    case 'rules': {
      const previousRule = before as Workspace['rules'][number] | undefined
      const nextRule = after as Workspace['rules'][number] | undefined
      if (
        previousRule?.replyMode ||
        nextRule?.replyMode ||
        previousRule?.channel === 'chat' ||
        nextRule?.channel === 'chat'
      )
        return admin
      if (!elevated)
        return Boolean(
          previousRule &&
          nextRule &&
          canToggleDraft(member, previousRule) &&
          equal({ ...previousRule, enabled: nextRule.enabled }, nextRule),
        )
      return canAccess(member, 'Workflows')
    }
    case 'posts':
      return (
        canAccess(member, 'Social') &&
        safePostChange(
          before as Workspace['posts'][number] | undefined,
          after as Workspace['posts'][number] | undefined,
        )
      )
    case 'payments':
      return false
  }
}

function safePostChange(before?: Workspace['posts'][number], after?: Workspace['posts'][number]) {
  if (before?.status === 'publishing') return equal(before, after)
  // A reviewed post can be removed or replaced by a fresh draft ID. Keep
  // the old attempt immutable to prevent resubmitting an uncertain send.
  if (before?.status === 'review') return !after || equal(before, after)
  if (!after) return true
  if (
    after.platform === 'TikTok' &&
    (after.status === 'draft' || after.status === 'scheduled') &&
    (!after.accountId || !['adaptlypost', 'robinreach', 'zernio'].includes(after.provider ?? ''))
  )
    return Boolean(before && equal(before, after))
  if (
    after.status === 'published' ||
    after.status === 'publishing' ||
    after.status === 'failed' ||
    after.status === 'review' ||
    after.url !== undefined ||
    after.error !== undefined
  ) {
    return Boolean(before && ['published', 'failed'].includes(before.status) && equal(before, after))
  }
  return before?.status !== 'published'
}

export function mergeScopedWorkspace(current: Workspace, incoming: Workspace, member: Member): Workspace {
  const visible = scopeWorkspace(current, member)
  const admin = member.role === 'admin'
  if (!admin && incoming.rules.length) {
    const restricted = restrictedFlowIds(current)
    if (incoming.rules.some((rule) => restricted.has(flowGroupOf(rule.id) ?? '')))
      throw new HttpError(403, 'Only administrators can change these workflows.')
  }
  if (
    !admin &&
    (incoming.company !== visible.company ||
      incoming.setupComplete !== visible.setupComplete ||
      incoming.proposal !== undefined ||
      incoming.customRoles !== undefined)
  ) {
    throw new HttpError(403, 'Only administrators can update setup.')
  }
  const merged = {
    ...current,
    company: admin ? incoming.company : current.company,
    setupComplete: admin ? incoming.setupComplete : current.setupComplete,
    proposal: admin ? incoming.proposal : current.proposal,
  }
  if (admin && incoming.customRoles) merged.customRoles = incoming.customRoles
  for (const key of collectionKeys) {
    const visibleById = new Map(visible[key].map((row) => [row.id, row]))
    const incomingById = new Map(incoming[key].map((row) => [row.id, row]))
    const storedById = new Map(current[key].map((row) => [row.id, row]))
    const rows: Row[] = current[key].filter((row) => !visibleById.has(row.id))
    for (const [id, before] of visibleById) {
      if (!incomingById.has(id) && !canChange(key, before, undefined, member)) {
        throw new HttpError(403, `You cannot remove this item from ${key}.`)
      }
    }
    for (const [id, after] of incomingById) {
      const before = visibleById.get(id)
      if (equal(before, after)) {
        rows.push(storedById.get(id)!)
        continue
      }
      if ((!before && storedById.has(id)) || !canChange(key, before, after, member)) {
        throw new HttpError(403, `You cannot change this item in ${key}.`)
      }
      if (
        key === 'tasks' &&
        member.role === 'member' &&
        !incoming.projects.some((project) => project.id === (after as Workspace['tasks'][number]).projectId)
      ) {
        throw new HttpError(403, 'You cannot attach a task to this project.')
      }
      if (key === 'tasks') {
        const task = after as Workspace['tasks'][number]
        const prior = before as typeof task | undefined
        if (
          task.blocker &&
          task.blocker.ownerId !== prior?.blocker?.ownerId &&
          !current.members.some((m) => m.active && m.id === task.blocker?.ownerId)
        )
          throw new HttpError(400, 'Choose an active teammate to follow up.')
        if (task.waitingOnTeam !== prior?.waitingOnTeam || task.blockingTeam !== prior?.blockingTeam)
          throw new HttpError(403, 'Team dependencies are read-only.')
        if (member.role === 'member') {
          if (!equal(task.dependsOn, prior?.dependsOn))
            throw new HttpError(403, 'Ask a manager to change prerequisites.')
          const stored = storedById.get(id) as typeof task | undefined
          const clean = { ...task }
          delete clean.waitingOnTeam
          delete clean.blockingTeam
          if (stored?.dependsOn) clean.dependsOn = stored.dependsOn
          rows.push(clean)
          continue
        }
      }
      rows.push(after)
    }
    Object.assign(merged, { [key]: rows })
  }
  if (admin) {
    merged.members = merged.members.map((m) => {
      if (!m.customRoleId) return m
      const role = merged.customRoles?.find((r) => r.id === m.customRoleId)
      if (!role) throw new HttpError(409, 'Reassign all members before deleting their role.')
      return assignRole(m, role)
    })
  }
  const remainingProjects = new Set(merged.projects.map((project) => project.id))
  const removedProjects = new Set(
    current.projects.filter((project) => !remainingProjects.has(project.id)).map((project) => project.id),
  )
  // Removing a project removes its tasks. Never remove tasks the member cannot see.
  const visibleTasks = new Set(visible.tasks.map((task) => task.id))
  const hiddenTasks = current.tasks.filter(
    (task) => removedProjects.has(task.projectId) && !visibleTasks.has(task.id),
  ).length
  if (hiddenTasks)
    throw new HttpError(
      409,
      `This project has ${count(hiddenTasks, 'task')} assigned to other team members. Ask a manager to remove it.`,
    )
  merged.tasks = merged.tasks.filter((task) => !removedProjects.has(task.projectId))
  const problem = planProblem(merged.tasks)
  if (problem) throw new HttpError(409, problem)
  validateReferences(current, merged)
  validateMembers(merged)
  return merged
}

const count = (value: number, noun: string) => `${value} ${noun}${value === 1 ? '' : 's'}`

const references: {
  from: Collection
  field: string
  to: Collection
  noun: string
  target: string
  required?: boolean
}[] = [
  { from: 'stages', field: 'pipelineId', to: 'pipelines', noun: 'stage', target: 'pipeline', required: true },
  { from: 'deals', field: 'stageId', to: 'stages', noun: 'deal', target: 'stage', required: true },
  { from: 'deals', field: 'contactId', to: 'contacts', noun: 'deal', target: 'contact' },
  { from: 'projects', field: 'dealId', to: 'deals', noun: 'project', target: 'deal' },
  { from: 'tasks', field: 'projectId', to: 'projects', noun: 'task', target: 'project' },
  { from: 'rules', field: 'stageId', to: 'stages', noun: 'workflow', target: 'stage' },
  { from: 'payments', field: 'dealId', to: 'deals', noun: 'payment', target: 'deal' },
  { from: 'payments', field: 'contactId', to: 'contacts', noun: 'payment', target: 'contact' },
]

/**
 * Rejects a write that would leave a record pointing at a row that does not
 * exist. Checks the whole workspace, including rows the member cannot see.
 * A new or changed reference must name an existing row (400). Removing a row
 * that other rows still use is refused with the dependents counted (409).
 * References that were already dangling before this write are legacy data and
 * are left alone until the field is changed.
 */
export function validateReferences(before: Workspace, after: Workspace) {
  const ids = (workspace: Workspace, key: Collection) =>
    new Set((workspace[key] as Row[]).map((row) => row.id))
  const field = (row: Row | undefined, name: string) =>
    (row as unknown as Record<string, unknown> | undefined)?.[name]
  const blocked = new Map<string, { target: string; dependents: Map<string, number> }>()
  for (const reference of references) {
    const existing = ids(after, reference.to)
    const previous = ids(before, reference.to)
    const beforeRows = new Map((before[reference.from] as Row[]).map((row) => [row.id, row]))
    for (const row of after[reference.from] as Row[]) {
      const value = field(row, reference.field)
      if (value === undefined || (value === '' && !reference.required)) continue
      if (typeof value === 'string' && existing.has(value)) continue
      const prior = beforeRows.get(row.id)
      const unchanged = prior !== undefined && field(prior, reference.field) === value
      if (unchanged && !(typeof value === 'string' && previous.has(value))) continue
      if (!unchanged || typeof value !== 'string')
        throw new HttpError(400, `Choose an existing ${reference.target} for this ${reference.noun}.`)
      const key = `${reference.to}:${value}`
      const entry = blocked.get(key) ?? { target: reference.target, dependents: new Map() }
      entry.dependents.set(reference.noun, (entry.dependents.get(reference.noun) ?? 0) + 1)
      blocked.set(key, entry)
    }
  }
  const [first] = blocked.values()
  if (first) {
    const list = [...first.dependents].map(([noun, total]) => count(total, noun)).join(' and ')
    throw new HttpError(
      409,
      `This ${first.target} is still used by ${list}. Reassign or remove them before removing it.`,
    )
  }
}
