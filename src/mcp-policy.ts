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
export const collectionPermissions = {
  list_collections: define('Custom objects', 'Read', 'Discover visible custom objects and fields'),
  query_collection: define('Custom objects', 'Read', 'Search and filter visible custom records'),
  get_collection_record: define('Custom objects', 'Read', 'Read one visible custom record'),
  collection_record_history: define('Custom objects', 'Read', 'Read visible custom record history'),
  create_collection_record: define('Custom objects', 'Write', 'Create a custom record'),
  update_collection_record: define('Custom objects', 'Write', 'Edit a custom record'),
  change_collection_record_state: define(
    'Custom objects',
    'Write',
    'Move a custom record to or from the trash',
  ),
  bulk_edit_collection_records: define(
    'Custom objects',
    'Write',
    'Preview and apply a revision-checked bulk edit',
  ),
  revert_collection_record: define(
    'Custom objects',
    'Write',
    'Preview and restore editable values from record history',
  ),
  manage_collection_schema: define(
    'Custom objects',
    'Write',
    'Create, edit, archive or restore objects and fields',
    undefined,
    true,
  ),
  collection_audit: define(
    'Custom objects',
    'Read',
    'Read administrative custom object audit history',
    undefined,
    true,
  ),
} as const
export type CollectionTool = keyof typeof collectionPermissions
export const isCollectionTool = (name: PersonalTool): name is CollectionTool =>
  Object.hasOwn(collectionPermissions, name)

const playbookPermissions = {
  playbook_schema: define('Automations', 'Read', 'Discover playbook triggers, steps and limits', undefined, true),
  preview_playbook: define('Automations', 'Read', 'Dry-run a playbook with synthetic records', undefined, true),
  draft_playbook: define('Automations', 'Write', 'Save a new inactive playbook draft', undefined, true),
} as const
export type PlaybookTool = keyof typeof playbookPermissions
export const isPlaybookTool = (name: PersonalTool): name is PlaybookTool =>
  Object.hasOwn(playbookPermissions, name)

export const permissions = {
  ...collectionPermissions,
  ...playbookPermissions,
  dashboard_schema: define(
    'Analytics',
    'Read',
    'Discover dashboard card types and formulas',
    undefined,
    true,
  ),
  preview_dashboard: define('Analytics', 'Read', 'Calculate and preview dashboard cards', undefined, true),
  draft_dashboard: define('Analytics', 'Review', 'Propose a dashboard for browser review', undefined, true),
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
  import_salesforce: define(
    'Integrations',
    'Write',
    'Import Salesforce records and stages after preview',
    undefined,
    true,
  ),
  integration_setup: define('Integrations', 'Read', 'Setup instructions and required field names only'),
  read_website: define('Website', 'Read', 'Read page drafts and revisions'),
  draft_landing_page: define('Website', 'Write', 'Create unpublished landing pages'),
  edit_website_draft: define('Website', 'Write', 'Edit page text and colors in drafts'),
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
  if (isCollectionTool(tool) && member.role !== 'admin' && !member.access.includes('Contacts')) return false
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
    // New capabilities require an explicitly configured grant, even for administrators.
    if (
      isCollectionTool(key) ||
      isPlaybookTool(key) ||
      key === 'import_salesforce' ||
      key === 'dashboard_schema' ||
      key === 'preview_dashboard' ||
      key === 'draft_dashboard'
    )
      return false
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
