import { Schema as S } from 'effect'
import { personalTools } from './mcp-policy'
import { Contact, Deal, FileEntry, Message, Rule } from './model'

// Response contracts for feature endpoints outside model.ts/protocol.ts.
// Shared with the Worker so browser and server decode the same wire shapes.

const JsonObject = S.Record(S.String, S.Unknown)
const StringArray = S.mutable(S.Array(S.String))

export const Empty = S.Struct({})
export const Ok = S.Struct({ ok: S.Boolean })
export const UrlResult = S.Struct({ url: S.String })
export const IdResult = S.Struct({ id: S.String })
export const ReplayedId = S.Struct({ id: S.String, replayed: S.optional(S.Boolean) })
export const MailCount = S.Struct({ unread: S.Number })
export const InvitationToken = S.Struct({ token: S.String, expiresAt: S.optional(S.String) })
export const ApplyResult = S.Struct({ ok: S.Boolean, invitation: S.optional(InvitationToken) })
export const TokenResult = S.Struct({
  token: S.optional(S.String),
  invitation: S.optional(InvitationToken),
})

// ---------------------------------------------------------------- Diagnostics

export const DiagnosticsEvent = S.Struct({ enabled: S.Boolean })
export const DiagnosticsModule = S.Struct({
  section: S.String,
  views: S.Number,
  errors: S.Number,
  views7: S.Number,
  errors7: S.Number,
})
export const DiagnosticsSummary = S.Struct({
  enabled: S.Boolean,
  share: S.Boolean,
  collector: S.NullOr(S.String),
  days: S.Number,
  modules: S.mutable(S.Array(DiagnosticsModule)),
  report: JsonObject,
  shared: S.NullOr(JsonObject),
})
export type DiagnosticsSummary = typeof DiagnosticsSummary.Type

// ------------------------------------------------------------------ Assistant

export const AssistantConnectionStatus = S.Struct({
  configured: S.Boolean,
  model: S.String,
  saved: S.Boolean,
})
export const AssistantConnections = S.Struct({
  openrouter: AssistantConnectionStatus,
  cheaperinference: AssistantConnectionStatus,
})
export const AssistantStatus = S.Struct({
  editable: S.Boolean,
  pair: S.Boolean,
  connections: AssistantConnections,
})
export type AssistantStatus = typeof AssistantStatus.Type
export const AssistantClientStatus = S.Struct({
  client: S.NullOr(S.String),
  online: S.Boolean,
})
export type AssistantClientStatus = typeof AssistantClientStatus.Type
export const AssistantClientKey = S.Struct({ key: S.String })
export const AssistantTurnId = S.Struct({ id: S.String })

export const TeamAction = S.Union([
  S.Struct({ type: S.Literal('onboard'), name: S.String, email: S.String }),
  S.Struct({ type: S.Literal('offboard'), name: S.String }),
])
export type TeamAction = typeof TeamAction.Type

// --------------------------------------------------------------- Website/site

export const WebsiteTemplate = S.Literals(['studio', 'local', 'professional'])
export const WebsiteService = S.Struct({ name: S.String, description: S.String })
export const WebsiteSection = S.Struct({ heading: S.String, body: S.String })
export const WebsiteDraft = S.Struct({
  sections: S.optional(S.mutable(S.Array(WebsiteSection))),
  heroColor: S.optional(S.String),
  buttonColor: S.optional(S.String),
  template: WebsiteTemplate,
  company: S.String,
  headline: S.String,
  introduction: S.String,
  about: S.String,
  location: S.String,
  services: S.mutable(S.Array(WebsiteService)),
  action: S.String,
  privacy: S.String,
  dealStageId: S.String,
  ownerId: S.String,
  bookings: S.Boolean,
  timeZone: S.String,
  durationMinutes: S.Number,
})
export type WebsiteDraft = typeof WebsiteDraft.Type

