import { emptyWorkspace, type Member, type Section, type Snapshot, type Workspace } from '../src/model'
import { roleTools } from '../src/mcp-policy'
import { adminId, canAccess, scopeWorkspace, sections, validateWorkspace } from './access'
import { type AutomationEnv, type AutomationEvent, prepareAutomationStatements } from './automation'
import { HttpError } from './http'

import { loadState, recordWrites, totals } from './records'
import { visibleFile } from './file-catalog'
export { canAccess } from './access'

export interface Env extends AutomationEnv {
  CAMPAIGN_BATCH_SIZE?: string
  CREDENTIALS_KEY?: string
  ZOOM_CLIENT_ID?: string
  ZOOM_CLIENT_SECRET?: string
  RECOVERY_FROM?: string
  VAPID_PUBLIC_KEY?: string
  VAPID_PRIVATE_KEY?: string
  VAPID_SUBJECT?: string
  RUNTIME_HOST?: 'Cloudflare' | 'VM'
  DB: D1Database
  FILES: R2Bucket
  FILE_ADOPTION_PREFIX?: string
  ASSETS?: Fetcher
  ENVIRONMENT?: string
  ADMIN_TOKEN?: string
  FIRST_ADMIN_SETUP?: string
  ADMIN_EMAIL?: string
  DEV_TOKEN?: string
  MCP_TOKEN?: string
  MCP_SCOPES?: string
  MCP_ORIGIN?: string
  INBOUND_EMAIL_SECRET?: string
  INBOX_SEND_DOMAIN?: string
  PUBLIC_URL?: string
  CALENDAR_FEED_ORIGINS?: string
  WEBSITE_ORIGIN?: string
  WEBSITE_BUNDLES?: string
  WEBSITE_PAGE_ORIGINS?: string
  WEBSITE_PREVIEW_ORIGIN?: string
  WEBSITE_PUBLISH_TOKEN?: string
  DIAGNOSTICS_URL?: string
  META_APP_SECRET?: string
  META_VERIFY_TOKEN?: string
  META_PAGE_ID?: string
  META_PAGE_TOKEN?: string
  SUPPORT_TOKEN?: string
  SUPPORT_INBOX_EMAIL?: string
  SUPPORT_SMS_ENABLED?: string
  // Live chat updates. Null addresses every connected browser. Absent on hosts without a live connection.
  chatSignal?: (members: string[] | null) => Promise<void>
  chatConnect?: (request: Request, memberId: string) => Promise<Response>
  readPublicPage?: (url: URL, signal: AbortSignal) => Promise<Response>
  COMPOSIO_SLACK_CONNECTED_ACCOUNT_ID?: string
  COMPOSIO_SLACK_CHANNEL_ID?: string
  COMPOSIO_SLACK_TOOL_VERSION?: string
  COMPOSIO_SLACK_USER_ID?: string
  OPENROUTER_API_KEY?: string
  OPENROUTER_MODEL?: string
  CHEAPERINFERENCE_API_KEY?: string
  CHEAPERINFERENCE_MODEL?: string
  TWILIO_AUTH_TOKEN?: string
  TWILIO_INBOX_EMAIL?: string
}

export interface WorkspaceState {
  contactCount?: number
  dealCount?: number
  embedded?: boolean
  workspace: Workspace
  revision: number
}

export interface AuthContext {
  member: Member
  state: WorkspaceState
  sessionHash: string
  // Set when a bot acts. Its key replaces the browser session in every write.
  bot?: BotPower
}
export interface BotPower {
  guard: { sql: string; params: (string | number)[] }
  // Attachments come from the files of the person in charge.
  files?: AuthContext
  // Mailboxes whose messages it can answer: its own, then the one of the person in charge.
  mailboxes?: string[]
}

export async function readWorkspace(env: Env): Promise<WorkspaceState | null> {
  return loadState(env)
}

