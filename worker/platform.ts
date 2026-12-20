import { Effect } from 'effect'
import type { AuthFactory, Sessions } from './better-auth'
import { attempt, Bindings, guard, query, run } from './effects'
import { emptyWorkspace, type Member, type Section, type Snapshot, type Workspace } from '../src/model'
import { adminId, canAccess, scopeWorkspace, sections, validateWorkspace } from './access'
import { type AutomationEnv, type AutomationEvent, prepareAutomationStatements } from './automation'
import { HttpError } from './http'

import { loadState, recordWrites, totals } from './records'
export { canAccess } from './access'

export interface Env extends AutomationEnv {
  RUNTIME_HOST?: 'Cloudflare' | 'VM'
  DB: D1Database
  FILES: R2Bucket
  FILE_ADOPTION_PREFIX?: string
  ASSETS?: Fetcher
  ENVIRONMENT?: string
  ADMIN_TOKEN?: string
  BETTER_AUTH_SECRET?: string
  ACCESS_TEAM_DOMAIN?: string
  ACCESS_AUD?: string
  authFactory?: AuthFactory
  sessions?: Sessions
  FIRST_ADMIN_SETUP?: string
  ADMIN_EMAIL?: string
  DEV_TOKEN?: string
  MCP_TOKEN?: string
  MCP_SCOPES?: string
  MCP_ORIGIN?: string
  INBOUND_EMAIL_SECRET?: string
  INBOX_SEND_DOMAIN?: string
  PUBLIC_URL?: string
  WEBSITE_ORIGIN?: string
  DIAGNOSTICS_URL?: string
  META_APP_SECRET?: string
  META_VERIFY_TOKEN?: string
  META_PAGE_ID?: string
  META_PAGE_TOKEN?: string
  SUPPORT_TOKEN?: string
  SUPPORT_INBOX_EMAIL?: string
  SUPPORT_SMS_ENABLED?: string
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
}

export const loadWorkspace = Effect.fn('Workspace.load')(function* () {
  return yield* loadState(yield* Bindings)
})

export const requireWorkspaceEffect = Effect.fn('Workspace.require')(function* () {
  const state = yield* loadWorkspace()
  if (!state) return yield* new HttpError(409, 'Sign in as the administrator to initialize the workspace.')
  return state
})

export const initializeWorkspaceEffect = Effect.fn('Workspace.initialize')(function* () {
  const env = yield* Bindings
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
  yield* query(() =>
    env.DB.prepare(
      `INSERT INTO workspace_state (id, document, revision, last_write, updated_at)
    VALUES (1, ?, 0, ?, ?) ON CONFLICT(id) DO NOTHING`,
    )
      .bind(JSON.stringify(initial), crypto.randomUUID(), new Date().toISOString())
      .run(),
  )
  return yield* requireWorkspaceEffect()
})

export const fullSnapshotEffect = Effect.fn('Workspace.snapshot')(function* (
  state: WorkspaceState,
  member: Member,
) {
  const base = snapshot(state, member)
  const env = yield* Bindings
  if (canAccess(member, 'Files')) {
    base.fileCount =
      (yield* query(() =>
        env.DB.prepare(
          'SELECT count(*) AS n FROM workspace_files WHERE drive_shared=1 OR (drive_shared=0 AND owner_id=?)',
        )
          .bind(member.id)
          .first<number>('n'),
      )) ?? 0
  }
  if (!state.embedded && canAccess(member, 'Pipeline')) base.dealTotals = yield* totals(env, member)
  return base
})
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
  previous: Member[],
  next: Member[],
  writeId: string,
  now: string,
  retained?: { memberId: string; hash: string },
) {
  const members = new Map(next.map((member) => [member.id, member]))
  const identityChanged: string[] = []
  const revoke: string[] = []
  const disconnect: string[] = []
  const resetKeys: string[] = []
  for (const before of previous) {
    const after = members.get(before.id)
    const changed = !after || after.email.trim().toLowerCase() !== before.email.trim().toLowerCase()
    if (changed) identityChanged.push(before.id)
    if (
      changed ||
      (!after?.active && before.active) ||
      before.role !== after?.role ||
      before.access.some((section) => !after?.access.includes(section))
    )
      resetKeys.push(before.id)
    if (
      before.role !== after?.role ||
      JSON.stringify(before.agentAccess ?? []) !== JSON.stringify(after?.agentAccess ?? [])
    )
      disconnect.push(before.id)
    if (changed || (before.active && !after?.active)) revoke.push(before.id)
  }
  if (!revoke.length && !disconnect.length && !resetKeys.length) return []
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
        'DELETE FROM member_mcp WHERE member_id IN (SELECT value FROM json_each(?)) ' + guarded,
      ).bind(JSON.stringify(resetKeys), writeId),
    )
  if (!revoke.length) return resetAI
  const revoked = JSON.stringify(revoke)
  const retainedMember =
    retained && identityChanged.includes(retained.memberId) ? members.get(retained.memberId) : undefined
  const retainedHash = retained && retainedMember?.active ? retained.hash : ''
  const writes = [
    ...resetAI,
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
  if (identityChanged.length) {
    // Never carry a linked Cloudflare subject to a reassigned address. The
    // administrator editing their own address keeps the current signed session.
    writes.push(
      env.DB.prepare(
        'DELETE FROM auth_account WHERE userId IN (SELECT value FROM json_each(?)) ' + guarded,
      ).bind(JSON.stringify(identityChanged), writeId),
    )
    if (reset.length)
      writes.push(
        env.DB.prepare('DELETE FROM auth_user WHERE id IN (SELECT value FROM json_each(?)) ' + guarded).bind(
          JSON.stringify(reset),
          writeId,
        ),
      )
    if (retainedHash && retainedMember)
      writes.push(
        env.DB.prepare(
          'UPDATE auth_user SET email=?, emailVerified=0, updatedAt=? WHERE id=? ' + guarded,
        ).bind(retainedMember.email.trim().toLowerCase(), now, retainedMember.id, writeId),
      )
  }
  if (reset.length)
    writes.push(
      env.DB.prepare(
        `DELETE FROM member_credentials
    WHERE member_id IN (SELECT value FROM json_each(?)) ${guarded}`,
      ).bind(JSON.stringify(reset), writeId),
    )
  return writes
}

