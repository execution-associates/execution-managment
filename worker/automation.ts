import { Effect, Result } from 'effect'
import * as Fx from './effects'
import type { ContactChannel, Rule, Workspace } from '../src/model'
import {
  flowGroupOf,
  matchesStage,
  replyInboxAvailable,
  workflowConditionProblem,
} from '../src/workflow-conditions'
import {
  hasConsent,
  isChatWorkflowProvider,
  meetsWorkflowMinimum,
  normalizeRecipient,
  previewAutomation,
  recipientFor,
} from '../src/workflow-template'
import { ProviderError, getProviderStatus, sendMessage } from './providers'
import type { ProviderEnv } from './providers'
import { digest, toHex } from './http'
import {
  sendWorkflowWebhook,
  workflowWebhook,
  WorkflowWebhookRateLimit,
  type WorkflowChatEnv,
} from './workflow-chat'

export { normalizeRecipient, previewAutomation } from '../src/workflow-template'

export interface AutomationEnv extends ProviderEnv, WorkflowChatEnv {
  DB: D1Database
  AUTOMATION_SEND_ENABLED?: string
  AUTOMATION_PUBLIC_URL?: string
  AUTOMATION_UNSUBSCRIBE_SECRET?: string
  SOCIAL_PUBLISH_ENABLED?: string
}

export interface AutomationEvent {
  id: string
  trigger: Rule['trigger']
  contactId: string
  dealId?: string
  stageId?: string
  stageName?: string
  projectId?: string
  projectName?: string
  amount?: number
}

type Channel = Rule['channel']
type OutboxStatus = 'queued' | 'sending' | 'accepted' | 'skipped' | 'failed' | 'uncertain'

interface OutboxItem {
  id: string
  eventId: string
  ruleId: string
  ruleName: string
  contactId: string
  dealId: string | null
  stageId: string | null
  channel: Channel
  provider: Rule['provider']
  recipient: string
  subject: string
  body: string
  status: OutboxStatus
  dueAt: number
  createdAt: number
  updatedAt: number
  attempts: number
  providerId: string | null
  error: string | null
  chatFingerprint: string | null
  conditionFingerprint: string | null
  replyReceived: number | null
}

const outboxFields = `
  id, event_id AS eventId, rule_id AS ruleId, rule_name AS ruleName, contact_id AS contactId,
  deal_id AS dealId, stage_id AS stageId, channel, provider,
  recipient, subject, body, status, due_at AS dueAt, created_at AS createdAt,
  updated_at AS updatedAt, attempts, provider_id AS providerId, error, chat_fingerprint AS chatFingerprint,
  condition_fingerprint AS conditionFingerprint, reply_received AS replyReceived
`
const maxAttempts = 4
const leaseTimeoutMs = 10 * 60_000
const encoder = new TextEncoder()

function chatFingerprint(rule: Rule, webhook: URL | null) {
  return digest(
    JSON.stringify([
      rule.trigger,
      rule.stageId,
      rule.minimumAmount,
      rule.channel,
      rule.provider,
      rule.body,
      rule.delayMinutes,
      webhook?.href,
    ]),
  )
}

function siblingFilters(rule: Rule, workspace: Workspace) {
  const group = flowGroupOf(rule.id)
  return group
    ? workspace.rules.filter(
        (other) => !other.otherwise && other.trigger === rule.trigger && flowGroupOf(other.id) === group,
      )
    : []
}

function replyInbox(rule: Rule, workspace: Workspace) {
  return workspace.members.find((member) => member.id === rule.replyMemberId && replyInboxAvailable(member))
}

function conditionFingerprint(rule: Rule, workspace: Workspace) {
  if (!rule.excludeStage && !rule.otherwise && !rule.replyMode) return null
  const filters = (row: Rule) => [row.stageId, !!row.excludeStage, row.minimumAmount]
  return digest(
    JSON.stringify([
      rule.trigger,
      filters(rule),
      rule.otherwise ? siblingFilters(rule, workspace).map(filters) : null,
      rule.replyMode,
      rule.replyMemberId,
      rule.replyMode && replyInbox(rule, workspace)?.email,
      rule.delayMinutes,
    ]),
  )
}