export async function requireWorkspace(env: Env) {
  const state = await readWorkspace(env)
  if (!state) throw new HttpError(409, 'Sign in as the administrator to initialize the workspace.')
  return state
}

export async function initializeWorkspace(env: Env) {
  const initial = emptyWorkspace()
  initial.members.push({
    id: adminId,
    name: 'Administrator',
    email: env.ADMIN_EMAIL?.trim().toLowerCase() ?? '',
    role: 'admin',
    access: [...sections],
    quotaGB: 5,
    active: true,
  })
  await env.DB.prepare(
    `INSERT INTO workspace_state (id, document, revision, last_write, updated_at)
    VALUES (1, ?, 0, ?, ?) ON CONFLICT(id) DO NOTHING`,
  )
    .bind(JSON.stringify(initial), crypto.randomUUID(), new Date().toISOString())
    .run()
  return requireWorkspace(env)
}

export async function fullSnapshot(env: Env, state: WorkspaceState, member: Member): Promise<Snapshot> {
  const base = snapshot(state, member)
  if (canAccess(member, 'Files'))
    base.fileCount =
      (await env.DB.prepare('SELECT count(*) AS n FROM workspace_files WHERE ' + visibleFile)
        .bind(member.id, member.id)
        .first<number>('n')) ?? 0
  if (!state.embedded && canAccess(member, 'Pipeline')) base.dealTotals = await totals(env, member)
  return base
}
export function snapshot(state: WorkspaceState, member: Member): Snapshot {
  return {
    ...(canAccess(member, 'Contacts')
      ? { contactCount: state.contactCount ?? state.workspace.contacts.length }
      : {}),
    workspace: scopeWorkspace(state.workspace, member),
    revision: state.revision,
    memberId: member.id,
  }
}

function triggeredEvents(before: Workspace, after: Workspace, writeId: string): AutomationEvent[] {
  if (!after.rules.some((rule) => rule.enabled)) return []
  const oldContacts = new Set(before.contacts.map((row) => row.id))
  const oldDeals = new Map(before.deals.map((row) => [row.id, row]))
  const oldProjects = new Set(before.projects.map((row) => row.id))
  const oldPayments = new Map(before.payments.map((row) => [row.id, row]))
  const deals = new Map(after.deals.map((row) => [row.id, row]))
  const events: AutomationEvent[] = []
  for (const contact of after.contacts) {
    if (!oldContacts.has(contact.id))
      events.push({
        id: `contact:${contact.id}:${writeId}`,
        trigger: 'contact.created',
        contactId: contact.id,
      })
  }
  for (const deal of after.deals) {
    const previous = oldDeals.get(deal.id)
    if (!previous || previous.stageId !== deal.stageId)
      events.push({
        id: `${!previous ? 'deal' : 'stage'}:${deal.id}:${writeId}`,
        trigger: previous ? 'deal.stage_changed' : 'deal.created',
        contactId: deal.contactId,
        dealId: deal.id,
        stageId: deal.stageId,
      })
  }
  for (const project of after.projects) {
    const deal = deals.get(project.dealId)
    if (!oldProjects.has(project.id))
      events.push({
        id: `project:${project.id}:${writeId}`,
        trigger: 'project.created',
        contactId: deal?.contactId ?? '',
        dealId: deal?.id,
        projectId: project.id,
        projectName: project.name,
      })
  }
  for (const payment of after.payments) {
    const deal = deals.get(payment.dealId)
    if (deal && payment.status === 'paid' && oldPayments.get(payment.id)?.status !== 'paid')
      events.push({
        id: `stripe:${payment.id}`,
        trigger: 'payment.received',
        contactId: payment.contactId ?? deal.contactId,
        dealId: deal.id,
        amount: payment.amount,
      })
  }
  return events
}

