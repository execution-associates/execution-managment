export type Role = 'admin' | 'manager' | 'member'
export type Section =
  | 'Overview'
  | 'Pipeline'
  | 'Contacts'
  | 'Projects'
  | 'Inbox'
  | 'Calendar'
  | 'Social'
  | 'Files'
  | 'Workflows'
  | 'Payments'
  | 'Team'
  | 'Settings'
  // Available to the whole team while Chat is on. Never stored in a person's access list.
  | 'Chat'
export interface Member {
  customRoleId?: string
  id: string
  name: string
  email: string
  role: Role
  access: Section[]
  agentAccess?: import('./agent-permissions').AgentRight[]
  quotaGB: number
  active: boolean
}
export interface Contact {
  tags?: string
  customFields?: Record<string, string>
  id: string
  name: string
  company: string
  email: string
  phone: string
  smsConsent: boolean
  emailConsent: boolean
  notes: string
}
export interface Pipeline {
  id: string
  name: string
}
export interface Stage {
  id: string
  name: string
  pipelineId: string
  color: string
  outcome: 'open' | 'won' | 'lost'
}
export interface Deal {
  id: string
  title: string
  contactId: string
  stageId: string
  value: number
  ownerId: string
  updatedAt: string
  notes: string
}
export interface Project {
  id: string
  name: string
  dealId: string
  ownerId: string
  due: string
  description: string
}
export interface Task {
  id: string
  title: string
  projectId: string
  assigneeId: string
  due: string
  done: boolean
  milestone: boolean
  dependsOn?: string[]
  blocker?: { reason: string; ownerId: string }
  // Read-only indicators for links to work outside the member's view.
  waitingOnTeam?: true
  blockingTeam?: true
}
export interface CalendarEvent {
  id: string
  title: string
  start: string
  end: string
  memberId: string
  shared: boolean
  notes: string
}
export interface TikTokSettings {
  acceptProviderDefaults?: boolean
  privacyLevel: string
  allowComment: boolean
  allowDuet: boolean
  allowStitch: boolean
  contentPreviewConfirmed: boolean
  expressConsentGiven: boolean
  commercialContentType: 'none' | 'brand_organic' | 'brand_content'
  videoMadeWithAi: boolean
}

export interface SocialPost {
  id: string
  text: string
  platform: 'LinkedIn' | 'Instagram' | 'Facebook' | 'TikTok' | 'X' | 'Google Business Profile'
  scheduledAt: string
  status: 'draft' | 'scheduled' | 'publishing' | 'published' | 'failed' | 'review'
  fileId: string
  provider?: import('./providers').DirectNetwork | 'zernio' | 'composio' | 'adaptlypost' | 'robinreach'
  accountId?: string
  mediaUrl?: string
  mediaApproved?: boolean
  tiktok?: TikTokSettings
  url?: string
  error?: string
}
export interface FileEntry {
  // Read-only catalog hint. Individual grants are stored separately from workspace snapshots.
  limited?: boolean
  id: string
  name: string
  size: number
  type: string
  ownerId: string
  shared: boolean
  createdAt: string
}
export interface Message {
  flagged?: boolean
  sourceFolders?: string[]
  sourceRole?: string
  mailFolder?: string
  threadRoot?: string
  id: string
  memberId: string
  channel?: 'email' | 'sms'
  provider?: string
  workflow?: string
  from: string
  replyTo?: string
  to: string
  subject: string
  body: string
  createdAt: string
  read: boolean
  fileIds: string[]
  direction?: 'sent'
}
export type ContactChannel = 'email' | 'sms'
export type ChatWorkflowProvider = 'slack' | 'mattermost'
export interface Rule {
  draftedBy?: string
  excludeStage?: boolean
  otherwise?: boolean
  replyMode?: 'on-reply' | 'unless-reply'
  replyMemberId?: string
  id: string
  name: string
  trigger: 'deal.created' | 'deal.stage_changed' | 'contact.created' | 'payment.received' | 'project.created'
  stageId: string
  minimumAmount?: number
  channel: ContactChannel | 'chat'
  provider: 'cloudflare' | 'resend' | 'gmail' | 'twilio' | 'textlink' | ChatWorkflowProvider
  subject: string
  body: string
  delayMinutes: number
  enabled: boolean
}
export interface Payment {
  id: string
  dealId: string
  contactId?: string
  amount: number
  status: 'pending' | 'paid' | 'failed'
  url: string
  createdAt: string
}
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
export interface SetupProposal {
  company: string
  pipeline: string
  stages: string[]
  questions: string[]
}
export interface Workspace {
  customRoles?: import('./mcp-policy').CustomRole[]
  company: string
  setupComplete: boolean
  proposal?: SetupProposal
  members: Member[]
  contacts: Contact[]
  pipelines: Pipeline[]
  stages: Stage[]
  deals: Deal[]
  projects: Project[]
  tasks: Task[]
  events: CalendarEvent[]
  posts: SocialPost[]
  files: FileEntry[]
  messages: Message[]
  rules: Rule[]
  payments: Payment[]
}
export interface Snapshot {
  fileCount?: number
  contactCount?: number
  dealTotals?: Record<string, { count: number; value: number }>
  workspace: Workspace
  revision: number
  memberId: string
}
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
