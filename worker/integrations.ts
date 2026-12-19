import { directKeys, directNetworks, isDirect } from '../src/providers'
import { checkDirect, directAccounts, submitDirect } from './direct-social'
import type { Payment, Rule, Section, SocialPost, Workspace } from '../src/model'
import * as adaptlypost from './adaptlypost'
import * as robinreach from './robinreach'
import { isSocialPlatform, socialPostError, type SocialAccount } from '../src/social'
import {
  isWorkflowChannel,
  isWorkflowProvider,
  isWorkflowTrigger,
  validatesMinimumAmount,
} from '../src/workflow-template'
import {
  acceptAutomationUnsubscribe,
  isAutomationOptedOut,
  listAutomationOutbox,
  normalizeRecipient,
  previewAutomation,
  recordAutomationOptOut,
} from './automation'
import type { AutomationEnv } from './automation'
import { hostedSocialMediaError } from './social-media'
import { workflowChatStatus } from './workflow-chat'
import { HttpError, digest, isObject, json, readJsonObject, requireSameOrigin, requiredText } from './http'
import {
  ProviderError,
  createStripeCheckout,
  getProviderStatus,
  publishLinkedIn,
  verifyStripePayment,
} from './providers'
import {
  checkZernioPost,
  getTikTokOptions,
  listZernioAccounts,
  prepareZernioPost,
  submitZernioPost,
} from './social-provider'

type UpdateWorkspace = (
  update: (workspace: Workspace) => Partial<Workspace> | Promise<Partial<Workspace>>,
) => Promise<unknown>

export interface IntegrationDependencies {
  readWorkspace(contactIds?: string[], dealIds?: string[]): Promise<Workspace>
  readScopedWorkspace(contactIds?: string[], dealIds?: string[]): Promise<Workspace>
  updateWorkspace: UpdateWorkspace
  canAccess(section: Section): boolean
  isAdmin: boolean
  inboxSending?: boolean
  inboxSmsReceiving?: boolean
}

const integrationPaths = new Set([
  '/api/checkout',
  '/api/stripe/webhook',
  '/api/unsubscribe',
  '/api/integrations',
  '/api/integrations/social/accounts',
  '/api/integrations/social/tiktok-options',
  '/api/outbox',
  '/api/automation/preview',
  '/api/automation/opt-out',
])
const dayMs = 24 * 60 * 60_000

function requireSection(deps: IntegrationDependencies, section: Section) {
  if (!deps.canAccess(section)) throw new HttpError(403, 'You do not have access to this section.')
}

function requireMethod(request: Request, ...methods: string[]) {
  if (!methods.includes(request.method)) throw new HttpError(405, 'Method unavailable for this endpoint.')
}

function providerErrorToHttp(error: unknown): never {
  if (error instanceof ProviderError) throw new HttpError(error.status, error.message)
  throw error
}

