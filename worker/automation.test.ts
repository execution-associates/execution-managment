import { readFileSync } from 'node:fs'
import { createHmac } from 'node:crypto'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyWorkspace, type Workspace } from '../src/model'
import {
  acceptAutomationUnsubscribe,
  dispatchAutomation,
  enqueueAutomation,
  listAutomationOutbox,
  prepareAutomationStatements,
  previewAutomation,
  recordAutomationOptOut,
  type AutomationEnv,
  type AutomationEvent,
} from './automation'
import { dispatchSocialPosts, handleIntegrations } from './integrations'
import { mutateWorkspace, requireWorkspace, type Env } from './platform'

function d1ForTest(sqlite: DatabaseSync): D1Database {
  function prepare(sql: string) {
    const statement = sqlite.prepare(sql)
    const bind = (...values: SQLInputValue[]) => ({
      first: async () => statement.get(...values) ?? null,
      all: async () => ({ results: statement.all(...values) }),
      run: async () => ({ meta: { changes: Number(statement.run(...values).changes) } }),
    })
    return { ...bind(), bind }
  }
  return {
    prepare,
    async batch(statements: ReturnType<ReturnType<typeof prepare>['bind']>[]) {
      const results = []
      sqlite.exec('BEGIN')
      try {
        for (const statement of statements) results.push(await statement.run())
        sqlite.exec('COMMIT')
      } catch (error) {
        sqlite.exec('ROLLBACK')
        throw error
      }
      return results
    },
  } as unknown as D1Database
}

function testWorkspace(): Workspace {
  return {
    ...emptyWorkspace(),
    contacts: [
      {
        id: 'contact-1',
        name: 'Ada Lovelace',
        company: 'Analytical Engine',
        email: 'Ada@example.com',
        phone: '+1 (415) 555-0135',
        smsConsent: true,
        emailConsent: true,
        notes: '',
      },
    ],
    rules: [
      {
        id: 'rule-1',
        name: 'Welcome',
        trigger: 'contact.created',
        stageId: '',
        channel: 'email',
        provider: 'cloudflare',
        subject: 'Hello {{contact.firstName}}',
        body: 'Welcome, {{name}}.',
        delayMinutes: 2,
        enabled: true,
      },
    ],
  }
}

const event: AutomationEvent = { id: 'contact-1-created', trigger: 'contact.created', contactId: 'contact-1' }

