import type { Payment, Rule, Section, SocialPost, Workspace } from '../src/model'
import {
  acceptAutomationUnsubscribe,
  isAutomationOptedOut,
  listAutomationOutbox,
  normalizeRecipient,
  previewAutomation,
  recordAutomationOptOut,
} from './automation'
import type { AutomationEnv } from './automation'
import { HttpError, digest, isObject, json, readJsonObject, requireSameOrigin, requiredText } from './http'
import {
  ProviderError,
  createStripeCheckout,
  getProviderStatus,
  publishLinkedIn,
  verifyStripePayment,
} from './providers'

type UpdateWorkspace = (
  update: (workspace: Workspace) => Partial<Workspace> | Promise<Partial<Workspace>>,
) => Promise<unknown>

export interface IntegrationDependencies {
  readWorkspace(): Promise<Workspace>
  readScopedWorkspace(): Promise<Workspace>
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
  const workspace = await deps.readScopedWorkspace()
  const deal = workspace.deals.find(({ id }) => id === dealId)
  if (!deal) throw new HttpError(404, 'Deal unavailable.')
  const contact = (await deps.readWorkspace()).contacts.find(({ id }) => id === deal.contactId)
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
      if (existing.status === 'paid') return {}
      return {
        payments: workspace.payments.map((item) =>
          item.id === payment.sessionId ? { ...item, contactId: payment.contactId, status: 'paid' } : item,
        ),
      }
    }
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
  const workspace = await deps.readScopedWorkspace()
  const contactId = requiredText(input.contactId, 'contact', 100)
  const contact = workspace.contacts.find(({ id }) => id === contactId)
  if (!contact) throw new HttpError(404, 'Contact unavailable.')
  const draft = input.rule
  let rule = workspace.rules.find(({ id }) => id === input.ruleId)
  if (isObject(draft)) {
    const { channel, provider, subject, body } = draft
    if (
      (channel !== 'email' && channel !== 'sms') ||
      (provider !== 'cloudflare' &&
        provider !== 'resend' &&
        provider !== 'gmail' &&
        provider !== 'twilio' &&
        provider !== 'textlink') ||
      typeof subject !== 'string' ||
      typeof body !== 'string'
    )
      throw new HttpError(400, 'Enter a valid workflow preview.')
    rule = {
      ...rule,
      id: '',
      name: '',
      trigger: 'contact.created',
      stageId: typeof draft.stageId === 'string' ? draft.stageId : '',
      delayMinutes: 0,
      enabled: false,
      channel,
      provider,
      subject,
      body,
    } satisfies Rule
  }
  if (!rule) throw new HttpError(404, 'Workflow unavailable.')
  const deal = workspace.deals.find(({ id }) => id === input.dealId)
  const stageName = workspace.stages.find(({ id }) => id === (rule.stageId || deal?.stageId))?.name
  const preview = previewAutomation(rule, contact, deal, {
    stageName,
    projectName: typeof input.projectName === 'string' ? input.projectName : undefined,
    amount: typeof input.amount === 'number' && Number.isFinite(input.amount) ? input.amount : undefined,
  })
  const optedOut = !!preview.recipient && (await isAutomationOptedOut(env, rule.channel, preview.recipient))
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
        socialEnabled: env.SOCIAL_PUBLISH_ENABLED === 'true',
        unsubscribeEnabled: Boolean(env.AUTOMATION_PUBLIC_URL && env.AUTOMATION_UNSUBSCRIBE_SECRET),
        configured: getProviderStatus(env),
      })
    case '/api/outbox': {
      requireMethod(request, 'GET')
      requireSection(dependencies, 'Workflows')
      const items = await listAutomationOutbox(env)
      if (dependencies.isAdmin) return json({ items })
      const contacts = new Set((await dependencies.readScopedWorkspace()).contacts.map(({ id }) => id))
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
  status: 'published' | 'failed' | 'review'
  url: string | null
  error: string | null
}

interface SocialAttempt extends SocialOutcome {
  fingerprint: string
}