async function createCheckout(request: Request, env: AutomationEnv, deps: IntegrationDependencies) {
  requireSection(deps, 'Payments')
  const input = await readJsonObject(request)
  const dealId = requiredText(input.dealId, 'deal', 100)
  const amount = input.amount
  if (
    typeof amount !== 'number' ||
    !Number.isFinite(amount) ||
    Math.abs(amount * 100 - Math.round(amount * 100)) > 0.000001
  ) {
    throw new HttpError(400, 'Enter a valid payment amount in dollars and cents.')
  }
  const workspace = await deps.readScopedWorkspace([], [dealId])
  const deal = workspace.deals.find(({ id }) => id === dealId)
  if (!deal) throw new HttpError(404, 'Deal unavailable.')
  const contact = (await deps.readWorkspace([deal.contactId])).contacts.find(
    ({ id }) => id === deal.contactId,
  )
  if (!contact) throw new HttpError(400, 'Add a contact to this deal before creating a payment link.')

  const previous = workspace.payments
    .filter(
      (payment) => payment.dealId === dealId && payment.contactId === contact.id && payment.amount === amount,
    )
    .sort((first, second) => second.createdAt.localeCompare(first.createdAt))[0]
  if (
    previous?.status === 'pending' &&
    previous.url &&
    Date.now() - Date.parse(previous.createdAt) < dayMs - 60_000
  ) {
    return json({ id: previous.id, url: previous.url })
  }
  const amountCents = Math.round(amount * 100)
  const requestId =
    input.requestId === undefined ? '' : requiredText(input.requestId, 'request identifier', 100)
  const key = await digest(JSON.stringify([deal.id, contact.id, amountCents, previous?.id ?? '', requestId]))
  const done = new URL('/?checkout=success', request.url)
  const canceled = new URL('/?checkout=canceled', request.url)
  let session: Awaited<ReturnType<typeof createStripeCheckout>>
  try {
    session = await createStripeCheckout(env, {
      idempotencyKey: key,
      dealId: deal.id,
      contactId: contact.id,
      description: deal.title,
      amountCents,
      customerEmail: normalizeRecipient('email', contact.email) ?? undefined,
      successUrl: done.toString(),
      cancelUrl: canceled.toString(),
    })
  } catch (error) {
    providerErrorToHttp(error)
  }
  const payment: Payment = {
    id: session.id,
    dealId: deal.id,
    contactId: contact.id,
    amount: amountCents / 100,
    status: 'pending',
    url: session.url,
    createdAt: new Date().toISOString(),
  }
  await deps.updateWorkspace(({ payments }) => {
    const existing = payments.find(({ id }) => id === payment.id)
    if (existing?.url) return {}
    if (existing)
      return {
        payments: payments.map((item) => (item.id === payment.id ? { ...item, url: payment.url } : item)),
      }
    return { payments: [...payments, payment] }
  })
  return json(session, 201)
}

async function recordStripeWebhook(request: Request, env: AutomationEnv, deps: IntegrationDependencies) {
  let received: Awaited<ReturnType<typeof verifyStripePayment>>
  try {
    received = await verifyStripePayment(env, request)
  } catch (error) {
    providerErrorToHttp(error)
  }
  if (!received) return json({ ok: true })
  const payment = received
  if (payment.currency !== 'usd') throw new HttpError(400, 'Unexpected Stripe Checkout currency.')
  await deps.updateWorkspace((workspace) => {
    const existing = workspace.payments.find(({ id }) => id === payment.sessionId)
    if (existing) {
      if (
        existing.dealId !== payment.dealId ||
        (existing.contactId && existing.contactId !== payment.contactId) ||
        Math.round(existing.amount * 100) !== payment.amountCents
      ) {
        throw new HttpError(409, 'Stripe Checkout payment does not match its CRM record.')
      }
      // A paid record is final; a late or replayed expiry/failure event must never downgrade it.
      if (existing.status === 'paid' || (payment.status === 'failed' && existing.status === 'failed'))
        return {}
      return {
        payments: workspace.payments.map((item) =>
          item.id === payment.sessionId
            ? payment.status === 'paid'
              ? { ...item, contactId: payment.contactId, status: 'paid' }
              : { ...item, status: 'failed' }
            : item,
        ),
      }
    }
    // An expired or failed session with no CRM record has nothing to update.
    if (payment.status === 'failed') return {}
    return {
      payments: [
        ...workspace.payments,
        {
          id: payment.sessionId,
          dealId: payment.dealId,
          contactId: payment.contactId,
          amount: payment.amountCents / 100,
          status: 'paid',
          url: '',
          createdAt: new Date().toISOString(),
        },
      ],
    }
  })
  return json({ ok: true })
}