export const PageCopy = S.Struct({
  company: S.String,
  headline: S.String,
  introduction: S.String,
  location: S.String,
  about: S.String,
  action: S.String,
  template: WebsiteTemplate,
  heroColor: S.optional(S.String),
  buttonColor: S.optional(S.String),
  services: S.mutable(S.Array(WebsiteService)),
  sections: S.optional(S.mutable(S.Array(WebsiteSection))),
})
export type PageCopy = typeof PageCopy.Type
export const PageCopyPatch = S.Struct({
  company: S.optional(S.String),
  headline: S.optional(S.String),
  introduction: S.optional(S.String),
  location: S.optional(S.String),
  about: S.optional(S.String),
  action: S.optional(S.String),
  template: S.optional(WebsiteTemplate),
  heroColor: S.optional(S.String),
  buttonColor: S.optional(S.String),
  services: S.optional(S.mutable(S.Array(WebsiteService))),
  sections: S.optional(S.mutable(S.Array(WebsiteSection))),
})
export type PageCopyPatch = typeof PageCopyPatch.Type
export const PageAnswer = S.Struct({ reply: S.String, changes: S.optional(PageCopyPatch) })
export type PageAnswer = typeof PageAnswer.Type

const WebsiteContact = S.Struct({ id: S.String, name: S.String })
export const WebsiteBooking = S.Struct({
  id: S.String,
  contact: S.optional(WebsiteContact),
  ownerId: S.String,
  start: S.String,
  end: S.String,
  timeZone: S.String,
  createdAt: S.String,
  status: S.Literals(['pending', 'confirmed', 'declined']),
  eventId: S.NullOr(S.String),
})
export const WebsiteInquiry = S.Struct({
  id: S.String,
  contact: S.optional(WebsiteContact),
  createdAt: S.String,
  notes: S.String,
})
export const WebsiteSettings = S.Struct({
  draft: S.NullOr(WebsiteDraft),
  revision: S.Number,
  publishedAt: S.NullOr(S.String),
  hasUnpublishedChanges: S.Boolean,
  publicUrl: S.String,
  crmOrigin: S.String,
  dedicatedDomain: S.Boolean,
  bookings: S.mutable(S.Array(WebsiteBooking)),
  moreInquiries: S.Boolean,
  inquiries: S.mutable(S.Array(WebsiteInquiry)),
})
export type WebsiteSettings = typeof WebsiteSettings.Type
export const WebsitePagesListing = S.Struct({
  home: S.String,
  pages: S.mutable(
    S.Array(
      S.Struct({
        id: S.String,
        headline: S.String,
        publishedAt: S.NullOr(S.String),
        leads: S.Number,
        pending: S.Number,
      }),
    ),
  ),
})
export type WebsitePagesListing = typeof WebsitePagesListing.Type
export const WebsiteReadResult = S.Struct({ html: S.String, source: S.optional(S.String) })
export const SiteGitHubConfig = S.Struct({
  editable: S.Boolean,
  repo: S.optional(S.String),
  branch: S.optional(S.String),
})
export type SiteGitHubConfig = typeof SiteGitHubConfig.Type
export const SiteGitHubRepo = S.Struct({
  repo: S.String,
  branch: S.optional(S.String),
  editable: S.optional(S.Boolean),
})
export const SiteGitHubRemote = S.Struct({
  sha: S.NullOr(S.String),
  copy: S.optional(PageCopy),
})
export type SiteGitHubRemote = typeof SiteGitHubRemote.Type
export const SiteGitHubCommit = S.Struct({ sha: S.String, unchanged: S.optional(S.Boolean) })

// ----------------------------------------------------------------- Assistant proposal

export const SuggestionWebsite = S.Struct({
  heroColor: S.optional(S.String),
  sections: S.optional(S.mutable(S.Array(WebsiteSection))),
  headline: S.String,
  introduction: S.String,
  about: S.String,
  action: S.String,
  services: S.mutable(S.Array(WebsiteService)),
})
export const SuggestionAppearance = S.Struct({
  accent: S.optional(S.Literals(['blue', 'black', 'teal', 'violet', 'default'])),
  theme: S.optional(S.Literals(['light', 'dark', 'system'])),
  menu: S.optional(S.Literals(['side', 'top', 'auto'])),
})
export const Suggestion = S.Struct({
  team: S.optional(TeamAction),
  reply: S.String,
  website: S.optional(SuggestionWebsite),
  appearance: S.optional(SuggestionAppearance),
  pipeline: S.optional(S.Struct({ name: S.String, stages: StringArray })),
  rules: S.optional(S.mutable(S.Array(Rule))),
})
export type Suggestion = typeof Suggestion.Type