// Commit this after the inbox insert in the same transaction. The position
// guard prevents webhook retries for older mail waking a newly scheduled step.
// No mailbox scans, message content or reply history are needed at dispatch.
export function recordWorkflowReply(
  env: Pick<AutomationEnv, 'DB'>,
  id: string,
  memberId: string,
  channel: ContactChannel,
  from: string,
) {
  const now = Date.now()
  return env.DB.prepare(
    `
    UPDATE automation_outbox SET reply_received=?, updated_at=?,
      due_at=CASE WHEN reply_mode='on-reply' THEN ? ELSE due_at END,
      status=CASE WHEN reply_mode='unless-reply' AND status='queued' THEN 'skipped' ELSE status END,
      error=CASE WHEN reply_mode='unless-reply' AND status='queued' THEN 'Stopped after an incoming message.' ELSE error END
    WHERE reply_member_id=? AND channel=? AND recipient=? AND status IN ('queued','sending')
      AND reply_received IS NULL AND (reply_mode='unless-reply' OR (reply_mode='on-reply' AND due_at>=? AND status='queued'))
      AND reply_after < (SELECT position FROM mailbox WHERE id=? AND member_id=? AND sent=0)
  `,
  ).bind(now, now, now, memberId, channel, normalizeRecipient(channel, from) ?? '', now, id, memberId)
}

export function prepareAutomationStatements(
  env: AutomationEnv,
  workspace: Workspace,
  event: AutomationEvent,
  writeId?: string,
): Effect.Effect<D1PreparedStatement[], Fx.RequestError> {
  return Effect.gen(function* () {
    const contact = workspace.contacts.find(({ id }) => id === event.contactId)
    const deal = workspace.deals.find(({ id }) => id === event.dealId)
    const stageId = event.stageId ?? deal?.stageId
    const stageName = event.stageName ?? workspace.stages.find(({ id }) => id === stageId)?.name
    const matches = (rule: Rule) =>
      matchesStage(rule, stageId) && meetsWorkflowMinimum(rule, deal, event.amount)
    const selected = (rule: Rule) => {
      if (!rule.otherwise) return matches(rule)
      // Pausing a step or declining consent never routes a person to another path.
      const others = siblingFilters(rule, workspace)
      return others.length > 0 && !others.some(matches)
    }
    const matchingRules = workspace.rules.filter(
      (rule) =>
        rule.enabled === true &&
        rule.trigger === event.trigger &&
        (contact || rule.channel === 'chat') &&
        selected(rule),
    )
    const now = Date.now()
    return yield* Fx.wait(
      Promise.all(
        matchingRules.map(async (rule) => {
          const preview = previewAutomation(rule, contact, deal, { ...event, stageName })
          const fingerprint =
            rule.channel === 'chat' && isChatWorkflowProvider(rule.provider)
              ? await chatFingerprint(rule, workflowWebhook(env, rule.provider))
              : null
          const delay = Number.isFinite(rule.delayMinutes)
            ? Math.min(525_600, Math.max(0, Math.floor(rule.delayMinutes)))
            : 0
          const reason =
            workflowConditionProblem(rule) ??
            preview.reason ??
            (rule.replyMode && !replyInbox(rule, workspace) ? 'The selected inbox is unavailable.' : null) ??
            (env.AUTOMATION_SEND_ENABLED === 'true' ? null : 'Workflow delivery is disabled.')
          const statement = env.DB.prepare(`
      INSERT INTO automation_outbox (
        id, event_id, rule_id, rule_name, contact_id, deal_id, stage_id, channel, provider, recipient, subject,
        body, status, due_at, created_at, updated_at, error, chat_fingerprint,
        condition_fingerprint, reply_mode, reply_member_id, reply_after
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        CASE WHEN ? IS NOT NULL THEN (SELECT coalesce(max(position),0) FROM mailbox) END
      WHERE (? IS NULL OR EXISTS (SELECT 1 FROM workspace_state WHERE id = 1 AND last_write = ?))
      ON CONFLICT (event_id, rule_id) DO NOTHING
    `)
          return statement.bind(
            crypto.randomUUID(),
            event.id,
            rule.id,
            rule.name,
            contact?.id ?? '',
            deal?.id ?? event.dealId ?? '',
            stageId ?? null,
            rule.channel,
            rule.provider,
            preview.recipient ?? '',
            preview.subject,
            preview.body,
            reason ? 'skipped' : 'queued',
            now + delay * 60_000,
            now,
            now,
            reason,
            fingerprint,
            await conditionFingerprint(rule, workspace),
            rule.replyMode ?? null,
            rule.replyMemberId ?? null,
            rule.replyMode ?? null,
            writeId ?? null,
            writeId ?? null,
          )
        }),
      ),
    )
  })
}