describe('workflow queue', () => {
  let sqlite: DatabaseSync
  let workspace: Workspace
  let env: AutomationEnv
  const send = vi.fn<NonNullable<AutomationEnv['EMAIL']>['send']>()

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-15T17:00:00Z'))
    send.mockReset().mockResolvedValue({ messageId: 'email-123' })
    sqlite = new DatabaseSync(':memory:')
    sqlite.exec(readFileSync(new URL('../migrations/0001_core.sql', import.meta.url), 'utf8'))
    sqlite.exec(readFileSync(new URL('../migrations/0002_automation.sql', import.meta.url), 'utf8'))
    workspace = testWorkspace()
    env = {
      DB: d1ForTest(sqlite),
      AUTOMATION_SEND_ENABLED: 'true',
      EMAIL: { send },
      EMAIL_FROM: 'crm@example.com',
    }
  })

  afterEach(() => {
    sqlite.close()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('queues each event and rule once, waits for the delay, and sends one message across concurrent dispatches', async () => {
    expect(await enqueueAutomation(env, workspace, event)).toBe(1)
    expect(await enqueueAutomation(env, workspace, event)).toBe(0)
    expect(await dispatchAutomation(env, workspace)).toMatchObject({ accepted: 0 })
    expect(send).not.toHaveBeenCalled()
    vi.setSystemTime(Date.now() + 120_000)
    await Promise.all([dispatchAutomation(env, workspace), dispatchAutomation(env, workspace)])
    expect(send).toHaveBeenCalledExactlyOnceWith({
      from: 'crm@example.com',
      to: 'ada@example.com',
      subject: 'Hello Ada',
      text: 'Welcome, Ada Lovelace.',
    })
    expect(await listAutomationOutbox(env)).toMatchObject([
      { status: 'accepted', providerId: 'email-123', attempts: 1 },
    ])
  })

  it('skips address-level opt-outs before dispatch, including opt-outs saved after enqueue', async () => {
    await enqueueAutomation(env, workspace, event)
    await recordAutomationOptOut(env, 'email', '  ADA@EXAMPLE.COM ')
    vi.setSystemTime(Date.now() + 120_000)
    expect(await dispatchAutomation(env, workspace)).toMatchObject({ skipped: 1 })
    expect(send).not.toHaveBeenCalled()
    expect(await listAutomationOutbox(env)).toMatchObject([{ status: 'skipped' }])
  })

  it('queues a retry on explicit rate-limit rejection without repeating unknown outcomes', async () => {
    send
      .mockRejectedValueOnce({ code: 'E_RATE_LIMIT_EXCEEDED' })
      .mockRejectedValueOnce(new Error('connection lost'))
    await enqueueAutomation(env, workspace, event)
    vi.setSystemTime(Date.now() + 120_000)
    expect(await dispatchAutomation(env, workspace)).toMatchObject({ retried: 1 })
    expect(await dispatchAutomation(env, workspace)).toMatchObject({ accepted: 0, uncertain: 0 })
    vi.setSystemTime(Date.now() + 60_000)
    expect(await dispatchAutomation(env, workspace)).toMatchObject({ uncertain: 1 })
    vi.setSystemTime(Date.now() + 3_600_000)
    await dispatchAutomation(env, workspace)
    expect(send).toHaveBeenCalledTimes(2)
    expect(await listAutomationOutbox(env)).toMatchObject([{ status: 'uncertain', attempts: 2 }])
  })

  it('suppresses sends recorded while disabled and guards jobs against stale workspace writes', async () => {
    await env.DB.batch(prepareAutomationStatements(env, workspace, event, 'could-not-write'))
    expect(await listAutomationOutbox(env)).toEqual([])
    env.AUTOMATION_SEND_ENABLED = 'false'
    await enqueueAutomation(env, workspace, event)
    env.AUTOMATION_SEND_ENABLED = 'true'
    vi.setSystemTime(Date.now() + 120_000)
    await dispatchAutomation(env, workspace)
    expect(send).not.toHaveBeenCalled()
    expect(await listAutomationOutbox(env)).toMatchObject([
      { status: 'skipped', error: 'Workflow delivery is disabled.' },
    ])
  })

  it('previews without sending and flags unrecognized template fields', () => {
    const rule = { ...workspace.rules[0], body: 'Hi {{contact.name}}, {{unknown}}' }
    expect(previewAutomation(rule, workspace.contacts[0])).toMatchObject({
      body: 'Hi Ada Lovelace, {{unknown}}',
      eligible: false,
      unknownFields: ['unknown'],
    })
    expect(send).not.toHaveBeenCalled()
  })

  it('rechecks consent using the latest workspace before sending', async () => {
    await enqueueAutomation(env, workspace, event)
    vi.setSystemTime(Date.now() + 120_000)
    const afterRevocation = {
      ...workspace,
      contacts: workspace.contacts.map((contact) => ({ ...contact, emailConsent: false })),
    }
    expect(
      await dispatchAutomation(env, workspace, { readWorkspace: async () => afterRevocation }),
    ).toMatchObject({ skipped: 1 })
    expect(send).not.toHaveBeenCalled()
  })

  it('offers a signed unsubscribe link and records the opt-out on confirmation', async () => {
    env.AUTOMATION_PUBLIC_URL = 'https://crm.example.com'
    env.AUTOMATION_UNSUBSCRIBE_SECRET = 'test-only-signing-secret'
    await enqueueAutomation(env, workspace, event)
    vi.setSystemTime(Date.now() + 120_000)
    await dispatchAutomation(env, workspace)
    const url = new URL(send.mock.calls[0][0].headers!['List-Unsubscribe'].slice(1, -1))
    const token = url.searchParams.get('token')!
    expect(await acceptAutomationUnsubscribe(env, token, false)).toBe(true)
    expect(await acceptAutomationUnsubscribe(env, token + 'a', true)).toBe(false)
    expect(await acceptAutomationUnsubscribe(env, token, true)).toBe(true)
    await enqueueAutomation(env, workspace, { ...event, id: 'second-event' })
    vi.setSystemTime(Date.now() + 120_000)
    expect(await dispatchAutomation(env, workspace)).toMatchObject({ skipped: 1 })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('records a Stripe webhook once and sends the payment workflow to its original Checkout contact', async () => {
    const [original] = workspace.contacts
    const replacement = { ...original, id: 'contact-2', email: 'different@example.com' }
    workspace.contacts.push(replacement)
    workspace.deals.push({
      id: 'deal-1',
      title: 'Design workshop',
      contactId: replacement.id,
      stageId: 'stage-1',
      value: 200,
      ownerId: 'administrator',
      updatedAt: '',
      notes: '',
    })
    workspace.payments.push({
      id: 'cs_test_123',
      dealId: 'deal-1',
      contactId: original.id,
      amount: 200,
      status: 'pending',
      url: 'https://checkout.stripe.com/test',
      createdAt: new Date().toISOString(),
    })
    workspace.rules[0] = { ...workspace.rules[0], trigger: 'payment.received', delayMinutes: 0 }
    sqlite
      .prepare('INSERT INTO workspace_state VALUES (1, ?, 1, ?, ?)')
      .run(JSON.stringify(workspace), 'seed', '')
    const platformEnv = { ...env, STRIPE_WEBHOOK_SECRET: 'test-stripe-webhook-secret' } as Env
    const payload = JSON.stringify({
      id: 'evt_123',
      type: 'checkout.session.completed',
      livemode: false,
      data: {
        object: {
          id: 'cs_test_123',
          mode: 'payment',
          payment_status: 'paid',
          amount_total: 20000,
          currency: 'usd',
          metadata: { source: 'execution-management-crm', deal_id: 'deal-1', contact_id: original.id },
        },
      },
    })
    const timestamp = Math.floor(Date.now() / 1000)
    const mac = createHmac('sha256', platformEnv.STRIPE_WEBHOOK_SECRET!)
      .update(`${timestamp}.${payload}`)
      .digest('hex')
    const load = async () => (await requireWorkspace(platformEnv)).workspace
    const deps = {
      readWorkspace: load,
      readScopedWorkspace: load,
      updateWorkspace: (update: Parameters<typeof mutateWorkspace>[1]) =>
        mutateWorkspace(platformEnv, update),
      canAccess: () => false,
      isAdmin: false,
    }
    const request = () =>
      new Request('https://crm.example.com/api/stripe/webhook', {
        method: 'POST',
        body: payload,
        headers: { 'Stripe-Signature': `t=${timestamp},v1=${mac}` },
      })
    expect((await handleIntegrations(request(), platformEnv, deps))?.ok).toBe(true)
    expect((await handleIntegrations(request(), platformEnv, deps))?.ok).toBe(true)
    expect(await listAutomationOutbox(env)).toMatchObject([
      { recipient: 'ada@example.com', eventId: 'stripe:cs_test_123' },
    ])
    expect((await load()).payments).toMatchObject([{ status: 'paid', contactId: original.id }])
  })

  it('publishes a corrected LinkedIn schedule once after a confirmed configuration failure', async () => {
    workspace.posts.push({
      id: 'post-1',
      text: 'Design workshop recap',
      platform: 'LinkedIn',
      scheduledAt: new Date(Date.now() - 60_000).toISOString(),
      status: 'scheduled',
      fileId: '',
    })
    sqlite
      .prepare('INSERT INTO workspace_state VALUES (1, ?, 1, ?, ?)')
      .run(JSON.stringify(workspace), 'seed', '')
    const platformEnv = { ...env, SOCIAL_PUBLISH_ENABLED: 'true' } as Env
    const load = async () => (await requireWorkspace(platformEnv)).workspace
    const update = (handler: Parameters<typeof mutateWorkspace>[1]) => mutateWorkspace(platformEnv, handler)
    await dispatchSocialPosts(platformEnv, await load(), update)
    expect((await load()).posts).toMatchObject([{ status: 'failed' }])
    await update(({ posts: [post] }) => ({
      posts: [{ ...post, text: 'Revised recap', status: 'scheduled', scheduledAt: new Date().toISOString() }],
    }))

    Object.assign(platformEnv, {
      COMPOSIO_API_KEY: 'test-key',
      COMPOSIO_LINKEDIN_CONNECTED_ACCOUNT_ID: 'ca_test',
      COMPOSIO_LINKEDIN_AUTHOR_URN: 'urn:li:person:123',
    })
    const publish = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        successful: true,
        data: { x_restli_id: 'urn:li:share:123' },
      }),
    )
    vi.stubGlobal('fetch', publish)
    const scheduled = await load()
    await Promise.all([
      dispatchSocialPosts(platformEnv, scheduled, update),
      dispatchSocialPosts(platformEnv, scheduled, update),
    ])
    expect(publish).toHaveBeenCalledTimes(1)
    expect((await load()).posts).toMatchObject([
      { status: 'published', url: 'https://www.linkedin.com/feed/update/urn:li:share:123/' },
    ])
  })
})