export const BriefingPolicy = S.Struct({
  order: S.mutable(S.Array(S.Literals(['overdue', 'payment', 'today', 'deal', 'social']))),
  minutes: S.Number,
  limit: S.Number,
  days: S.Number,
})
export type BriefingPolicy = typeof BriefingPolicy.Type
export const QuietDeal = S.Struct({
  id: S.String,
  title: S.String,
  value: S.Number,
  updatedAt: S.String,
})
export type QuietDeal = typeof QuietDeal.Type
export const BriefingDeals = S.mutable(S.Array(QuietDeal))

export const OperationsTopic = S.Literals(['payments', 'pipeline', 'both'])
export const OperationsQuestion = S.Struct({
  topic: OperationsTopic,
  days: S.Number,
  quiet: S.Number,
  rank: S.Literals(['value', 'count']),
})
export type OperationsQuestion = typeof OperationsQuestion.Type
export const ReportPeriod = S.Literals([
  'all',
  'thisMonth',
  'lastMonth',
  'thisYear',
  'lastYear',
  'last7',
  'last14',
  'last30',
  'last60',
  'last90',
])
export const ReportCard = S.Struct({
  period: S.optional(ReportPeriod),
  title: S.String,
  source: S.Literals(['deals', 'aging', 'contacts', 'payments']),
  group: S.String,
  formula: S.String,
  kind: S.Literals(['bars', 'table', 'line']),
  format: S.Literals(['number', 'currency', 'percent']),
})
export type ReportCard = typeof ReportCard.Type
export const DraftAnswer = S.Struct({
  query: S.optional(OperationsQuestion),
  report: S.optional(ReportCard),
  policy: S.optional(BriefingPolicy),
})
export type DraftAnswer = typeof DraftAnswer.Type
export const SuggestionAnswer = S.Struct({ answer: S.optional(Suggestion) })
export const PageAnswerResponse = S.Struct({ answer: S.optional(PageAnswer) })
export const DraftAnswerResponse = S.Struct({ answer: S.optional(DraftAnswer) })

// ------------------------------------------------------------------------ Mail

export const MailMessage = S.Struct({
  ...Message.fields,
  id: S.String,
  // Workflow templates are length-limited before substitution. Their accepted
  // deliveries may be longer than the editable text in a workspace document.
  subject: S.String,
  body: S.String,
  cc: S.optional(StringArray),
  bcc: S.optional(StringArray),
  replyToId: S.optional(S.String),
})
export type MailMessage = typeof MailMessage.Type
export const MailPage = S.Struct({
  messages: S.mutable(S.Array(MailMessage)),
  unread: S.Number,
  next: S.NullOr(S.String),
})
export type MailPage = typeof MailPage.Type
export const MailMessageList = S.Struct({ messages: S.mutable(S.Array(MailMessage)) })
export const MailSignature = S.Struct({ signature: S.String, available: S.Boolean })
export const MailSignatureSaved = S.Struct({ ok: S.Boolean, signature: S.String })
export const MailThread = S.Struct({
  messages: S.mutable(S.Array(MailMessage)),
  truncated: S.optional(S.Boolean),
})

// ------------------------------------------------------------ Files and Drive