export function enqueueAutomation(
  env: AutomationEnv,
  workspace: Workspace,
  event: AutomationEvent,
): Effect.Effect<number, Fx.RequestError> {
  return Effect.gen(function* () {
    const statements = yield* prepareAutomationStatements(env, workspace, event)
    if (!statements.length) return 0
    const results = yield* Fx.query(() => env.DB.batch(statements))
    return results.reduce((count, result) => count + (result.meta.changes ?? 0), 0)
  })
}

export function listAutomationOutbox(
  env: AutomationEnv,
  { limit = 75, includeChat = true }: { limit?: number; includeChat?: boolean } = {},
) {
  return Effect.gen(function* () {
    const { results } = yield* Fx.query(() =>
      env.DB.prepare(
        `
    SELECT ${outboxFields} FROM automation_outbox
    WHERE (? OR (channel != 'chat' AND reply_mode IS NULL))
    ORDER BY created_at DESC, id DESC LIMIT ?
  `,
      )
        .bind(Number(includeChat), Math.max(1, Math.min(Math.floor(limit) || 75, 100)))
        .all<OutboxItem>(),
    )
    return results.map(
      ({
        body: _body,
        chatFingerprint: _fingerprint,
        conditionFingerprint: _conditions,
        replyReceived: _reply,
        dealId: _deal,
        stageId: _stage,
        ...item
      }) => item,
    )
  })
}

function saveOptOut(
  env: AutomationEnv,
  channel: ContactChannel,
  hash: string,
): Effect.Effect<void, Fx.RequestError> {
  return Effect.gen(function* () {
    yield* Fx.query(() =>
      env.DB.prepare(
        `
    INSERT INTO automation_opt_out (channel, recipient_hash, created_at)
    VALUES (?, ?, ?) ON CONFLICT (channel, recipient_hash) DO NOTHING
  `,
      )
        .bind(channel, hash, Date.now())
        .run(),
    )
  })
}

export function recordAutomationOptOut(
  env: AutomationEnv,
  channel: ContactChannel,
  recipient: string,
): Effect.Effect<boolean, Fx.RequestError> {
  return Effect.gen(function* () {
    const normalized = normalizeRecipient(channel, recipient)
    if (!normalized) return false
    yield* saveOptOut(env, channel, yield* Fx.wait(digest(normalized)))
    return true
  })
}

export function isAutomationOptedOut(
  env: AutomationEnv,
  channel: ContactChannel,
  recipient: string,
): Effect.Effect<boolean, Fx.RequestError> {
  return Effect.gen(function* () {
    const recipientHash = yield* Fx.wait(digest(recipient))
    return (
      (yield* Fx.query(() =>
        env.DB.prepare(
          `
    SELECT 1 FROM automation_opt_out WHERE channel = ? AND recipient_hash = ?
  `,
        )
          .bind(channel, recipientHash)
          .first(),
      )) !== null
    )
  })
}

function unsubscribeKey(secret: string): Effect.Effect<CryptoKey, Fx.RequestError> {
  return Effect.gen(function* () {
    return yield* Fx.wait(
      crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
        'sign',
        'verify',
      ]),
    )
  })
}