function socialFingerprint(post: SocialPost) {
  return digest(JSON.stringify([post.text, post.scheduledAt, post.platform, post.fileId]))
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

export async function dispatchSocialPosts(
  env: AutomationEnv,
  workspace: Workspace,
  updateWorkspace: UpdateWorkspace,
) {
  const now = Date.now()
  await env.DB.prepare(
    `
    UPDATE social_publish_attempts SET status = 'review', error = 'The previous publishing attempt did not finish.',
      updated_at = ? WHERE status = 'sending' AND updated_at < ?
  `,
  )
    .bind(now, now - 10 * 60_000)
    .run()
  const due = workspace.posts
    .filter((post) => post.status === 'scheduled' && Date.parse(post.scheduledAt) <= now)
    .sort((first, second) => Date.parse(first.scheduledAt) - Date.parse(second.scheduledAt))
    .slice(0, 4)
  const outcomes = new Map<string, SocialAttempt>()
  for (const post of due) {
    const fingerprint = await socialFingerprint(post)
    const existing = await env.DB.prepare(
      `
      SELECT post_id AS postId, fingerprint, status, url, error FROM social_publish_attempts
      WHERE post_id = ? AND status != 'sending'
    `,
    )
      .bind(post.id)
      .first<SocialAttempt>()
    if (existing && (existing.status !== 'failed' || existing.fingerprint === fingerprint)) {
      outcomes.set(post.id, existing)
      continue
    }
    if (env.SOCIAL_PUBLISH_ENABLED !== 'true') continue
    const claimed = await env.DB.prepare(
      `
      INSERT INTO social_publish_attempts (post_id, fingerprint, status, updated_at)
      SELECT ?, ?, 'sending', ?
      WHERE EXISTS (
        SELECT 1 FROM workspace_state, json_each(workspace_state.document, '$.posts') AS post
        WHERE workspace_state.id = 1 AND json_extract(post.value, '$.id') = ?
          AND json_extract(post.value, '$.status') = 'scheduled'
          AND json_extract(post.value, '$.text') = ?
          AND json_extract(post.value, '$.scheduledAt') = ?
          AND json_extract(post.value, '$.platform') = ?
          AND json_extract(post.value, '$.fileId') = ?
      )
      ON CONFLICT (post_id) DO UPDATE SET fingerprint = excluded.fingerprint, status = 'sending',
        url = NULL, error = NULL, updated_at = excluded.updated_at
      WHERE social_publish_attempts.status = 'failed' AND social_publish_attempts.fingerprint != excluded.fingerprint
      RETURNING post_id
    `,
    )
      .bind(post.id, fingerprint, now, post.id, post.text, post.scheduledAt, post.platform, post.fileId)
      .first()
    if (!claimed) continue

    let outcome: SocialOutcome
    try {
      if (post.platform !== 'LinkedIn')
        throw new ProviderError('Automatic publishing is available for LinkedIn.')
      if (post.fileId) throw new ProviderError('Automatic LinkedIn publishing currently supports text posts.')
      const url = await publishLinkedIn(env, post.text)
      outcome = { postId: post.id, status: 'published', url, error: null }
    } catch (error) {
      const definitive = error instanceof ProviderError && error.kind === 'permanent'
      outcome = {
        postId: post.id,
        status: definitive ? 'failed' : 'review',
        url: null,
        error: error instanceof ProviderError ? error.message : 'Publishing outcome is unknown.',
      }
    }
    await env.DB.prepare(
      `
      UPDATE social_publish_attempts SET status = ?, url = ?, error = ?, updated_at = ?
      WHERE post_id = ? AND fingerprint = ? AND status = 'sending'
    `,
    )
      .bind(outcome.status, outcome.url, outcome.error, Date.now(), post.id, fingerprint)
      .run()
    outcomes.set(post.id, { ...outcome, fingerprint })
  }
  if (outcomes.size)
    await updateWorkspace(async ({ posts }) => {
      const next = await Promise.all(
        posts.map(async (post) => {
          const outcome = outcomes.get(post.id)
          if (!outcome || post.status !== 'scheduled') return post
          if (outcome.fingerprint === (await socialFingerprint(post)))
            return applySocialOutcome(post, outcome)
          if (outcome.status === 'failed') return post
          return applySocialOutcome(post, {
            ...outcome,
            status: 'review',
            error:
              outcome.status === 'published'
                ? 'An earlier version of this post was published. Check LinkedIn before rescheduling.'
                : 'Publishing an earlier version of this post may have succeeded. Check LinkedIn before rescheduling.',
          })
        }),
      )
      return next.some((post, index) => post !== posts[index]) ? { posts: next } : {}
    })
}