export const DriveFolder = S.Struct({ id: S.String, name: S.String, parentId: S.String })
export const DriveItem = S.Struct({ fileId: S.String, folderId: S.String, starred: S.Boolean })
export const DriveListing = S.Struct({
  folders: S.mutable(S.Array(DriveFolder)),
  items: S.mutable(S.Array(DriveItem)),
})
export type DriveListing = typeof DriveListing.Type
export const FileMetadataResult = S.Struct({ file: FileEntry })
export type FileMetadataResult = typeof FileMetadataResult.Type
export const FileListResult = S.Struct({
  files: S.mutable(S.Array(FileEntry)),
  more: S.optional(S.NullOr(S.String)),
  usedBytes: S.optional(S.Number),
})
export type FileListResult = typeof FileListResult.Type
export const UploadStatus = S.Struct({
  id: S.String,
  name: S.String,
  size: S.Int,
  shared: S.Boolean,
  partSize: S.Int,
  nextPart: S.Int,
  complete: S.Boolean,
  expires: S.Int,
})
export type UploadStatus = typeof UploadStatus.Type
export const AdoptionResult = S.Struct({
  created: S.Int,
  skipped: S.Int,
  foldersCreated: S.Int,
  bytes: S.Int,
  dryRun: S.optional(S.Boolean),
  files: S.optional(S.Array(S.Struct({ key: S.String, id: S.String, skipped: S.Boolean }))),
})
export type AdoptionResult = typeof AdoptionResult.Type
export const FileWriteResult = S.Struct({
  file: FileEntry,
  fileVersion: S.optional(S.String),
  revision: S.Number,
})
export type FileWriteResult = typeof FileWriteResult.Type
export const FileRestoreResult = S.Struct({ file: FileEntry })
export const FileRemoved = S.Struct({ revision: S.Number, memberId: S.String })
export const RecoveryItem = S.Struct({
  id: S.String,
  name: S.String,
  size: S.Number,
  kind: S.optional(S.String),
  fileId: S.optional(S.NullOr(S.String)),
  archivedAt: S.Number,
  expiresAt: S.Number,
})
export type RecoveryItem = typeof RecoveryItem.Type
export const RecoveryList = S.Struct({
  items: S.mutable(S.Array(RecoveryItem)),
  more: S.Boolean,
})
export const RecoveryPurged = Ok

// -------------------------------------------------------- Integrations/social

export const IntegrationStatus = S.Struct({
  configured: S.Struct({
    cloudflare: S.Boolean,
    resend: S.Boolean,
    gmail: S.Boolean,
    twilio: S.Boolean,
    textlink: S.Boolean,
    facebook: S.Boolean,
    instagram: S.Boolean,
    linkedin: S.Boolean,
    x: S.Boolean,
    stripe: S.Boolean,
    composio: S.Boolean,
    zernio: S.Boolean,
    adaptlypost: S.Boolean,
    robinreach: S.Boolean,
  }),
  socialEnabled: S.Boolean,
  automationEnabled: S.Boolean,
  unsubscribeEnabled: S.Boolean,
  inboxSending: S.optional(S.Boolean),
  inboxSmsReceiving: S.optional(S.Boolean),
  workflowChat: S.optional(S.Struct({ slack: S.Boolean, mattermost: S.Boolean })),
})
export type IntegrationStatus = typeof IntegrationStatus.Type
export const StorageStatus = S.Struct({
  editable: S.Boolean,
  stored: StringArray,
  oauth: S.Boolean,
  client: S.Boolean,
  binding: S.Boolean,
})
export type StorageStatus = typeof StorageStatus.Type

export const SocialAccount = S.Struct({
  provider: S.optional(
    S.Literals(['facebook', 'instagram', 'linkedin', 'x', 'zernio', 'adaptlypost', 'robinreach']),
  ),
  id: S.String,
  platform: S.Literals(['X', 'Google Business Profile', 'Instagram', 'TikTok', 'Facebook', 'LinkedIn']),
  label: S.String,
})
export type SocialAccount = typeof SocialAccount.Type
export const SocialAccountsResult = S.Struct({
  accounts: S.mutable(S.Array(SocialAccount)),
  errors: S.optional(StringArray),
})
export const TikTokOptions = S.Struct({
  creator: S.String,
  canPostMore: S.Boolean,
  privacyLevels: S.mutable(S.Array(S.Struct({ value: S.String, label: S.String }))),
  allowComment: S.Boolean,
  allowDuet: S.Boolean,
  allowStitch: S.Boolean,
  maxVideoDurationSec: S.optional(S.Number),
})
export type TikTokOptions = typeof TikTokOptions.Type

// ------------------------------------------------------------- Workflows/outbox