function memberChanges(
  env: Env,
  previous: Workspace,
  next: Workspace,
  writeId: string,
  now: string,
  retained?: { memberId: string; hash: string },
) {
  const members = new Map(next.members.map((member) => [member.id, member]))
  const identityChanged: string[] = []
  const revoke: string[] = []
  const disconnect: string[] = []
  const resetKeys: string[] = []
  const changedTools = new Set<string>()
  for (const role of previous.customRoles ?? []) {
    const current = next.customRoles?.find((r) => r.id === role.id)
    if (
      !current ||
      role.tools.length !== current.tools.length ||
      role.tools.some((t) => !current.tools.includes(t))
    )
      changedTools.add(role.id)
  }
  const ceilings = new Map<string, string[]>()
  const resetZoom: string[] = []
  const resetFiles: string[] = []
  for (const before of previous.members) {
    const after = members.get(before.id)
    const changed = !after || after.email.trim().toLowerCase() !== before.email.trim().toLowerCase()
    if (changed) identityChanged.push(before.id)
    if (changed || (canAccess(before, 'Files') && after && !canAccess(after, 'Files')))
      resetFiles.push(before.id)
    if (changed || (canAccess(before, 'Calendar') && after && !canAccess(after, 'Calendar')))
      resetZoom.push(before.id)
    const reassigned = before.role !== after?.role || before.customRoleId !== after?.customRoleId
    const policyChanged = reassigned || (after?.customRoleId && changedTools.has(after.customRoleId))
    if (after && policyChanged) {
      // A previous delegation (e.g. offboarding) cannot outlive a move to a narrower role.
      const tools = JSON.stringify(roleTools(after, next.customRoles))
      if (!ceilings.has(tools)) ceilings.set(tools, [])
      ceilings.get(tools)!.push(before.id)
    }
    if (
      changed ||
      before.active !== after?.active ||
      policyChanged ||
      before.access.length !== after?.access.length ||
      before.access.some((s) => !after?.access.includes(s))
    )
      resetKeys.push(before.id)
    if (
      before.role !== after?.role ||
      before.customRoleId !== after?.customRoleId ||
      JSON.stringify(before.agentAccess ?? []) !== JSON.stringify(after?.agentAccess ?? [])
    )
      disconnect.push(before.id)
    if (changed || (before.active && !after?.active)) revoke.push(before.id)
  }
  if (!revoke.length && !disconnect.length && !resetKeys.length && !resetFiles.length) return []
  const guarded = 'AND EXISTS (SELECT 1 FROM workspace_state WHERE id = 1 AND last_write = ?)'
  const resetAI = disconnect.length
    ? ['studio_turns', 'studio_clients'].map((table) =>
        env.DB.prepare(
          'DELETE FROM ' +
            table +
            ' WHERE session_hash IN (SELECT token_hash FROM member_sessions WHERE member_id IN (SELECT value FROM json_each(?))) ' +
            guarded,
        ).bind(JSON.stringify(disconnect), writeId),
      )
    : []
  if (resetKeys.length)
    resetAI.push(
      env.DB.prepare(
        `UPDATE member_mcp SET version=lower(hex(randomblob(16))), token_hash=NULL, issued_at=NULL,
         last_used=NULL,last_tool=NULL,pending=NULL,
         grants=CASE WHEN grants!='null' AND member_id IN (SELECT value FROM json_each(?)) THEN '[]' ELSE grants END
         WHERE member_id IN (SELECT value FROM json_each(?)) ` + guarded,
      ).bind(JSON.stringify(revoke), JSON.stringify(resetKeys), writeId),
    )
  for (const [tools, ids] of ceilings)
    resetAI.push(
      env.DB.prepare(
        `UPDATE member_mcp SET grants=(SELECT json_group_array(value) FROM json_each(member_mcp.grants)
        WHERE value IN (SELECT value FROM json_each(?)))
        WHERE grants!='null' AND member_id IN (SELECT value FROM json_each(?)) ` + guarded,
      ).bind(tools, JSON.stringify(ids), writeId),
    )
  if (resetZoom.length)
    resetAI.push(
      env.DB.prepare(
        'DELETE FROM zoom_accounts WHERE member_id IN (SELECT value FROM json_each(?)) ' + guarded,
      ).bind(JSON.stringify(resetZoom), writeId),
    )
  if (resetFiles.length)
    resetAI.push(
      env.DB.prepare(
        `DELETE FROM file_shares WHERE (member_id IN (SELECT value FROM json_each(?))
        OR file_id IN (SELECT id FROM workspace_files WHERE owner_id IN (SELECT value FROM json_each(?)))) ${guarded}`,
      ).bind(JSON.stringify(resetFiles), JSON.stringify(resetFiles), writeId),
    )
  if (!revoke.length) return resetAI
  const revoked = JSON.stringify(revoke)
  const retainedMember =
    retained && identityChanged.includes(retained.memberId) ? members.get(retained.memberId) : undefined
  const retainedHash = retained && retainedMember?.active ? retained.hash : ''
  const writes = [
    ...resetAI,
    env.DB.prepare(
      'UPDATE chat_bots SET token_hash=NULL WHERE owner_id IN (SELECT value FROM json_each(?)) ' + guarded,
    ).bind(revoked, writeId),
    ...['recovery_grants', 'recovery_addresses', 'mail_devices', 'chat_devices'].map((table) =>
      env.DB.prepare(
        'DELETE FROM ' + table + ' WHERE member_id IN (SELECT value FROM json_each(?)) ' + guarded,
      ).bind(revoked, writeId),
    ),
    env.DB.prepare(
      `UPDATE member_sessions SET revoked_at = ? WHERE revoked_at IS NULL
      AND token_hash != ? AND member_id IN (SELECT value FROM json_each(?)) ${guarded}`,
    ).bind(now, retainedHash, revoked, writeId),
    env.DB.prepare(
      `UPDATE member_invites SET revoked_at = ? WHERE revoked_at IS NULL AND used_at IS NULL
      AND member_id IN (SELECT value FROM json_each(?)) ${guarded}`,
    ).bind(now, revoked, writeId),
  ]
  // A signed-in admin changing their own address keeps their passphrase.
  // An address reassigned by another admin still requires a fresh invitation.
  if (retainedHash && retainedMember) {
    const email = retainedMember.email.trim().toLowerCase()
    writes.push(
      env.DB.prepare(
        `UPDATE member_sessions SET member_email = ?
    WHERE member_id = ? AND token_hash = ? AND revoked_at IS NULL ${guarded}`,
      ).bind(email, retainedMember.id, retainedHash, writeId),
      env.DB.prepare(`UPDATE member_credentials SET member_email = ? WHERE member_id = ? ${guarded}`).bind(
        email,
        retainedMember.id,
        writeId,
      ),
    )
  }
  const reset = identityChanged.filter((id) => !retainedHash || id !== retainedMember?.id)
  if (reset.length)
    writes.push(
      env.DB.prepare(
        `DELETE FROM member_credentials
    WHERE member_id IN (SELECT value FROM json_each(?)) ${guarded}`,
      ).bind(JSON.stringify(reset), writeId),
    )
  return writes
}