function unsubscribeUrl(
  env: AutomationEnv,
  channel: ContactChannel,
  recipient: string,
): Effect.Effect<string | undefined, Fx.RequestError> {
  return Effect.gen(function* () {
    if (!env.AUTOMATION_PUBLIC_URL || !env.AUTOMATION_UNSUBSCRIBE_SECRET) return undefined
    const base = URL.parse(env.AUTOMATION_PUBLIC_URL)
    if (!base || base.protocol !== 'https:')
      return yield* Effect.fail(new ProviderError('Workflow unsubscribe URL must use HTTPS.', 503))
    const url = new URL('/api/unsubscribe', base)
    const payload = `${channel}.${yield* Fx.wait(digest(recipient))}`
    const key = yield* unsubscribeKey(env.AUTOMATION_UNSUBSCRIBE_SECRET)
    const hex = toHex(yield* Fx.wait(crypto.subtle.sign('HMAC', key, encoder.encode(payload))))
    url.searchParams.set('token', `${payload}.${hex}`)
    return url.toString()
  })
}

export function acceptAutomationUnsubscribe(
  env: AutomationEnv,
  token: string,
  confirm: boolean,
): Effect.Effect<boolean, Fx.RequestError> {
  return Effect.gen(function* () {
    const parts = /^(email|sms)\.([0-9a-f]{64})\.([0-9a-f]{64})$/.exec(token)
    if (!parts || !env.AUTOMATION_UNSUBSCRIBE_SECRET) return false
    const [, channel, hash, signature] = parts
    const bytes = Uint8Array.from(signature.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16))
    const key = yield* unsubscribeKey(env.AUTOMATION_UNSUBSCRIBE_SECRET)
    const valid = yield* Fx.wait(
      crypto.subtle.verify('HMAC', key, bytes, encoder.encode(`${channel}.${hash}`)),
    )
    if (valid && confirm) yield* saveOptOut(env, channel as ContactChannel, hash)
    return valid
  })
}

function settle(
  env: AutomationEnv,
  item: OutboxItem,
  status: OutboxStatus,
  error: string | null,
  providerId: string | null = null,
  dueAt = item.dueAt,
) {
  return Effect.gen(function* () {
    yield* Fx.query(() =>
      env.DB.prepare(
        `
    UPDATE automation_outbox SET status = ?, error = ?, provider_id = ?, due_at = ?, updated_at = ?
    WHERE id = ? AND status = 'sending' AND attempts = ?
  `,
      )
        .bind(status, error, providerId, dueAt, Date.now(), item.id, item.attempts)
        .run(),
    )
  })
}

type DealCheck = 'eligible' | 'deal-deleted' | 'deal-changed'

// Rows queued before migration 0018 have no deal_id. Their event IDs still
// name the deal, project or payment that started them.
function queuedDealId(item: OutboxItem, workspace: Workspace): string | null {
  if (item.dealId !== null) return item.dealId || null
  const [kind, id] = item.eventId.split(':')
  if (!id) return null
  if (kind === 'deal' || kind === 'stage') return id
  if (kind === 'project') return workspace.projects.find((row) => row.id === id)?.dealId || null
  if (kind === 'stripe') return workspace.payments.find((row) => row.id === id)?.dealId || null
  return null
}