const RuleProvider = S.Literals([
  'cloudflare',
  'resend',
  'gmail',
  'twilio',
  'textlink',
  'slack',
  'mattermost',
])
const DeliveryStatus = S.Literals(['queued', 'sending', 'accepted', 'skipped', 'failed', 'uncertain'])
export const OutboxDelivery = S.Struct({
  id: S.String,
  eventId: S.optional(S.String),
  ruleId: S.String,
  ruleName: S.String,
  contactId: S.optional(S.String),
  channel: S.optional(S.String),
  recipient: S.String,
  subject: S.String,
  status: DeliveryStatus,
  provider: RuleProvider,
  dueAt: S.Number,
  createdAt: S.optional(S.Number),
  updatedAt: S.Number,
  attempts: S.Number,
  providerId: S.optional(S.NullOr(S.String)),
  error: S.NullOr(S.String),
})
export type OutboxDelivery = typeof OutboxDelivery.Type
export const OutboxItems = S.Struct({ items: S.mutable(S.Array(OutboxDelivery)) })
export const AutomationPreview = S.Struct({
  recipient: S.NullOr(S.String),
  subject: S.String,
  body: S.String,
  eligible: S.Boolean,
  reason: S.NullOr(S.String),
  unknownFields: StringArray,
  optedOut: S.optional(S.Boolean),
})
export type AutomationPreview = typeof AutomationPreview.Type

// ---------------------------------------------------------------------- Support

export const SupportAccess = S.Literals(['team', 'draft', 'automatic'])
const SupportChannels = S.Struct({
  web: S.Boolean,
  messenger: S.Boolean,
  sms: S.Boolean,
  email: S.Boolean,
})
export const SupportSettings = S.Struct({
  ...SupportChannels.fields,
  name: S.String,
  engine: S.Literals(['manual', 'cli', 'openrouter', 'cheaperinference']),
  model: S.String,
  goal: S.String,
  instructions: S.String,
  handoff: S.String,
  faqs: S.mutable(S.Array(S.Struct({ question: S.String, answer: S.String }))),
  context: S.Literals(['latest', 'recent']),
  webSpeech: S.optional(S.Boolean),
  access: S.Struct({
    web: SupportAccess,
    messenger: SupportAccess,
    sms: SupportAccess,
    email: SupportAccess,
  }),
  automatic: S.Boolean,
})
export type SupportSettings = typeof SupportSettings.Type
export const SupportMessage = S.Struct({
  role: S.Literals(['user', 'assistant', 'agent', 'draft', 'error']),
  text: S.String,
  at: S.Number,
})
export const SupportConversation = S.Struct({
  id: S.String,
  channel: S.Literals(['web', 'messenger', 'sms', 'email']),
  sender: S.String,
  updatedAt: S.Number,
  paused: S.Boolean,
  messages: S.mutable(S.Array(SupportMessage)),
})
export const SupportDesk = S.Struct({
  settings: SupportSettings,
  ready: S.Struct({
    email: S.Boolean,
    sms: S.Boolean,
    messenger: S.Boolean,
    openrouter: S.Boolean,
    cheaperinference: S.Boolean,
    cli: S.Boolean,
  }),
  conversations: S.mutable(S.Array(SupportConversation)),
})
export type SupportDesk = typeof SupportDesk.Type
export const SupportPracticeResult = S.Struct({
  id: S.optional(S.String),
  pending: S.optional(S.Boolean),
  handoff: S.optional(S.Boolean),
  reply: S.optional(S.String),
})
export type SupportPracticeResult = typeof SupportPracticeResult.Type

// ------------------------------------------------------------------------ Voice

export const VoiceSaved = S.Struct({
  provider: S.Literals(['twilio', 'vonage']),
  number: S.String,
  account: S.String,
  transfer: S.String,
  daily: S.Number,
  contactActivity: S.optional(S.Boolean),
  enabled: S.Boolean,
})
export const VoiceInfo = S.Struct({
  saved: S.optional(VoiceSaved),
  editable: S.Boolean,
  origin: S.String,
  prepared: S.Boolean,
  engine: S.String,
  calls: S.Number,
  transfers: S.Number,
  last: S.optional(S.NullOr(S.Number)),
})
export type VoiceInfo = typeof VoiceInfo.Type
export const VoiceCheckResult = S.Struct({ report: S.String })

// ------------------------------------------------------------------------- Team

export const Invitation = S.Struct({
  id: S.String,
  memberId: S.String,
  createdAt: S.String,
  expiresAt: S.String,
  usedAt: S.optional(S.NullOr(S.String)),
  revokedAt: S.optional(S.NullOr(S.String)),
})
export type Invitation = typeof Invitation.Type
export const InvitationResult = S.Struct({
  id: S.String,
  token: S.String,
  expiresAt: S.String,
})
export type InvitationResult = typeof InvitationResult.Type
export const InvitesResult = S.Struct({ invites: S.mutable(S.Array(Invitation)) })