export async function writeWorkspace(
  env: Env,
  current: WorkspaceState,
  workspace: Workspace,
  options: {
    sessionHash?: string
    internalNotificationsOnly?: boolean
    // Internal deal-review projects must never start customer or team workflows.
    skipProjectTriggers?: boolean
    retainSessionFor?: string
    // Trusted server-side SQL only. Bind all data through params.
    condition?: { sql: string; params: (string | number)[] }
    writes?: (writeId: string) => D1PreparedStatement[]
  } = {},
): Promise<WorkspaceState | null> {
  validateWorkspace(workspace)
  const document = JSON.stringify({ ...workspace, contacts: [], deals: [], files: [] })
  const documentSize = new TextEncoder().encode(document).byteLength
  if (options.internalNotificationsOnly && documentSize > 1_200_000)
    throw new HttpError(
      503,
      'Online inquiries are temporarily unavailable. Please contact the business directly.',
    )
  if (documentSize > 1_500_000) throw new HttpError(413, 'The workspace exceeds its document size limit.')
  const now = new Date().toISOString()
  const writeId = crypto.randomUUID()
  const params = [document, writeId, now, current.revision]
  const sessionCheck = options.sessionHash
    ? ` AND EXISTS (
    SELECT 1 FROM member_sessions WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?
  )`
    : ''
  if (options.sessionHash) params.push(options.sessionHash, now)
  const condition = options.condition ? ' AND (' + options.condition.sql + ')' : ''
  if (options.condition) params.push(...options.condition.params)
  const write = env.DB.prepare(
    `UPDATE workspace_state SET document = ?, revision = revision + 1,
    last_write = ?, updated_at = ? WHERE id = 1 AND revision = ?${sessionCheck}${condition}`,
  ).bind(...params)
  const automation = []
  // An anonymous visitor can supply an existing customer's email. The form
  // cannot authorize triggering customer messages, even with prior consent.
  const automationWorkspace = options.internalNotificationsOnly
    ? { ...workspace, rules: workspace.rules.filter((rule) => rule.channel === 'chat') }
    : workspace
  for (const event of triggeredEvents(current.workspace, workspace, writeId)) {
    if (options.skipProjectTriggers && event.trigger === 'project.created') continue
    automation.push(...(await prepareAutomationStatements(env, automationWorkspace, event, writeId)))
  }
  const retained =
    options.sessionHash && options.retainSessionFor
      ? { memberId: options.retainSessionFor, hash: options.sessionHash }
      : undefined
  const additional = [
    ...(await recordWrites(env, current, workspace, now, writeId)),
    ...workspace.files.flatMap((file) => {
      const previous = current.workspace.files.find((f) => f.id === file.id)
      if (!previous || previous.shared === file.shared) return []
      return [
        env.DB.prepare(
          `UPDATE workspace_files SET drive_shared=? WHERE id=? AND owner_id=? AND drive_shared IS NOT NULL AND EXISTS(SELECT 1 FROM workspace_state WHERE id=1 AND last_write=?)`,
        ).bind(+file.shared, file.id, file.ownerId, writeId),
        env.DB.prepare(
          'DELETE FROM file_shares WHERE file_id=? AND EXISTS(SELECT 1 FROM workspace_state WHERE id=1 AND last_write=?)',
        ).bind(file.id, writeId),
      ]
    }),
    ...automation,
    ...memberChanges(env, current.workspace, workspace, writeId, now, retained),
    ...(options.writes?.(writeId) ?? []),
  ]
  const result = additional.length ? (await env.DB.batch([write, ...additional]))[0] : await write.run()
  return result.meta.changes === 1
    ? {
        workspace,
        revision: current.revision + 1,
        contactCount:
          (current.contactCount ?? current.workspace.contacts.length) +
          workspace.contacts.length -
          current.workspace.contacts.length,
        dealCount:
          (current.dealCount ?? current.workspace.deals.length) +
          workspace.deals.length -
          current.workspace.deals.length,
      }
    : null
}

export async function mutateWorkspace(
  env: Env,
  update: (workspace: Workspace) => Partial<Workspace> | Promise<Partial<Workspace>>,
): Promise<WorkspaceState> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const current = await requireWorkspace(env)
    const patch = await update(current.workspace)
    if (!Object.keys(patch).length) return current
    const written = await writeWorkspace(env, current, { ...current.workspace, ...patch })
    if (written) return written
  }
  throw new HttpError(409, 'The workspace changed. Try again.')
}

export function integrationAccess(member?: Member) {
  return (section: Section) => member !== undefined && canAccess(member, section)
}