// A delayed deal workflow must still describe the deal when it is delivered:
// the deal exists, still sits in the rule's stage, has not left the stage that
// triggered it, and (for deal triggers) still belongs to the queued contact.
function checkQueuedDeal(
  env: AutomationEnv,
  item: OutboxItem,
  rule: Rule,
  workspace: Workspace,
): Effect.Effect<DealCheck, Fx.RequestError> {
  return Effect.gen(function* () {
    const dealId = queuedDealId(item, workspace)
    if (!dealId) {
      // A stage-filtered rule always needs a deal. A legacy stage_changed row
      // whose event ID cannot be read is skipped rather than guessed.
      return rule.stageId || rule.trigger === 'deal.stage_changed' ? 'deal-deleted' : 'eligible'
    }
    const deal = workspace.deals.find(({ id }) => id === dealId)
    if (!deal) return 'deal-deleted'
    if (!matchesStage(rule, deal.stageId) || (rule.otherwise && item.stageId !== deal.stageId))
      return 'deal-changed'
    if (
      (rule.trigger === 'deal.stage_changed' || rule.trigger === 'deal.created') &&
      item.channel !== 'chat' &&
      deal.contactId !== item.contactId
    )
      return 'deal-changed'
    if (rule.trigger === 'deal.stage_changed') {
      if (item.stageId && deal.stageId !== item.stageId) return 'deal-changed'
      // Leaving the stage and coming back queues a newer event for the same
      // rule. Deliver only the newest one, so the deal gets one follow-up.
      const prefix = `stage:${dealId}:`
      const newer = yield* Fx.query(() =>
        env.DB.prepare(
          `
      SELECT 1 FROM automation_outbox
      WHERE rule_id = ? AND id != ? AND created_at > ?
        AND (deal_id = ? OR (deal_id IS NULL AND substr(event_id, 1, ?) = ?))
      LIMIT 1
    `,
        )
          .bind(rule.id, item.id, item.createdAt, dealId, prefix.length, prefix)
          .first(),
      )
      if (newer) return 'deal-changed'
    }
    return 'eligible'
  })
}

const dealSkipReason: Record<Exclude<DealCheck, 'eligible'>, string> = {
  'deal-deleted': 'The deal was deleted before delivery.',
  'deal-changed': 'The deal left the workflow stage or changed before delivery.',
}

class DealSkip {
  constructor(readonly reason: string) {}
}

function sendOutboxItem(
  env: AutomationEnv,
  item: OutboxItem,
  workspace: Workspace,
  configured: ReturnType<typeof getProviderStatus>,
) {
  return Effect.gen(function* () {
    const rule = workspace.rules.find(({ id }) => id === item.ruleId)
    if (!rule?.enabled || rule.channel !== item.channel || rule.provider !== item.provider) return null
    if (item.conditionFingerprint !== (yield* Fx.wait(conditionFingerprint(rule, workspace))))
      return new DealSkip('Workflow conditions or the selected inbox changed before delivery.')
    if (rule.replyMode === 'on-reply' && item.replyReceived === null)
      return new DealSkip('No incoming message before the reply deadline.')
    const dealCheck = yield* checkQueuedDeal(env, item, rule, workspace)
    if (dealCheck !== 'eligible') return new DealSkip(dealSkipReason[dealCheck])
    const contact = workspace.contacts.find(({ id }) => id === item.contactId)
    if (item.channel === 'chat') {
      if (!isChatWorkflowProvider(item.provider) || (item.contactId && !contact)) return null
      const webhook = workflowWebhook(env, item.provider)
      if (!webhook)
        return yield* Effect.fail(
          new ProviderError('The chat provider is missing valid server configuration.', 503),
        )
      if (item.chatFingerprint !== (yield* Fx.wait(chatFingerprint(rule, webhook)))) return null
      return yield* Fx.wait(sendWorkflowWebhook(webhook, item.provider, item.body))
    }
    if (
      !contact ||
      !hasConsent(item.channel, contact) ||
      recipientFor(item.channel, contact) !== item.recipient ||
      (yield* isAutomationOptedOut(env, item.channel, item.recipient))
    )
      return null

    if (isChatWorkflowProvider(item.provider) || !configured[item.provider])
      return yield* Effect.fail(
        new ProviderError('The selected provider is missing its Worker configuration.', 503),
      )

    const unsubscribe = yield* unsubscribeUrl(env, item.channel, item.recipient)
    const body = unsubscribe ? `${item.body}\n\nOpt out: ${unsubscribe}` : item.body
    if (item.channel === 'sms' && body.length > 1_600)
      return yield* Effect.fail(
        new ProviderError('The SMS with its unsubscribe link exceeds 1,600 characters.', 400),
      )
    if (
      rule.replyMode === 'unless-reply' &&
      (item.replyReceived !== null ||
        (yield* Fx.query(() =>
          env.DB.prepare('SELECT 1 FROM automation_outbox WHERE id=? AND reply_received IS NOT NULL')
            .bind(item.id)
            .first(),
        )))
    )
      return new DealSkip('Stopped after an incoming message.')
    return yield* Fx.wait(
      sendMessage(env, item.provider, {
        id: item.id,
        to: item.recipient,
        body,
        subject: item.subject,
        ...(item.channel === 'email' && unsubscribe ? { unsubscribeUrl: unsubscribe } : {}),
      }),
    )
  })
}