// -------------------------------------------------------------------- MCP access

const PersonalToolName = S.Literals(personalTools)
export const McpPending = S.Struct({
  id: S.String,
  team: TeamAction,
  memberId: S.optional(S.String),
})
export const AccessInfo = S.Struct({
  version: S.String,
  grants: S.mutable(S.Array(PersonalToolName)),
  connected: S.Boolean,
  issuedAt: S.optional(S.String),
  lastUsed: S.optional(S.String),
  lastTool: S.optional(PersonalToolName),
  shared: S.optional(S.Boolean),
  sharedConfigured: S.optional(S.Boolean),
  pending: S.optional(McpPending),
})
export type AccessInfo = typeof AccessInfo.Type

// ---------------------------------------------------------------- Updates

export const UpdateReceipt = S.Struct({
  format: S.Literal('execution-managment-counts-v1'),
  captured: S.Number,
  version: S.String,
  counts: S.Struct({
    contacts: S.Number,
    deals: S.Number,
    pipelines: S.Number,
    stages: S.Number,
    projects: S.Number,
    tasks: S.Number,
    members: S.Number,
    files: S.Number,
    rules: S.Number,
    payments: S.Number,
  }),
})
export type UpdateReceipt = typeof UpdateReceipt.Type
export const InstallInfo = S.Struct({
  receipt: UpdateReceipt,
  host: S.Literals(['VM', 'Cloudflare', 'Unknown']),
})
export type InstallInfo = typeof InstallInfo.Type
export const UpdateInfo = S.Struct({
  ...InstallInfo.fields,
  latest: S.optional(S.String),
})
export type UpdateInfo = typeof UpdateInfo.Type

// ---------------------------------------------------------------------- Import

export const ImportSourceStatus = S.Struct({
  connected: S.Boolean,
  locationId: S.optional(S.String),
})
export const ImportSourcePage = S.Struct({
  rows: S.mutable(S.Array(S.Record(S.String, S.String))),
  next: S.optional(S.String),
})
export const PipelinePlan = S.Struct({
  id: S.String,
  name: S.String,
  stages: S.mutable(S.Array(S.Struct({ id: S.String, name: S.String }))),
})
export type PipelinePlan = typeof PipelinePlan.Type
export const ImportPipelines = S.Struct({ pipelines: S.mutable(S.Array(PipelinePlan)) })
export const ImportBatchResult = S.Struct({
  imported: S.Number,
  skipped: S.Number,
  invalid: S.Number,
  issues: S.mutable(S.Array(S.Struct({ row: S.Number, reason: S.String }))),
  replayed: S.Boolean,
})
export type ImportBatchResult = typeof ImportBatchResult.Type

// ---------------------------------------------------------- Reports/operations

export const ReportRow = S.Struct({
  label: S.String,
  values: S.Record(S.String, S.Number),
})
export type ReportRow = typeof ReportRow.Type
export const ReportRows = S.mutable(S.Array(ReportRow))

export const StageStats = S.Struct({
  stageId: S.String,
  total: S.Number,
  tracked: S.Number,
  aged: S.Number,
  quiet: S.Number,
  agedValue: S.Number,
  quietValue: S.Number,
  exits: S.Number,
  meanDays: S.NullOr(S.Number),
})
export type StageStats = typeof StageStats.Type
export const StageSample = S.Struct({
  id: S.String,
  title: S.String,
  value: S.Number,
  since: S.Number,
  measured: S.Number,
})
export type StageSample = typeof StageSample.Type
export const StageSamples = S.mutable(S.Array(StageSample))
export const OperationsAnalysis = S.Struct({
  now: S.Number,
  started: S.NullOr(S.Number),
  stages: S.mutable(S.Array(StageStats)),
  payments: S.Struct({
    current: S.Struct({
      paid: S.Number,
      count: S.Number,
      pending: S.Number,
      failed: S.Number,
    }),
    previous: S.Struct({
      paid: S.Number,
      count: S.Number,
      pending: S.Number,
      failed: S.Number,
    }),
    difference: S.Number,
    volume: S.Number,
    size: S.Number,
  }),
})
export type OperationsAnalysis = typeof OperationsAnalysis.Type
export const StageVisit = S.Struct({
  stageId: S.String,
  entered: S.Number,
  exited: S.NullOr(S.Number),
})
export type StageVisit = typeof StageVisit.Type
export const StageVisits = S.mutable(S.Array(StageVisit))
export const ReviewResult = S.Struct({
  created: S.Number,
  existing: S.Number,
  firstProject: S.String,
})
export const ReportFeed = S.Struct({
  id: S.String,
  card: ReportCard,
  expires: S.Number,
  ownerId: S.String,
  created: S.Number,
})
export type ReportFeed = typeof ReportFeed.Type
export const ReportFeeds = S.Struct({ feeds: S.mutable(S.Array(ReportFeed)) })
export const ReportFeedCreated = S.Struct({ feed: ReportFeed, token: S.String })
export type ReportFeedCreated = typeof ReportFeedCreated.Type

