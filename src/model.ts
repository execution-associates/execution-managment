import { Schema as S, Struct } from 'effect'
import { agentKeys } from './agent-permissions'
import { directKeys } from './providers'

// Editors work on mutable drafts. Keep their types and the JSON grammar in one place.
const row = <const Fields extends S.Struct.Fields>(fields: Fields) =>
  S.Struct(Struct.map(fields, S.mutableKey))
const list = <A extends S.Top>(item: A) => S.mutable(S.Array(item)).check(S.isMaxLength(10_000))
const text = S.String.check(S.isMaxLength(50_000))
const id = S.String.check(S.isPattern(/^[\w.-]{1,100}$/))
const amount = S.Finite.check(S.isGreaterThanOrEqualTo(0))
export const Revision = S.Int.check(S.isGreaterThanOrEqualTo(0))
export const Role = S.Literals(['admin', 'manager', 'member'])
export type Role = typeof Role.Type
export const Section = S.Literals([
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
])
export type Section = typeof Section.Type
export const Member = row({
  id,
  name: text,
  email: text,
  role: Role,
  access: list(Section),
  agentAccess: S.optional(list(S.Literals(agentKeys))),
  quotaGB: amount,
  active: S.Boolean,
})
export type Member = typeof Member.Type
const customFields = S.Record(S.String, text).check(
  S.isMaxProperties(200),
  S.makeFilter((fields) =>
    Object.keys(fields).every(
      (k) => k.length <= 200 && !['__proto__', 'prototype', 'constructor'].includes(k),
    ),
  ),
)
export const Contact = row({
  id,
  name: text,
  company: text,
  email: text,
  phone: text,
  smsConsent: S.Boolean,
  emailConsent: S.Boolean,
  notes: text,
  tags: S.optional(text),
  customFields: S.optional(customFields),
})
export type Contact = typeof Contact.Type
export const Pipeline = row({ id, name: text })
export type Pipeline = typeof Pipeline.Type
export const Stage = row({
  id,
  name: text,
  pipelineId: text,
  color: text,
  outcome: S.Literals(['open', 'won', 'lost']),
})
export type Stage = typeof Stage.Type
export const Deal = row({
  id,
  title: text,
  contactId: text,
  stageId: text,
  value: amount,
  ownerId: text,
  updatedAt: text,
  notes: text,
})
export type Deal = typeof Deal.Type
export const Project = row({ id, name: text, dealId: text, ownerId: text, due: text, description: text })
export type Project = typeof Project.Type
export const Task = row({
  id,
  title: text,
  projectId: text,
  assigneeId: text,
  due: text,
  done: S.Boolean,
  milestone: S.Boolean,
})
export type Task = typeof Task.Type
export const CalendarEvent = row({
  id,
  title: text,
  start: text,
  end: text,
  memberId: id,
  shared: S.Boolean,
  notes: text,
})
export type CalendarEvent = typeof CalendarEvent.Type
export const TikTokSettings = row({
  acceptProviderDefaults: S.optional(S.Boolean),
  privacyLevel: text,
  allowComment: S.Boolean,
  allowDuet: S.Boolean,
  allowStitch: S.Boolean,
  contentPreviewConfirmed: S.Boolean,
  expressConsentGiven: S.Boolean,
  commercialContentType: S.Literals(['none', 'brand_organic', 'brand_content']),
  videoMadeWithAi: S.Boolean,
})
export type TikTokSettings = typeof TikTokSettings.Type
export const SocialPost = row({
  id,
  text,
  platform: S.Literals(['LinkedIn', 'Instagram', 'Facebook', 'TikTok', 'X', 'Google Business Profile']),
  scheduledAt: text,
  status: S.Literals(['draft', 'scheduled', 'publishing', 'published', 'failed', 'review']),
  fileId: text,
  provider: S.optional(S.Literals([...directKeys, 'zernio', 'composio', 'adaptlypost', 'robinreach'])),
  accountId: S.optional(id),
  mediaUrl: S.optional(text),
  mediaApproved: S.optional(S.Boolean),
  tiktok: S.optional(TikTokSettings),
  url: S.optional(text),
  error: S.optional(text),
})
export type SocialPost = typeof SocialPost.Type
export const FileEntry = row({
  id,
  name: text,
  size: amount,
  type: text,
  ownerId: id,
  shared: S.Boolean,
  createdAt: text,
})
export type FileEntry = typeof FileEntry.Type
export const ContactChannel = S.Literals(['email', 'sms'])
export type ContactChannel = typeof ContactChannel.Type
export const Message = row({
  id,
  memberId: id,
  channel: S.optional(ContactChannel),
  provider: S.optional(text),
  workflow: S.optional(text),
  from: text,
  replyTo: S.optional(text),
  to: text,
  subject: text,
  body: text,
  createdAt: text,
  read: S.Boolean,
  fileIds: list(id),
  direction: S.optional(S.Literal('sent')),
})
export type Message = typeof Message.Type
export const ChatWorkflowProvider = S.Literals(['slack', 'mattermost'])
export type ChatWorkflowProvider = typeof ChatWorkflowProvider.Type
export const Rule = row({
  draftedBy: S.optional(id),
  excludeStage: S.optional(S.Boolean),
  otherwise: S.optional(S.Boolean),
  replyMode: S.optional(S.Literals(['on-reply', 'unless-reply'])),
  replyMemberId: S.optional(id),
  id,
  name: text,
  trigger: S.Literals([
    'deal.created',
    'deal.stage_changed',
    'contact.created',
    'payment.received',
    'project.created',
  ]),
  stageId: text,
  minimumAmount: S.optional(amount),
  channel: S.Literals([...ContactChannel.literals, 'chat']),
  provider: S.Literals([
    'cloudflare',
    'resend',
    'gmail',
    'twilio',
    'textlink',
    ...ChatWorkflowProvider.literals,
  ]),
  subject: text,
  body: text,
  delayMinutes: amount,
  enabled: S.Boolean,
})
export type Rule = typeof Rule.Type
export const Payment = row({
  id,
  dealId: text,
  contactId: S.optional(id),
  amount,
  status: S.Literals(['pending', 'paid', 'failed']),
  url: text,
  createdAt: text,
})
export type Payment = typeof Payment.Type
// Stripe Checkout Sessions expire 24 hours after creation unless a shorter expiry is requested,
// and the CRM requests the default. The expired webhook is the authority; this only hides stale links.
export const CHECKOUT_LINK_HOURS = 24
export function checkoutLinkUsable(payment: Payment, now = Date.now()): boolean {
  const created = Date.parse(payment.createdAt)
  return (
    payment.status === 'pending' &&
    Boolean(payment.url) &&
    Number.isFinite(created) &&
    now - created < CHECKOUT_LINK_HOURS * 3_600_000
  )
}
export const SetupProposal = row({ company: text, pipeline: text, stages: list(text), questions: list(text) })
export type SetupProposal = typeof SetupProposal.Type
export const collections = {
  members: list(Member),
  contacts: list(Contact),
  pipelines: list(Pipeline),
  stages: list(Stage),
  deals: list(Deal),
  projects: list(Project),
  tasks: list(Task),
  events: list(CalendarEvent),
  posts: list(SocialPost),
  files: list(FileEntry),
  messages: list(Message),
  rules: list(Rule),
  payments: list(Payment),
}
export const Workspace = row({
  company: text,
  setupComplete: S.Boolean,
  proposal: S.optional(SetupProposal),
  ...collections,
})
export type Workspace = typeof Workspace.Type
export const Snapshot = row({
  fileCount: S.optional(Revision),
  contactCount: S.optional(Revision),
  dealTotals: S.optional(S.Record(S.String, row({ count: Revision, value: S.Finite }))),
  workspace: Workspace,
  revision: Revision,
  memberId: id,
})
export type Snapshot = typeof Snapshot.Type
export interface PageProps {
  fileCount?: number
  contactCount?: number
  dealTotals?: Record<string, { count: number; value: number }>
  data: Workspace
  me: Member
  save: (patch: Partial<Workspace>, message?: string) => Promise<boolean>
  refresh: () => Promise<void>
  go: (section: Section, id?: string) => void
  notify: (message: string) => void
  section: Section
  demo: boolean
}
export function newId() {
  return crypto.randomUUID()
}
export function emptyWorkspace(): Workspace {
  return {
    company: '',
    setupComplete: false,
    members: [],
    contacts: [],
    pipelines: [],
    stages: [],
    deals: [],
    projects: [],
    tasks: [],
    events: [],
    posts: [],
    files: [],
    messages: [],
    rules: [],
    payments: [],
  }
}