function unsubscribePage(message: string, token?: string): Response {
  const form = token
    ? `<form method="post" action="/api/unsubscribe?token=${token}"><button type="submit">Unsubscribe</button></form>`
    : ''
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>Unsubscribe</title>
    <main><h1>Unsubscribe</h1><p>${message}</p>${form}</main></html>`,
    {
      headers: {
        'Cache-Control': 'no-store',
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'none'; form-action 'self'; frame-ancestors 'none'",
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
      },
    },
  )
}

async function handleUnsubscribe(request: Request, env: AutomationEnv, url: URL): Promise<Response> {
  requireMethod(request, 'GET', 'POST')
  const token = url.searchParams.get('token') ?? ''
  const confirm = request.method === 'POST'
  if (!(await acceptAutomationUnsubscribe(env, token, confirm))) {
    throw new HttpError(400, 'This unsubscribe link is invalid.')
  }
  if (confirm) return unsubscribePage('Your opt-out has been recorded.')
  return unsubscribePage('Confirm to stop receiving automated messages on this channel.', token)
}

async function handlePreview(request: Request, env: AutomationEnv, deps: IntegrationDependencies) {
  requireSection(deps, 'Workflows')
  const input = await readJsonObject(request, 65_536)
  const workspace = await deps.readScopedWorkspace(
    typeof input.contactId === 'string' ? [input.contactId] : [],
    typeof input.dealId === 'string' ? [input.dealId] : [],
  )
  const draft = input.rule
  let rule = workspace.rules.find(({ id }) => id === input.ruleId)
  if (isObject(draft)) {
    const { channel, provider, subject, body, minimumAmount } = draft
    const trigger = draft.trigger ?? 'contact.created'
    if (
      !isWorkflowChannel(channel) ||
      !isWorkflowProvider(channel, provider) ||
      !isWorkflowTrigger(trigger) ||
      !validatesMinimumAmount(trigger, minimumAmount) ||
      typeof subject !== 'string' ||
      typeof body !== 'string'
    )
      throw new HttpError(400, 'Enter a valid workflow preview.')
    rule = {
      ...rule,
      id: '',
      name: '',
      trigger,
      stageId: typeof draft.stageId === 'string' ? draft.stageId : '',
      minimumAmount: typeof minimumAmount === 'number' ? minimumAmount : undefined,
      delayMinutes: 0,
      enabled: false,
      channel,
      provider,
      subject,
      body,
    } satisfies Rule
  }
  if (!rule) throw new HttpError(404, 'Workflow unavailable.')
  if (rule.channel === 'chat' && !deps.isAdmin)
    throw new HttpError(403, 'Only administrators can preview team chat workflows.')
  const contactId =
    rule.channel === 'chat' && !input.contactId ? '' : requiredText(input.contactId, 'contact', 100)
  const contact = workspace.contacts.find(({ id }) => id === contactId)
  if (contactId && !contact) throw new HttpError(404, 'Contact unavailable.')
  const deal = workspace.deals.find(({ id }) => id === input.dealId)
  const stageName = workspace.stages.find(({ id }) => id === (rule.stageId || deal?.stageId))?.name
  const preview = previewAutomation(rule, contact, deal, {
    stageName,
    projectId: typeof input.projectId === 'string' ? input.projectId : undefined,
    projectName: typeof input.projectName === 'string' ? input.projectName : undefined,
    amount: typeof input.amount === 'number' && Number.isFinite(input.amount) ? input.amount : undefined,
  })
  const optedOut =
    rule.channel !== 'chat' &&
    !!preview.recipient &&
    (await isAutomationOptedOut(env, rule.channel, preview.recipient))
  return json({
    ...preview,
    optedOut,
    ...(optedOut ? { eligible: false, reason: 'This recipient has opted out of this channel.' } : {}),
  })
}

export async function handleIntegrations(
  request: Request,
  env: AutomationEnv,
  dependencies?: IntegrationDependencies,
): Promise<Response | undefined> {
  const url = new URL(request.url)
  if (!integrationPaths.has(url.pathname)) return undefined
  if (url.pathname === '/api/unsubscribe') return handleUnsubscribe(request, env, url)
  if (!dependencies) throw new HttpError(401, 'Sign in to access integrations.')
  if (url.pathname === '/api/stripe/webhook') {
    requireMethod(request, 'POST')
    return recordStripeWebhook(request, env, dependencies)
  }
  if (request.method === 'POST') requireSameOrigin(request)

  switch (url.pathname) {
    case '/api/integrations':
      requireMethod(request, 'GET')
      return json({
        inboxSending: Boolean(dependencies.inboxSending),
        inboxSmsReceiving: Boolean(dependencies.inboxSmsReceiving),
        automationEnabled: env.AUTOMATION_SEND_ENABLED === 'true',
        workflowChat: workflowChatStatus(env),
        socialEnabled: env.SOCIAL_PUBLISH_ENABLED === 'true',
        unsubscribeEnabled: Boolean(env.AUTOMATION_PUBLIC_URL && env.AUTOMATION_UNSUBSCRIBE_SECRET),
        configured: getProviderStatus(env),
      })
    case '/api/integrations/social/accounts':
      requireMethod(request, 'GET')
      requireSection(dependencies, 'Social')
      return json(await publishingAccounts(env))
    case '/api/integrations/social/tiktok-options': {
      requireMethod(request, 'GET')
      requireSection(dependencies, 'Social')
      const account = requiredText(url.searchParams.get('accountId'), 'account', 100)
      const media = url.searchParams.get('mediaType')
      if (media !== 'image' && media !== 'video') throw new HttpError(400, 'Choose a TikTok media format.')
      try {
        return json(await getTikTokOptions(env, account, media))
      } catch (error) {
        providerErrorToHttp(error)
      }
    }
    case '/api/outbox': {
      requireMethod(request, 'GET')
      requireSection(dependencies, 'Workflows')
      const items = await listAutomationOutbox(env, { includeChat: dependencies.isAdmin })
      if (dependencies.isAdmin) return json({ items })
      const contacts = new Set(
        (await dependencies.readScopedWorkspace(items.map((i) => i.contactId))).contacts.map(({ id }) => id),
      )
      return json({ items: items.filter(({ contactId }) => contacts.has(contactId)) })
    }
    case '/api/automation/preview':
      requireMethod(request, 'POST')
      return handlePreview(request, env, dependencies)
    case '/api/automation/opt-out': {
      requireMethod(request, 'POST')
      requireSection(dependencies, 'Contacts')
      const input = await readJsonObject(request)
      const recipient = requiredText(input.recipient, 'recipient', 254)
      if (input.channel !== 'email' && input.channel !== 'sms')
        throw new HttpError(400, 'Choose email or SMS.')
      if (!(await recordAutomationOptOut(env, input.channel, recipient)))
        throw new HttpError(400, 'Enter a valid recipient.')
      return json({ ok: true })
    }
    case '/api/checkout':
      requireMethod(request, 'POST')
      return createCheckout(request, env, dependencies)
    default:
      return undefined
  }
}

interface SocialOutcome {
  postId: string
  status: 'publishing' | 'published' | 'failed' | 'review'
  url: string | null
  error: string | null
  providerPostId?: string
}

interface SocialAttempt extends SocialOutcome {
  fingerprint: string
  updatedAt?: number
}

function socialFingerprint(post: SocialPost) {
  const detail = [post.provider, post.accountId, post.mediaUrl, post.mediaApproved, post.tiktok]
  return digest(
    JSON.stringify([
      post.text,
      post.scheduledAt,
      post.platform,
      post.fileId,
      ...(detail.some((part) => part !== undefined) ? detail : []),
    ]),
  )
}

function applySocialOutcome(post: SocialPost, outcome: SocialOutcome): SocialPost {
  const { url: _oldUrl, error: _oldError, ...data } = post
  return {
    ...data,
    status: outcome.status,
    ...(outcome.url ? { url: outcome.url } : {}),
    ...(outcome.error ? { error: outcome.error } : {}),
  }
}

const socialAttemptColumns = `
  post_id AS postId, fingerprint, url, error, provider_post_id AS providerPostId, updated_at AS updatedAt,
  CASE WHEN status = 'sending' THEN 'publishing' ELSE status END AS status
`

async function recordSocialOutcome(env: AutomationEnv, outcome: SocialAttempt) {
  const result = await env.DB.prepare(
    `
    UPDATE social_publish_attempts
    SET status = ?, url = ?, error = ?, updated_at = ?, provider_post_id = ?
    WHERE post_id = ? AND fingerprint = ? AND status = 'sending'
    RETURNING post_id
  `,
  )
    .bind(
      outcome.status === 'publishing' ? 'sending' : outcome.status,
      outcome.url,
      outcome.error,
      Date.now(),
      outcome.providerPostId ?? null,
      outcome.postId,
      outcome.fingerprint,
    )
    .first()
  return Boolean(result)
}

export async function publishingAccounts(env: AutomationEnv) {
  const sources = [
    ...directKeys.map((k) => [k, directNetworks[k], directAccounts(env, k)] as const),
    ['zernio', 'Zernio', listZernioAccounts(env)],
    [
      'adaptlypost',
      'AdaptlyPost',
      env.ADAPTLYPOST_API_KEY ? adaptlypost.listAccounts(env.ADAPTLYPOST_API_KEY) : Promise.resolve([]),
    ],
    [
      'robinreach',
      'RobinReach',
      env.ROBINREACH_API_KEY ? robinreach.listAccounts(env.ROBINREACH_API_KEY) : Promise.resolve([]),
    ],
  ] as const
  const accounts: SocialAccount[] = []
  const errors: string[] = []
  const result = await Promise.allSettled(sources.map((source) => source[2]))
  result.forEach((r, i) => {
    const [provider, name] = sources[i]
    if (r.status === 'rejected') errors.push('Could not load ' + name + ' accounts. Check the connection.')
    else for (const a of r.value) accounts.push({ ...a, provider })
  })
  return { accounts, errors }
}
function otherPublisher(env: AutomationEnv, post: SocialPost) {
  if (post.provider === 'adaptlypost' || post.provider === 'robinreach') {
    const isAdaptly = post.provider === 'adaptlypost'
    const key = isAdaptly ? env.ADAPTLYPOST_API_KEY : env.ROBINREACH_API_KEY
    if (!key)
      throw new ProviderError(
        'Reconnect ' + (isAdaptly ? 'AdaptlyPost' : 'RobinReach') + ' before publishing.',
        400,
      )
    return { api: isAdaptly ? adaptlypost : robinreach, key }
  }
}
async function reconcileSocialPosts(env: AutomationEnv, workspace: Workspace, now: number) {
  const outcomes = new Map<string, SocialAttempt>()
  // Recover terminal results even if an earlier job committed its provider
  // outcome and then failed to update the workspace document.
  const publishing = workspace.posts.filter((p) => p.status === 'publishing').map((p) => p.id)
  if (publishing.length) {
    const finished = await env.DB.prepare(
      `SELECT ${socialAttemptColumns} FROM social_publish_attempts
       WHERE status != 'sending' AND post_id IN (SELECT value FROM json_each(?))`,
    )
      .bind(JSON.stringify(publishing))
      .all<SocialAttempt>()
    for (const attempt of finished.results) outcomes.set(attempt.postId, attempt)
  }
  const pending = await env.DB.prepare(
    `SELECT ${socialAttemptColumns} FROM social_publish_attempts
      WHERE status = 'sending' AND provider_post_id IS NOT NULL AND updated_at <= ?
      ORDER BY updated_at LIMIT 4`,
  )
    .bind(now - 45_000)
    .all<SocialAttempt>()
  for (const attempt of pending.results) {
    const post = workspace.posts.find((item) => item.id === attempt.postId)
    const claimed = await env.DB.prepare(
      `UPDATE social_publish_attempts SET updated_at = ? WHERE post_id = ? AND updated_at = ?
        AND status = 'sending' RETURNING post_id`,
    )
      .bind(now, attempt.postId, attempt.updatedAt)
      .first()
    if (!claimed) continue
    let outcome: SocialAttempt
    if (!post || (await socialFingerprint(post)) !== attempt.fingerprint) {
      outcome = {
        ...attempt,
        status: 'review',
        error: 'The post changed after dispatch. Check the publishing service for the original version.',
      }
    } else {
      try {
        const dest = otherPublisher(env, post)
        const result = isDirect(post.provider)
          ? await checkDirect(env, post.provider, post, attempt.providerPostId!, async () =>
              Boolean(
                await env.DB.prepare(
                  "UPDATE social_publish_attempts SET provider_post_id=NULL WHERE post_id=? AND fingerprint=? AND status='sending' AND provider_post_id=? AND updated_at=? RETURNING post_id",
                )
                  .bind(post.id, attempt.fingerprint, attempt.providerPostId, now)
                  .first(),
              ),
            )
          : dest
            ? await dest.api.checkPost(dest.key, attempt.providerPostId!, post)
            : await checkZernioPost(env, attempt.providerPostId!, post)
        outcome = { ...attempt, ...result }
      } catch (error) {
        if (!(error instanceof ProviderError) || [408, 429].includes(error.status) || error.status >= 500)
          continue
        outcome = { ...attempt, status: 'review', error: error.message }
      }
    }
    if (await recordSocialOutcome(env, outcome)) outcomes.set(attempt.postId, outcome)
  }
  return outcomes
}

export async function dispatchSocialPosts(
  env: AutomationEnv & { PUBLIC_URL?: string },
  workspace: Workspace,
  updateWorkspace: UpdateWorkspace,
) {
  const now = Date.now()
  await env.DB.prepare(
    `
    UPDATE social_publish_attempts SET status = 'review', error = 'The previous publishing attempt did not finish.',
      updated_at = ? WHERE status = 'sending' AND (
        (provider_post_id IS NULL AND updated_at < ?) OR
        (provider_post_id IS NOT NULL AND started_at <= ?)
      )
  `,
  )
    .bind(now, now - 10 * 60_000, now - 24 * 60 * 60_000)
    .run()
  const due = workspace.posts
    .filter((post) => post.status === 'scheduled' && Date.parse(post.scheduledAt) <= now)
    .sort((first, second) => Date.parse(first.scheduledAt) - Date.parse(second.scheduledAt))
    .slice(0, 4)
  const outcomes = await reconcileSocialPosts(env, workspace, now)
  for (const post of due) {
    if (outcomes.has(post.id)) continue
    const fingerprint = await socialFingerprint(post)
    const existing = await env.DB.prepare(
      `
      SELECT ${socialAttemptColumns} FROM social_publish_attempts
      WHERE post_id = ? AND (status != 'sending' OR provider_post_id IS NOT NULL)
    `,
    )
      .bind(post.id)
      .first<SocialAttempt>()
    if (existing && (existing.status !== 'failed' || existing.fingerprint === fingerprint)) {
      outcomes.set(post.id, existing)
      continue
    }
    if (env.SOCIAL_PUBLISH_ENABLED !== 'true') continue
    let prepared: Awaited<ReturnType<typeof prepareZernioPost>> | undefined
    let alternate: ((requestId: string) => Promise<string>) | undefined
    let preparationError: string | undefined
    try {
      const blockedOrigins = [env.PUBLIC_URL, env.AUTOMATION_PUBLIC_URL]
      const validationError =
        socialPostError(post, blockedOrigins) ?? (await hostedSocialMediaError(env, post))
      if (validationError) throw new ProviderError(validationError, 400)
      if (post.provider === 'zernio' && isSocialPlatform(post.platform))
        prepared = await prepareZernioPost(env, { ...post, platform: post.platform }, blockedOrigins)
      else {
        const dest = otherPublisher(env, post)
        if (dest) {
          const body = await dest.api.preparePost(dest.key, post)
          alternate = (id) => dest.api.submitPost(dest.key, body, id)
        } else if (post.provider && post.provider !== 'composio' && !isDirect(post.provider))
          throw new ProviderError('Unsupported publisher.', 400)
      }
    } catch (error) {
      preparationError =
        error instanceof ProviderError ? error.message : 'Could not validate the scheduled post.'
    }
    const claimed = await env.DB.prepare(
      `
      INSERT INTO social_publish_attempts (post_id, fingerprint, status, updated_at, started_at)
      SELECT ?, ?, 'sending', ?, ?
      WHERE EXISTS (
        SELECT 1 FROM workspace_state, json_each(workspace_state.document, '$.posts') AS post
        WHERE workspace_state.id = 1 AND json_extract(post.value, '$.id') = ?
          AND json_extract(post.value, '$.status') = 'scheduled'
          AND json_extract(post.value, '$.text') = ?
          AND json_extract(post.value, '$.scheduledAt') = ?
          AND json_extract(post.value, '$.platform') = ?
          AND json_extract(post.value, '$.fileId') = ?
          AND json_extract(post.value, '$.provider') IS ?
          AND json_extract(post.value, '$.accountId') IS ?
          AND json_extract(post.value, '$.mediaUrl') IS ?
          AND json_extract(post.value, '$.mediaApproved') IS ?
          AND json_extract(post.value, '$.tiktok') IS ?
      )
      ON CONFLICT (post_id) DO UPDATE SET fingerprint = excluded.fingerprint, status = 'sending',
        url = NULL, error = NULL, provider_post_id = NULL, updated_at = excluded.updated_at, started_at = excluded.started_at
      WHERE social_publish_attempts.status = 'failed' AND social_publish_attempts.fingerprint != excluded.fingerprint
      RETURNING post_id
    `,
    )
      .bind(
        post.id,
        fingerprint,
        Date.now(),
        now,
        post.id,
        post.text,
        post.scheduledAt,
        post.platform,
        post.fileId,
        post.provider ?? null,
        post.accountId ?? null,
        post.mediaUrl ?? null,
        post.mediaApproved === undefined ? null : Number(post.mediaApproved),
        post.tiktok ? JSON.stringify(post.tiktok) : null,
      )
      .first()
    if (!claimed) continue

    let outcome: SocialAttempt
    try {
      if (preparationError) throw new ProviderError(preparationError, 400)
      if (isDirect(post.provider)) {
        outcome = { postId: post.id, fingerprint, ...(await submitDirect(env, post.provider, post)) }
      } else if (prepared || alternate) {
        const requestId = await digest(post.id + ':' + fingerprint)
        const providerPostId = alternate
          ? await alternate(requestId)
          : await submitZernioPost(env, prepared!, requestId)
        outcome = {
          postId: post.id,
          fingerprint,
          status: 'publishing',
          providerPostId,
          url: null,
          error: null,
        }
      } else {
        const url = await publishLinkedIn(env, post.text)
        outcome = { postId: post.id, fingerprint, status: 'published', url, error: null }
      }
    } catch (error) {
      const definitive = error instanceof ProviderError && error.kind === 'permanent'
      outcome = {
        postId: post.id,
        fingerprint,
        status: definitive ? 'failed' : 'review',
        url: null,
        error: error instanceof ProviderError ? error.message : 'Publishing outcome is unknown.',
      }
    }
    if (await recordSocialOutcome(env, outcome)) outcomes.set(post.id, outcome)
  }
  if (outcomes.size)
    await updateWorkspace(async ({ posts }) => {
      const next = await Promise.all(
        posts.map(async (post) => {
          const outcome = outcomes.get(post.id)
          if (!outcome || post.status === 'published') return post
          if (outcome.status === 'failed' && post.status !== 'scheduled' && post.status !== 'publishing')
            return post
          if (
            post.status === outcome.status &&
            post.url === (outcome.url ?? undefined) &&
            post.error === (outcome.error ?? undefined)
          )
            return post
          if (outcome.fingerprint === (await socialFingerprint(post)))
            return applySocialOutcome(post, outcome)
          if (outcome.status === 'failed') return post
          return applySocialOutcome(post, {
            ...outcome,
            status: 'review',
            error:
              outcome.status === 'published'
                ? 'An earlier version of this post was published. Check the publishing account.'
                : 'An earlier version of this post may have been sent. Check the publishing account.',
          })
        }),
      )
      return next.some((post, index) => post !== posts[index]) ? { posts: next } : {}
    })
}