// --------------------------------------------------------------------- Finance

export const FinanceRole = S.Literals(['read', 'billing', 'spend', 'books'])
export const FinanceStatus = S.Struct({
  role: S.NullOr(FinanceRole),
  version: S.optional(S.Number),
  grants: S.optional(S.Record(S.String, FinanceRole)),
  history: S.optional(
    S.mutable(
      S.Array(
        S.Struct({
          action: S.String,
          actor: S.String,
          subject: S.NullOr(S.String),
          changed_at: S.String,
        }),
      ),
    ),
  ),
})
export type FinanceStatus = typeof FinanceStatus.Type

export const InvoiceSummary = S.Struct({
  outstanding: S.Number,
  overdue: S.Number,
  overdueCount: S.Number,
  openCount: S.Number,
  drafts: S.Number,
  dueSoon: S.Number,
  aging: S.Struct({
    current: S.Number,
    days1to30: S.Number,
    days31to60: S.Number,
    days61to90: S.Number,
    days91plus: S.Number,
  }),
})
export const FinanceSummary = S.Struct({
  started: S.Boolean,
  books: S.Struct({
    from: S.String,
    to: S.String,
    income: S.Number,
    expenses: S.Number,
    profit: S.Number,
    cash: S.Number,
    cashIn: S.Number,
    cashOut: S.Number,
    receivables: S.Number,
  }),
  invoices: InvoiceSummary,
  banking: S.Struct({
    unmatchedCount: S.Number,
    matchedCount: S.Number,
    expenseCount: S.Number,
  }),
})
export type FinanceSummary = typeof FinanceSummary.Type

export const InvoiceLine = S.Struct({
  description: S.String,
  qty: S.Number,
  unit: S.Number,
})
export type InvoiceLine = typeof InvoiceLine.Type
export const Invoice = S.Struct({
  id: S.String,
  number: S.Number,
  issued: S.NullOr(S.String),
  due: S.String,
  voided: S.NullOr(S.String),
  total: S.Number,
  paid: S.Number,
  customer: S.String,
})
export type Invoice = typeof Invoice.Type
export const InvoiceDetail = S.Struct({
  invoice: S.Struct({
    ...Invoice.fields,
    revision: S.Number,
    contact_id: S.String,
    deal_id: S.String,
    issuer: S.String,
    email: S.String,
    items: S.mutable(S.Array(InvoiceLine)),
    terms: S.String,
  }),
  receipts: S.mutable(
    S.Array(
      S.Struct({
        id: S.String,
        cents: S.Number,
        received: S.String,
        reference: S.String,
        stripe: S.NullOr(S.String),
        reversed: S.NullOr(S.String),
      }),
    ),
  ),
  payments: S.mutable(S.Array(S.Struct({ id: S.String, cents: S.Number, createdAt: S.String }))),
  history: S.mutable(
    S.Array(
      S.Struct({
        at: S.String,
        action: S.String,
        actor: S.String,
        reason: S.String,
        revision: S.Number,
      }),
    ),
  ),
})
export type InvoiceDetail = typeof InvoiceDetail.Type
export const InvoiceList = S.Struct({
  invoices: S.mutable(S.Array(Invoice)),
  count: S.Number,
  summary: S.Struct({
    outstanding: S.Number,
    overdue: S.Number,
    drafts: S.Number,
    openCount: S.Number,
    overdueCount: S.Number,
  }),
})
export type InvoiceList = typeof InvoiceList.Type