interface WriteOptions {
  sessionHash?: string
  internalNotificationsOnly?: boolean
  // Internal deal-review projects must never start customer or team workflows.
  skipProjectTriggers?: boolean
  retainSessionFor?: string
  // Trusted server-side SQL only. Bind all data through params.
  condition?: { sql: string; params: (string | number)[] }
  writes?: (writeId: string) => D1PreparedStatement[]
}

export const writeWorkspaceEffect = Effect.fn('Workspace.write')(function* (
  current: WorkspaceState,
  workspace: Workspace,
  options: WriteOptions = {},
) {
  const env = yield* Bindings
  yield* guard(() => validateWorkspace(workspace))
  const document = JSON.stringify({ ...workspace, contacts: [], deals: [], files: [] })
  const documentSize = new TextEncoder().encode(document).byteLength
  if (options.internalNotificationsOnly && documentSize > 1_200_000)
    return yield* new HttpError(
      503,
      'Online inquiries are temporarily unavailable. Please contact the business directly.',
    )
  if (documentSize > 1_500_000)
    return yield* new HttpError(413, 'The workspace exceeds its document size limit.')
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
    automation.push(...(yield* prepareAutomationStatements(env, automationWorkspace, event, writeId)))
  }
  const retained =
    options.sessionHash && options.retainSessionFor
      ? { memberId: options.retainSessionFor, hash: options.sessionHash }
      : undefined
  const sharing: D1PreparedStatement[] = []
  if (workspace.files !== current.workspace.files && workspace.files.length) {
    const previous = new Map(current.workspace.files.map((file) => [file.id, file.shared]))
    for (const file of workspace.files) {
      if (!previous.has(file.id) || previous.get(file.id) === file.shared) continue
      sharing.push(
        env.DB.prepare(
          `UPDATE workspace_files SET drive_shared=? WHERE id=? AND owner_id=? AND drive_shared IS NOT NULL
         AND EXISTS(SELECT 1 FROM workspace_state WHERE id=1 AND last_write=?)`,
        ).bind(+file.shared, file.id, file.ownerId, writeId),
      )
    }
  }
  const additional = [
    ...(yield* recordWrites(env, current, workspace, now, writeId)),
    ...sharing,
    ...automation,
    ...memberChanges(env, current.workspace.members, workspace.members, writeId, now, retained),
    ...(options.writes?.(writeId) ?? []),
  ]
  const result = additional.length
    ? (yield* query(() => env.DB.batch([write, ...additional])))[0]
    : yield* query(() => write.run())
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
})

type Update = (workspace: Workspace) => Partial<Workspace> | Promise<Partial<Workspace>>

export const mutateWorkspaceEffect = Effect.fn('Workspace.mutate')(function* (update: Update) {
  for (let retry = 0; retry < 4; retry++) {
    const current = yield* requireWorkspaceEffect()
    const patch = yield* attempt(async () => update(current.workspace))
    if (!Object.keys(patch).length) return current
    const written = yield* writeWorkspaceEffect(current, { ...current.workspace, ...patch })
    if (written) return written
  }
  return yield* new HttpError(409, 'The workspace changed. Try again.')
})

// JS storage fixtures and host callbacks use the same programs as authenticated routes.
export const readWorkspace = (env: Env) => run(Effect.provideService(loadWorkspace(), Bindings, env))
export const requireWorkspace = (env: Env) =>
  run(Effect.provideService(requireWorkspaceEffect(), Bindings, env))
export const initializeWorkspace = (env: Env) =>
  run(Effect.provideService(initializeWorkspaceEffect(), Bindings, env))
export const writeWorkspace = (
  env: Env,
  current: WorkspaceState,
  workspace: Workspace,
  options?: WriteOptions,
) => run(Effect.provideService(writeWorkspaceEffect(current, workspace, options), Bindings, env))
export const mutateWorkspace = (env: Env, update: Update) =>
  run(Effect.provideService(mutateWorkspaceEffect(update), Bindings, env))

export function integrationAccess(member?: Member) {
  return (section: Section) => member !== undefined && canAccess(member, section)
}