export function dispatchAutomation(
  env: AutomationEnv,
  workspace: Workspace,
  options: {
    limit?: number
    readWorkspace?: (contactId: string, dealId: string | null) => Promise<Workspace>
  } = {},
) {
  return Effect.gen(function* () {
    const count = { accepted: 0, skipped: 0, failed: 0, uncertain: 0, retried: 0 }
    const now = Date.now()
    yield* Fx.query(() =>
      env.DB.prepare(
        `
    UPDATE automation_outbox SET status = 'uncertain', error = 'The previous attempt did not finish.', updated_at = ?
    WHERE status = 'sending' AND updated_at < ?
  `,
      )
        .bind(now, now - leaseTimeoutMs)
        .run(),
    )
    if (env.AUTOMATION_SEND_ENABLED !== 'true') return count
    const configured = getProviderStatus(env)
    const { results } = yield* Fx.query(() =>
      env.DB.prepare(
        `
    SELECT ${outboxFields} FROM automation_outbox WHERE status = 'queued' AND due_at <= ?
    ORDER BY due_at, created_at LIMIT ?
  `,
      )
        .bind(now, Math.max(1, Math.min(Math.floor(options.limit ?? 5) || 5, 20)))
        .all<OutboxItem>(),
    )

    for (const item of results) {
      const currentWorkspace = options.readWorkspace
        ? yield* Fx.wait(options.readWorkspace(item.contactId, item.dealId))
        : workspace
      const claimed = yield* Fx.query(() =>
        env.DB.prepare(
          `
      UPDATE automation_outbox SET status = 'sending', attempts = attempts + 1, updated_at = ?
      WHERE id = ? AND status = 'queued' AND due_at <= ?
      RETURNING attempts, reply_received AS replyReceived
    `,
        )
          .bind(now, item.id, now)
          .first<{ attempts: number; replyReceived: number | null }>(),
      )
      if (!claimed) continue
      item.attempts = claimed.attempts
      item.replyReceived = claimed.replyReceived

      let result: Effect.Success<ReturnType<typeof sendOutboxItem>>
      const deliveryResult = yield* Effect.result(sendOutboxItem(env, item, currentWorkspace, configured))
      if (Result.isFailure(deliveryResult)) {
        const error = deliveryResult.failure

        if (error instanceof ProviderError && error.kind === 'retry' && item.attempts < maxAttempts) {
          const backoff = 60_000 * 2 ** (item.attempts - 1)
          const providerDelay = error instanceof WorkflowWebhookRateLimit ? error.retryAfterMs : 0
          const retryAt = Date.now() + Math.max(backoff, providerDelay)
          yield* settle(env, item, 'queued', error.message, null, retryAt)
          count.retried++
          continue
        }
        const status = error instanceof ProviderError && error.kind !== 'uncertain' ? 'failed' : 'uncertain'
        yield* settle(
          env,
          item,
          status,
          error instanceof ProviderError ? error.message : 'Delivery outcome is unknown.',
        )
        count[status]++
        continue
      } else {
        result = deliveryResult.success
      }
      if (!result || result instanceof DealSkip) {
        const reason =
          result instanceof DealSkip
            ? result.reason
            : item.channel === 'chat'
              ? 'The workflow, destination, or linked contact changed before delivery.'
              : 'The workflow or recipient no longer meets sending requirements.'
        yield* settle(env, item, 'skipped', reason)
        count.skipped++
        continue
      }
      yield* settle(env, item, 'accepted', null, result.providerId)
      count.accepted++
    }
    return count
  })
}