export const RecurringSeries = S.Struct({
  id: S.String,
  invoice_id: S.String,
  number: S.Number,
  customer: S.String,
  next_date: S.String,
  remaining: S.Number,
  terms: S.Number,
  total: S.Number,
})
export type RecurringSeries = typeof RecurringSeries.Type
export const RecurringList = S.Struct({
  series: S.mutable(S.Array(RecurringSeries)),
})

export const LedgerAccount = S.Struct({
  code: S.String,
  name: S.String,
  type: S.String,
})
export type LedgerAccount = typeof LedgerAccount.Type
export const LedgerStatementAccount = S.Struct({
  ...LedgerAccount.fields,
  balance: S.Number,
  debit: S.Number,
  credit: S.Number,
  movement: S.Number,
})
export const LedgerStatement = S.Struct({
  from: S.String,
  to: S.String,
  income: S.Number,
  expenses: S.Number,
  profit: S.Number,
  assets: S.Number,
  liabilities: S.Number,
  equity: S.Number,
  earnings: S.Number,
  cash: S.Number,
  openingCash: S.Number,
  cashIn: S.Number,
  cashOut: S.Number,
  receivables: S.Number,
  accounts: S.mutable(S.Array(LedgerStatementAccount)),
})
export type LedgerStatement = typeof LedgerStatement.Type
export const LedgerAccounts = S.Struct({
  accounts: S.mutable(S.Array(LedgerAccount)),
})
export const LedgerEntry = S.Struct({
  id: S.String,
  memo: S.String,
  source: S.String,
  date: S.String,
  actor: S.String,
  created_at: S.String,
  reversal_of: S.NullOr(S.String),
  reversed_by: S.NullOr(S.String),
  lines: S.mutable(S.Array(S.Struct({ account: S.String, cents: S.Number }))),
})
export type LedgerEntry = typeof LedgerEntry.Type
export const LedgerJournal = S.Struct({
  entries: S.mutable(S.Array(LedgerEntry)),
  more: S.Boolean,
  through: S.Number,
})
export type LedgerJournal = typeof LedgerJournal.Type
export const LedgerAccountCreated = S.Struct({ code: S.String })
export const LedgerSaved = S.Struct({ id: S.String, replayed: S.optional(S.Boolean) })

export const SpendingRow = S.Struct({
  id: S.String,
  date: S.String,
  cents: S.Number,
  vendor: S.optional(S.String),
  category: S.optional(S.String),
  projectId: S.optional(S.NullOr(S.String)),
  memo: S.optional(S.NullOr(S.String)),
  receipt: S.optional(S.Number),
  reason: S.optional(S.NullOr(S.String)),
  reversedOn: S.optional(S.NullOr(S.String)),
  account: S.optional(S.String),
  description: S.optional(S.String),
  reference: S.optional(S.String),
  eventId: S.optional(S.NullOr(S.String)),
  entryId: S.optional(S.NullOr(S.String)),
  posted: S.optional(S.NullOr(S.String)),
})
export type SpendingRow = typeof SpendingRow.Type
export const SpendingList = S.Struct({
  rows: S.mutable(S.Array(SpendingRow)),
  more: S.Boolean,
})
export const SpendingCandidate = S.Struct({
  id: S.String,
  date: S.String,
  source: S.String,
  memo: S.String,
})
export type SpendingCandidate = typeof SpendingCandidate.Type
export const SpendingCandidates = S.Struct({
  rows: S.mutable(S.Array(SpendingCandidate)),
  more: S.Boolean,
})
export const SpendingSaved = S.Struct({ id: S.String, replayed: S.optional(S.Boolean) })
export const SpendingAccepted = S.Struct({
  accepted: S.mutable(S.Array(S.Number)),
})
export const SpendingImported = S.Struct({ added: S.Number, skipped: S.Number })
export const SpendingReconciled = S.Struct({ eventId: S.String })

export const ContactSuggestionList = S.Struct({
  contacts: S.optional(S.mutable(S.Array(Contact))),
})
export const DealLinkPage = S.Struct({
  deals: S.mutable(S.Array(Deal)),
  total: S.Number,
})
