import type { Member, Section } from './model'

// Personal tools are independent of the service token.
export type CustomRole = {
  id: string
  name: string
  base: 'member' | 'manager'
  access: Section[]
  agentAccess: NonNullable<Member['agentAccess']>
  tools: PersonalTool[]
}
export const roleNames = { admin: 'Administrator', manager: 'Manager', member: 'Member' }
type Entry = {
  group: string
  mode: 'Read' | 'Write' | 'Review'
  label: string
  section?: Section
  admin?: boolean
}
const define = (
  group: string,
  mode: Entry['mode'],
  label: string,
  section?: Section,
  admin = false,
): Entry => ({ group, mode, label, section, admin })
export const permissions = {
  list_contacts: define('Contacts', 'Read', 'Search names and companies', 'Contacts'),
  get_contact: define('Contacts', 'Read', 'Contact details, notes and custom fields', 'Contacts'),
  create_contact: define('Contacts', 'Write', 'Create contacts with consent off', 'Contacts'),
  update_contact: define('Contacts', 'Write', 'Edit company and notes', 'Contacts'),
  list_pipeline: define('Sales', 'Read', 'Pipeline and stage names', 'Pipeline'),
  list_deals: define('Sales', 'Read', 'Deal names, stages and amounts', 'Pipeline'),
  move_deal: define('Sales', 'Write', 'Move deals between stages. Can trigger workflows.', 'Pipeline'),
  list_projects: define('Projects', 'Read', 'Project names and IDs', 'Projects'),
  list_tasks: define('Projects', 'Read', 'Tasks, milestones, due dates and blockers', 'Projects'),
  create_task: define('Projects', 'Write', 'Create tasks assigned to yourself', 'Projects'),
  set_task_done: define('Projects', 'Write', 'Complete or reopen your tasks', 'Projects'),
  list_events: define('Calendar', 'Read', 'Your events and shared events', 'Calendar'),
  create_event: define('Calendar', 'Write', 'Create private events on your calendar', 'Calendar'),
  list_files: define('Files', 'Read', 'File names, sizes and dates only', 'Files'),
  list_signature_requests: define('Signatures', 'Read', 'List signature requests', 'Files'),
  get_signature_request: define('Signatures', 'Read', 'Signers, fields, progress and record', 'Files'),
  read_signature_document: define('Signatures', 'Read', 'Open the PDF or its signed copy', 'Files'),
  check_signature_copies: define('Signatures', 'Read', 'Check stored copies against fingerprints', 'Files'),
  prepare_signature_request: define('Signatures', 'Write', 'Prepare a file for signature', 'Files'),
  save_signature_draft: define('Signatures', 'Write', 'Edit signers and fields in drafts', 'Files'),
  discard_signature_draft: define('Signatures', 'Write', 'Discard your drafts', 'Files'),
  // No section, so a non-admin gets these only when someone selects them. The server still needs Files and Inbox.
  send_signature_request: define('Signatures', 'Write', 'Email documents to signers. Needs Files and Inbox.'),
  remind_signer: define('Signatures', 'Write', 'Email a reminder to a signer. Needs Files.'),
  cancel_signature_request: define('Signatures', 'Write', 'Cancel sent requests. Needs Files.'),
  list_mail: define('Inbox', 'Read', 'Your message senders and subjects', 'Inbox'),
  read_mail: define('Inbox', 'Read', 'Your message body by ID', 'Inbox'),
  finance_summary: define(
    'Finance',
    'Read',
    'Finance totals only, with Finance access. No names or receipts.',
    'Payments',
  ),
  list_payments: define('Payments', 'Read', 'Amounts and payment status', 'Payments'),
  list_workflows: define('Automations', 'Read', 'Visible workflow rules and templates', 'Workflows'),
  draft_workflows: define('Automations', 'Write', 'Create paused email rules', 'Workflows'),
  list_social_posts: define('Social', 'Read', 'Post captions and schedule', 'Social'),
  draft_social_post: define('Social', 'Write', 'Save unscheduled captions', 'Social'),
  integration_setup: define('Integrations', 'Read', 'Setup instructions and required field names only'),
  read_website: define('Website', 'Read', 'Read page drafts and revisions'),
  draft_landing_page: define('Website', 'Write', 'Create unpublished landing pages'),
  edit_website_draft: define('Website', 'Write', 'Edit page text and colors in drafts'),
  list_calendar_sync: define('Calendar', 'Read', 'Connected calendars and how they sync', 'Calendar'),
  sync_calendars_now: define('Calendar', 'Write', 'Run your calendar sync now', 'Calendar'),
  // No section, so a non-admin gets these only when someone selects them. The server still needs Calendar.
  set_calendar_sync: define('Calendar', 'Write', 'Choose what syncs to your calendars. Needs Calendar.'),
  disconnect_calendar_account: define(
    'Calendar',
    'Write',
    'Remove a calendar account and its copies. Needs Calendar.',
  ),
  list_team: define('Team', 'Read', 'Active teammate names and IDs'),
  request_onboarding: define('Team', 'Review', 'Request a basic member invitation'),
  request_offboarding: define('Team', 'Review', 'Request a member suspension'),
  run_report: define('Analytics', 'Read', 'Workspace reporting totals', undefined, true),
  operations_summary: define('Analytics', 'Read', 'Workspace operations summary', undefined, true),
} as const
export type PersonalTool = keyof typeof permissions
export const personalTools = Object.keys(permissions) as PersonalTool[]
export function eligible(member: Pick<Member, 'role' | 'access' | 'active'>, tool: PersonalTool) {
  const item = permissions[tool]
  return (
    member.active &&
    (member.role === 'admin' || (!item.admin && (!item.section || member.access.includes(item.section))))
  )
}
export type AccessInfo = {
  inherited: boolean
  roleName: string
  defaults: PersonalTool[]
  version: string
  grants: PersonalTool[]
  connected: boolean
  issuedAt?: string
  lastUsed?: string
  lastTool?: PersonalTool
  shared?: boolean
  sharedConfigured?: boolean
  pending?: { id: string; team: import('./agent-permissions').TeamAction }
}

export function roleTools(member: Member, roles: CustomRole[] = []) {
  const custom = roles.find((r) => r.id === member.customRoleId)
  return personalTools.filter((key) => {
    if (!eligible(member, key)) return false
    if (member.customRoleId) return custom?.base === member.role && custom.tools.includes(key)
    if (member.role === 'admin') return true
    const tool = permissions[key]
    return !!tool.section && (tool.mode === 'Read' || member.role === 'manager')
  })
}

export function assignRole(member: Member, role: CustomRole): Member {
  return {
    ...member,
    customRoleId: role.id,
    role: role.base,
    access: role.access,
    agentAccess: role.agentAccess,
  }
}
