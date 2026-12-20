import * as Fx from './effects'
import { readdirSync, readFileSync } from 'node:fs'
import { createHash, createHmac } from 'node:crypto'
import { defaultTikTokSettings } from '../src/modules/SocialComposer'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyWorkspace, type Rule, type Workspace } from '../src/model'
import { validateWorkflowDraft } from '../src/workflow-template'
import { mergeScopedWorkspace, scopeWorkspace } from './access'
import {
  acceptAutomationUnsubscribe,
  dispatchAutomation,
  enqueueAutomation,
  listAutomationOutbox,
  prepareAutomationStatements,
  previewAutomation,
  recordAutomationOptOut,
  recordWorkflowReply,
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
      run: async () =>
        /^\s*SELECT\b/i.test(sql)
          ? { results: statement.all(...values), meta: { changes: 0 } }
          : { meta: { changes: Number(statement.run(...values).changes) } },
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
const slackHook = 'https://hooks.slack.com/services/TEST/CHANNEL/NOT_A_REAL_SECRET'
const mattermostHook = 'https://chat.example.com/hooks/NOT_A_REAL_SECRET'
const slackRule: Rule = {
  id: 'notify-slack',
  name: 'Notify Slack',
  trigger: 'contact.created',
  stageId: '',
  channel: 'chat',
  provider: 'slack',
  body: 'A contact was created.',
  subject: '',
  delayMinutes: 0,
  enabled: true,
}
const migrations = new URL('../migrations/', import.meta.url)

function applyMigration(sqlite: DatabaseSync, name: string) {
  sqlite.exec(readFileSync(new URL(name, migrations), 'utf8'))
}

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
    for (const name of readdirSync(migrations)
      .filter((name) => name.endsWith('.sql'))
      .sort())
      applyMigration(sqlite, name)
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
    expect(await Fx.run(enqueueAutomation(env, workspace, event))).toBe(1)
    expect(await Fx.run(enqueueAutomation(env, workspace, event))).toBe(0)
    expect(await Fx.run(dispatchAutomation(env, workspace))).toMatchObject({ accepted: 0 })
    expect(send).not.toHaveBeenCalled()
    vi.setSystemTime(Date.now() + 120_000)
    await Promise.all([
      Fx.run(dispatchAutomation(env, workspace)),
      Fx.run(dispatchAutomation(env, workspace)),
    ])
    expect(send).toHaveBeenCalledExactlyOnceWith({
      from: 'crm@example.com',
      to: 'ada@example.com',
      subject: 'Hello Ada',
      text: 'Welcome, Ada Lovelace.',
    })
    expect(await Fx.run(listAutomationOutbox(env))).toMatchObject([
      { status: 'accepted', providerId: 'email-123', attempts: 1 },
    ])
  })

  describe('workflow conditions', () => {
    const inbox = {
      id: 'administrator',
      role: 'admin',
      active: true,
      name: 'Example',
      email: 'inbox@example.com',
      quotaGB: 1,
      access: [],
    } as const
    beforeEach(() => {
      workspace.members = [{ ...inbox, access: [] }]
      Object.assign(workspace.rules[0], { replyMemberId: inbox.id, replyMode: 'on-reply' })
    })
    async function incoming(
      id: string,
      from = 'ADA@example.com',
      memberId: string = inbox.id,
      channel: 'email' | 'sms' = 'email',
    ) {
      return env.DB.batch([
        env.DB.prepare(
          'INSERT INTO mailbox(id,member_id,sent,is_read,message) VALUES(?,?,0,0,?) ON CONFLICT(id) DO NOTHING',
        ).bind(id, memberId, JSON.stringify({ from, channel })),
        recordWorkflowReply(env, id, memberId, channel, from),
      ])
    }

    it('uses new incoming mail for the correct inbox, channel and sender and wakes the step once', async () => {
      await incoming('old')
      await Fx.run(enqueueAutomation(env, workspace, event))
      await incoming('old')
      await incoming('other-address', 'elsewhere@example.com')
      await incoming('other-inbox', 'ada@example.com', 'other')
      await incoming('other-channel', '+14155550135', inbox.id, 'sms')
      expect(await Fx.run(dispatchAutomation(env, workspace))).toMatchObject({ accepted: 0, skipped: 0 })
      expect(await Fx.run(listAutomationOutbox(env, { includeChat: false }))).toEqual([])
      vi.setSystemTime(Date.now() + 10_000)
      await incoming('right')
      sqlite.exec('DELETE FROM mailbox')
      const load = vi.fn(async () => workspace)
      expect(await Fx.run(dispatchAutomation(env, workspace, { readWorkspace: load }))).toMatchObject({
        accepted: 1,
      })
      expect(load).toHaveBeenCalledWith('contact-1', '')
      await incoming('another')
      await Fx.run(dispatchAutomation(env, workspace))
      expect(send).toHaveBeenCalledTimes(1)
      expect((await Fx.run(listAutomationOutbox(env)))[0]).not.toHaveProperty('replyReceived')
    })
    it('expires a wait even when the next scheduler tick is late', async () => {
      await Fx.run(enqueueAutomation(env, workspace, event))
      vi.setSystemTime(Date.now() + 121_000)
      await incoming('late')
      expect(await Fx.run(dispatchAutomation(env, workspace))).toMatchObject({ skipped: 1 })
      expect(send).not.toHaveBeenCalled()
    })
    it('stops each selected follow-up and leaves ordinary steps unchanged', async () => {
      workspace.rules[0].replyMode = 'unless-reply'
      workspace.rules.push(
        { ...workspace.rules[0], id: 'later', delayMinutes: 3 },
        { ...testWorkspace().rules[0], id: 'plain' },
      )
      await Fx.run(enqueueAutomation(env, workspace, event))
      await incoming('response')
      vi.setSystemTime(Date.now() + 180_000)
      expect(await Fx.run(dispatchAutomation(env, workspace))).toMatchObject({ accepted: 1 })
      const items = await Fx.run(listAutomationOutbox(env))
      expect(items.filter((row) => row.status === 'skipped')).toHaveLength(2)
      expect(items.find((row) => row.status === 'accepted')?.ruleId).toBe('plain')
    })
    it('sends the follow-up after no reply and refuses it when the inbox becomes unavailable', async () => {
      workspace.rules[0].replyMode = 'unless-reply'
      await Fx.run(enqueueAutomation(env, workspace, event))
      vi.setSystemTime(Date.now() + 120_000)
      expect(await Fx.run(dispatchAutomation(env, workspace))).toMatchObject({ accepted: 1 })
      await Fx.run(enqueueAutomation(env, workspace, { ...event, id: 'second' }))
      workspace.members[0].active = false
      vi.setSystemTime(Date.now() + 120_000)
      expect(await Fx.run(dispatchAutomation(env, workspace))).toMatchObject({ skipped: 1 })
    })
    it('handles inbound SMS, preserving consent checks at send time', async () => {
      Object.assign(workspace.rules[0], { channel: 'sms', provider: 'twilio' })
      await Fx.run(enqueueAutomation(env, workspace, event))
      await incoming('text', '+14155550135', inbox.id, 'sms')
      workspace.contacts[0].smsConsent = false
      expect(await Fx.run(dispatchAutomation(env, workspace))).toMatchObject({ skipped: 1 })
    })
    it('protects sibling filters of an inbox flow from manager edits', () => {
      const rule = workspace.rules[0]
      rule.id = 'flow_aaaaaaaaaaaa_bbbbbbbbbbbb'
      workspace.rules.push({ ...testWorkspace().rules[0], id: 'flow_aaaaaaaaaaaa_cccccccccccc' })
      const manager: Workspace['members'][number] = {
        ...inbox,
        id: 'manager',
        role: 'manager',
        access: ['Workflows'],
        email: 'manager@example.com',
      }
      workspace.members.push(manager)
      const visible = scopeWorkspace(workspace, manager)
      expect(visible.rules).toEqual([])
      visible.rules.push({ ...testWorkspace().rules[0], id: 'flow_aaaaaaaaaaaa_dddddddddddd' })
      expect(() => mergeScopedWorkspace(workspace, visible, manager)).toThrow('Only administrators')
    })
    it('routes by negative stage or Otherwise, including when the matching branch is paused', async () => {
      const base: Rule = {
        ...testWorkspace().rules[0],
        trigger: 'deal.created',
        id: 'flow_aaaaaaaaaaaa_bbbbbbbbbbbb',
        stageId: 'lost',
        excludeStage: true,
      }
      workspace.rules = [
        base,
        {
          ...base,
          id: 'flow_aaaaaaaaaaaa_cccccccccccc',
          stageId: '',
          excludeStage: undefined,
          otherwise: true,
        },
      ]
      const deal = {
        id: 'd1',
        title: 'Deal',
        stageId: 'won',
        ownerId: 'administrator',
        value: 1,
        contactId: 'contact-1',
        notes: '',
        updatedAt: '',
      }
      workspace.deals = [deal]
      const trigger: AutomationEvent = { ...event, trigger: 'deal.created', dealId: 'd1' }
      expect(await Fx.run(enqueueAutomation(env, workspace, trigger))).toBe(1)
      expect(await Fx.run(listAutomationOutbox(env))).toMatchObject([{ ruleId: base.id }])
      base.enabled = false
      expect(await Fx.run(enqueueAutomation(env, workspace, { ...trigger, id: 'paused' }))).toBe(0)
      base.enabled = true
      deal.stageId = 'lost'
      expect(await Fx.run(enqueueAutomation(env, workspace, { ...trigger, id: 'fallback' }))).toBe(1)
      vi.setSystemTime(Date.now() + 120_000)
      expect(await Fx.run(dispatchAutomation(env, workspace))).toMatchObject({ accepted: 1, skipped: 1 })
      expect((await Fx.run(listAutomationOutbox(env))).find((row) => row.status === 'accepted')?.ruleId).toBe(
        workspace.rules[1].id,
      )
    })
  })

  it('skips address-level opt-outs before dispatch, including opt-outs saved after enqueue', async () => {
    await Fx.run(enqueueAutomation(env, workspace, event))
    await Fx.run(recordAutomationOptOut(env, 'email', '  ADA@EXAMPLE.COM '))
    vi.setSystemTime(Date.now() + 120_000)
    expect(await Fx.run(dispatchAutomation(env, workspace))).toMatchObject({ skipped: 1 })
    expect(send).not.toHaveBeenCalled()
    expect(await Fx.run(listAutomationOutbox(env))).toMatchObject([{ status: 'skipped' }])
  })

  it('queues a retry on explicit rate-limit rejection without repeating unknown outcomes', async () => {
    send
      .mockRejectedValueOnce({ code: 'E_RATE_LIMIT_EXCEEDED' })
      .mockRejectedValueOnce(new Error('connection lost'))
    await Fx.run(enqueueAutomation(env, workspace, event))
    vi.setSystemTime(Date.now() + 120_000)
    expect(await Fx.run(dispatchAutomation(env, workspace))).toMatchObject({ retried: 1 })
    expect(await Fx.run(dispatchAutomation(env, workspace))).toMatchObject({ accepted: 0, uncertain: 0 })
    vi.setSystemTime(Date.now() + 60_000)
    expect(await Fx.run(dispatchAutomation(env, workspace))).toMatchObject({ uncertain: 1 })
    vi.setSystemTime(Date.now() + 3_600_000)
    await Fx.run(dispatchAutomation(env, workspace))
    expect(send).toHaveBeenCalledTimes(2)
    expect(await Fx.run(listAutomationOutbox(env))).toMatchObject([{ status: 'uncertain', attempts: 2 }])
  })

  it('suppresses sends recorded while disabled and guards jobs against stale workspace writes', async () => {
    await env.DB.batch(await Fx.run(prepareAutomationStatements(env, workspace, event, 'could-not-write')))
    expect(await Fx.run(listAutomationOutbox(env))).toEqual([])
    env.AUTOMATION_SEND_ENABLED = 'false'
    await Fx.run(enqueueAutomation(env, workspace, event))
    env.AUTOMATION_SEND_ENABLED = 'true'
    vi.setSystemTime(Date.now() + 120_000)
    await Fx.run(dispatchAutomation(env, workspace))
    expect(send).not.toHaveBeenCalled()
    expect(await Fx.run(listAutomationOutbox(env))).toMatchObject([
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

  it('triggers one notification per matching deal rule and dispatches delayed chat and consented email separately', async () => {
    const [contact] = workspace.contacts
    const deal = {
      id: 'deal-1',
      title: 'Private deal title',
      contactId: contact.id,
      stageId: 'stage-1',
      value: 450,
      ownerId: 'administrator',
      updatedAt: '',
      notes: 'Private deal notes',
    }
    workspace.stages.push({
      id: 'stage-1',
      name: 'Qualified',
      pipelineId: 'sales',
      color: 'blue',
      outcome: 'open',
    })
    const filteredRule: Rule = {
      ...slackRule,
      trigger: 'deal.created',
      stageId: 'stage-1',
      minimumAmount: 450,
      body: '{{deal.id}} has value {{deal.value}} USD in {{deal.stage}}.',
    }
    workspace.rules = [
      filteredRule,
      { ...filteredRule, id: 'notify-mm', provider: 'mattermost', delayMinutes: 1 },
      { ...filteredRule, id: 'above-threshold', minimumAmount: 451 },
      { ...filteredRule, id: 'wrong-stage', stageId: 'stage-2' },
      { ...workspace.rules[0], trigger: 'deal.created', delayMinutes: 2 },
    ]
    Object.assign(env, {
      AUTOMATION_SLACK_WEBHOOK_URL: slackHook,
      AUTOMATION_MATTERMOST_WEBHOOK_URL: mattermostHook,
      AUTOMATION_MATTERMOST_ORIGIN: 'https://chat.example.com',
    })
    sqlite
      .prepare('INSERT INTO workspace_state VALUES (1, ?, 1, ?, ?)')
      .run(JSON.stringify(workspace), 'seed', '')
    const fetchWebhook = vi.fn<typeof fetch>().mockImplementation(async () => new Response('ok'))
    vi.stubGlobal('fetch', fetchWebhook)
    const created = await mutateWorkspace(env as Env, () => ({ deals: [deal] }))
    expect(await Fx.run(listAutomationOutbox(env))).toHaveLength(3)
    expect(await Fx.run(dispatchAutomation(env, created.workspace))).toMatchObject({ accepted: 1 })
    expect(fetchWebhook).toHaveBeenCalledTimes(1)
    expect(fetchWebhook.mock.calls[0][0].toString()).toBe(slackHook)
    expect(fetchWebhook.mock.calls[0][1]).toMatchObject({ method: 'POST', redirect: 'manual' })
    expect(JSON.parse(String(fetchWebhook.mock.calls[0][1]?.body))).toMatchObject({
      text: 'deal-1 has value 450.00 USD in Qualified.',
    })
    expect(send).not.toHaveBeenCalled()

    vi.setSystemTime(Date.now() + 60_000)
    expect(await Fx.run(dispatchAutomation(env, created.workspace))).toMatchObject({ accepted: 1 })
    expect(fetchWebhook.mock.calls[1][0].toString()).toBe(mattermostHook)
    expect(JSON.parse(String(fetchWebhook.mock.calls[1][1]?.body))).toEqual({
      text: 'deal-1 has value 450.00 USD in Qualified.',
    })

    vi.setSystemTime(Date.now() + 60_000)
    const revoked = { ...created.workspace, contacts: [{ ...contact, emailConsent: false }] }
    expect(await Fx.run(dispatchAutomation(env, revoked))).toMatchObject({ skipped: 1 })
    expect(send).not.toHaveBeenCalled()
    expect((await Fx.run(listAutomationOutbox(env, { includeChat: false })))[0]).toMatchObject({
      ruleId: 'rule-1',
      status: 'skipped',
    })
    expect(JSON.stringify(await Fx.run(listAutomationOutbox(env)))).not.toContain('NOT_A_REAL_SECRET')
  })

  it('honors a chat rate limit and stops retrying after an ambiguous provider response', async () => {
    workspace.rules = [slackRule]
    env.AUTOMATION_SLACK_WEBHOOK_URL = slackHook
    const fetchWebhook = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '120' } }))
      .mockResolvedValueOnce(new Response('internal error with sensitive information', { status: 500 }))
    vi.stubGlobal('fetch', fetchWebhook)
    await Fx.run(enqueueAutomation(env, workspace, event))
    expect(await Fx.run(dispatchAutomation(env, workspace))).toMatchObject({ retried: 1 })
    vi.setSystemTime(Date.now() + 60_000)
    await Fx.run(dispatchAutomation(env, workspace))
    expect(fetchWebhook).toHaveBeenCalledTimes(1)
    vi.setSystemTime(Date.now() + 60_000)
    expect(await Fx.run(dispatchAutomation(env, workspace))).toMatchObject({ uncertain: 1 })
    vi.setSystemTime(Date.now() + 600_000)
    await Fx.run(dispatchAutomation(env, workspace))
    expect(fetchWebhook).toHaveBeenCalledTimes(2)
    const [delivery] = await Fx.run(listAutomationOutbox(env))
    expect(delivery).toMatchObject({ status: 'uncertain', attempts: 2 })
    expect(delivery.error).not.toContain('sensitive information')
  })

  it('skips an alert when its route rotates after enqueue and rejects a Mattermost URL outside its configured origin', async () => {
    workspace.rules = [slackRule]
    env.AUTOMATION_SLACK_WEBHOOK_URL = slackHook
    const fetchWebhook = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetchWebhook)
    await Fx.run(enqueueAutomation(env, workspace, event))
    env.AUTOMATION_SLACK_WEBHOOK_URL = slackHook + '_ROTATED'
    expect(await Fx.run(dispatchAutomation(env, workspace))).toMatchObject({ skipped: 1 })

    workspace.rules = [{ ...slackRule, provider: 'mattermost' }]
    env.AUTOMATION_MATTERMOST_WEBHOOK_URL = mattermostHook
    env.AUTOMATION_MATTERMOST_ORIGIN = 'https://different.example.com'
    await Fx.run(enqueueAutomation(env, workspace, { ...event, id: 'new-contact' }))
    expect(await Fx.run(dispatchAutomation(env, workspace))).toMatchObject({ failed: 1 })
    expect(fetchWebhook).not.toHaveBeenCalled()
  })

  it('withholds contact fields from chat templates and lets only administrators configure chat workflows', () => {
    const hidden = { ...slackRule, body: '{{contact.email}} {{name}}' }
    expect(validateWorkflowDraft(hidden)).toContain('contact.email')
    expect(previewAutomation(hidden, workspace.contacts[0])).toMatchObject({
      eligible: false,
      body: '{{contact.email}} {{name}}',
    })
    const manager = {
      id: 'manager',
      name: 'Workflow manager',
      email: 'manager@example.com',
      active: true,
      access: ['Workflows'],
      role: 'manager',
      quotaGB: 1,
    } as Workspace['members'][number]
    workspace.members = [manager, { ...manager, id: 'administrator', email: '', role: 'admin' }]
    workspace.rules.push(slackRule)
    const visible = scopeWorkspace(workspace, manager)
    expect(visible.rules).toHaveLength(1)
    expect(() =>
      mergeScopedWorkspace(
        workspace,
        {
          ...visible,
          rules: [...visible.rules, { ...slackRule, id: 'another-slack-rule' }],
        },
        manager,
      ),
    ).toThrow('You cannot change this item in rules.')
  })

  it('reports webhook availability without exposing credentials and previews a chat rule without a contact', async () => {
    env.AUTOMATION_SLACK_WEBHOOK_URL = slackHook
    const fetchWebhook = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetchWebhook)
    const deps = {
      readWorkspace: async () => workspace,
      readScopedWorkspace: async () => workspace,
      updateWorkspace: vi.fn(),
      canAccess: () => true,
      isAdmin: true,
    }
    const status = await Fx.run(
      handleIntegrations(new Request('https://crm.example.com/api/integrations'), env, deps),
    )
    const availability = await status?.json()
    expect(availability).toMatchObject({ workflowChat: { slack: true, mattermost: false } })
    expect(JSON.stringify(availability)).not.toContain('NOT_A_REAL_SECRET')
    const request = () =>
      new Request('https://crm.example.com/api/automation/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rule: slackRule }),
      })
    const preview = await Fx.run(handleIntegrations(request(), env, deps))
    expect(await preview?.json()).toMatchObject({
      eligible: true,
      body: 'A contact was created.',
      recipient: 'Configured channel',
    })
    await expect(
      Fx.run(handleIntegrations(request(), env, { ...deps, isAdmin: false })),
    ).rejects.toMatchObject({
      status: 403,
    })
    expect(fetchWebhook).not.toHaveBeenCalled()
  })

  it('keeps preexisting delivery records when installing team chat workflows', async () => {
    const legacy = new DatabaseSync(':memory:')
    try {
      applyMigration(legacy, '0002_automation.sql')
      legacy.exec(
        `
        INSERT INTO automation_outbox (
          id, event_id, rule_id, rule_name, contact_id, channel, provider, recipient, subject, body, status,
          due_at, created_at, updated_at, attempts, provider_id
        ) VALUES (
          'legacy', 'old', 'rule', 'Old reminder', 'contact-1', 'sms', 'twilio', '+14155550135', '',
          'A reminder.', 'accepted', 0, 0, 0, 2, 'previous-provider-id'
        )
        `,
      )
      applyMigration(legacy, '0006_workflow_chat.sql')
      applyMigration(legacy, '0018_workflow_deal_recheck.sql')
      applyMigration(legacy, '0024_workflow_conditions.sql')
      expect(await Fx.run(listAutomationOutbox({ ...env, DB: d1ForTest(legacy) }))).toMatchObject([
        { id: 'legacy', channel: 'sms', status: 'accepted', attempts: 2, providerId: 'previous-provider-id' },
      ])
    } finally {
      legacy.close()
    }
  })

  describe('delayed deal workflows', () => {
    const day = 24 * 60 * 60_000
    const stage = (id: string, name: string) => ({
      id,
      name,
      pipelineId: 'sales',
      color: 'blue',
      outcome: 'open' as const,
    })
    const deal = (stageId: string) => ({
      id: 'deal-1',
      title: 'Roof repair',
      contactId: 'contact-1',
      stageId,
      value: 900,
      ownerId: 'administrator',
      updatedAt: '',
      notes: '',
    })
    let state: () => Promise<Workspace>
    let move: (stageId: string | null) => Promise<Workspace>

    beforeEach(() => {
      workspace.pipelines = [{ id: 'sales', name: 'Sales' }]
      workspace.stages = [stage('lead', 'Lead'), stage('proposal', 'Proposal'), stage('won', 'Won')]
      workspace.rules = [
        {
          ...workspace.rules[0],
          id: 'follow-up',
          name: 'Still thinking it over?',
          trigger: 'deal.stage_changed',
          stageId: 'proposal',
          subject: 'Still thinking it over?',
          body: 'Any questions about {{deal.title}}?',
          delayMinutes: 3 * 24 * 60,
        },
      ]
      workspace.deals = [deal('lead')]
      sqlite
        .prepare('INSERT INTO workspace_state VALUES (1, ?, 1, ?, ?)')
        .run(JSON.stringify(workspace), 'seed', '')
      state = async () => (await requireWorkspace(env as Env)).workspace
      move = async (stageId) =>
        (await mutateWorkspace(env as Env, () => ({ deals: stageId ? [deal(stageId)] : [] }))).workspace
    })

    it('sends the follow-up while the deal is still in the stage', async () => {
      await move('proposal')
      vi.setSystemTime(Date.now() + 3 * day)
      expect(await Fx.run(dispatchAutomation(env, workspace, { readWorkspace: state }))).toMatchObject({
        accepted: 1,
      })
      expect(send).toHaveBeenCalledOnce()
    })

    it('skips the follow-up once the deal has left the stage', async () => {
      await move('proposal')
      vi.setSystemTime(Date.now() + day)
      await move('won')
      vi.setSystemTime(Date.now() + 2 * day)
      expect(await Fx.run(dispatchAutomation(env, workspace, { readWorkspace: state }))).toMatchObject({
        skipped: 1,
      })
      expect(send).not.toHaveBeenCalled()
      expect(await Fx.run(listAutomationOutbox(env))).toMatchObject([
        { status: 'skipped', error: 'The deal left the workflow stage or changed before delivery.' },
      ])
    })

    it('skips the follow-up when the deal was deleted', async () => {
      await move('proposal')
      vi.setSystemTime(Date.now() + day)
      await move(null)
      vi.setSystemTime(Date.now() + 2 * day)
      expect(await Fx.run(dispatchAutomation(env, workspace, { readWorkspace: state }))).toMatchObject({
        skipped: 1,
      })
      expect(send).not.toHaveBeenCalled()
      expect(await Fx.run(listAutomationOutbox(env))).toMatchObject([
        { status: 'skipped', error: 'The deal was deleted before delivery.' },
      ])
    })

    it('skips the follow-up when the rule now targets another stage', async () => {
      await move('proposal')
      await mutateWorkspace(env as Env, (current) => ({
        rules: current.rules.map((rule) => ({ ...rule, stageId: 'won' })),
      }))
      vi.setSystemTime(Date.now() + 3 * day)
      expect(await Fx.run(dispatchAutomation(env, workspace, { readWorkspace: state }))).toMatchObject({
        skipped: 1,
      })
      expect(send).not.toHaveBeenCalled()
    })

    it('sends one follow-up when the deal leaves the stage and comes back', async () => {
      await move('proposal')
      vi.setSystemTime(Date.now() + day)
      await move('won')
      await move('proposal')
      vi.setSystemTime(Date.now() + 2 * day)
      expect(await Fx.run(dispatchAutomation(env, workspace, { readWorkspace: state }))).toMatchObject({
        accepted: 0,
        skipped: 1,
      })
      vi.setSystemTime(Date.now() + day)
      expect(await Fx.run(dispatchAutomation(env, workspace, { readWorkspace: state }))).toMatchObject({
        accepted: 1,
      })
      expect(send).toHaveBeenCalledOnce()
    })

    it('rechecks rows queued before the deal columns existed', async () => {
      const queued = (id: string, eventId: string) =>
        sqlite
          .prepare(
            `INSERT INTO automation_outbox (
              id, event_id, rule_id, rule_name, contact_id, channel, provider, recipient, subject, body,
              status, due_at, created_at, updated_at
            ) VALUES (?, ?, 'follow-up', 'Still thinking it over?', 'contact-1', 'email', 'cloudflare',
              'ada@example.com', 'Still thinking it over?', 'Any questions?', 'queued', ?, ?, ?)`,
          )
          .run(id, eventId, Date.now(), Date.now() - day, Date.now() - day)
      queued('legacy-moved', 'stage:deal-1:old-write')
      queued('legacy-unknown', 'unreadable-event')
      expect(sqlite.prepare("SELECT deal_id FROM automation_outbox WHERE id = 'legacy-moved'").get()).toEqual(
        {
          deal_id: null,
        },
      )
      expect(await Fx.run(dispatchAutomation(env, workspace, { readWorkspace: state }))).toMatchObject({
        skipped: 2,
      })
      await move('proposal')
      sqlite.exec("DELETE FROM automation_outbox WHERE id != 'legacy-moved'")
      sqlite.exec("UPDATE automation_outbox SET status = 'queued'")
      expect(await Fx.run(dispatchAutomation(env, workspace, { readWorkspace: state }))).toMatchObject({
        accepted: 1,
      })
    })
  })

  it('rechecks consent using the latest workspace before sending', async () => {
    await Fx.run(enqueueAutomation(env, workspace, event))
    vi.setSystemTime(Date.now() + 120_000)
    const afterRevocation = {
      ...workspace,
      contacts: workspace.contacts.map((contact) => ({ ...contact, emailConsent: false })),
    }
    expect(
      await Fx.run(dispatchAutomation(env, workspace, { readWorkspace: async () => afterRevocation })),
    ).toMatchObject({ skipped: 1 })
    expect(send).not.toHaveBeenCalled()
  })

  it('offers a signed unsubscribe link and records the opt-out on confirmation', async () => {
    env.AUTOMATION_PUBLIC_URL = 'https://crm.example.com'
    env.AUTOMATION_UNSUBSCRIBE_SECRET = 'test-only-signing-secret'
    await Fx.run(enqueueAutomation(env, workspace, event))
    vi.setSystemTime(Date.now() + 120_000)
    await Fx.run(dispatchAutomation(env, workspace))
    const url = new URL(send.mock.calls[0][0].headers!['List-Unsubscribe'].slice(1, -1))
    const token = url.searchParams.get('token')!
    expect(await Fx.run(acceptAutomationUnsubscribe(env, token, false))).toBe(true)
    expect(await Fx.run(acceptAutomationUnsubscribe(env, token + 'a', true))).toBe(false)
    expect(await Fx.run(acceptAutomationUnsubscribe(env, token, true))).toBe(true)
    await Fx.run(enqueueAutomation(env, workspace, { ...event, id: 'second-event' }))
    vi.setSystemTime(Date.now() + 120_000)
    expect(await Fx.run(dispatchAutomation(env, workspace))).toMatchObject({ skipped: 1 })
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
    expect((await Fx.run(handleIntegrations(request(), platformEnv, deps)))?.ok).toBe(true)
    expect((await Fx.run(handleIntegrations(request(), platformEnv, deps)))?.ok).toBe(true)
    expect(await Fx.run(listAutomationOutbox(env))).toMatchObject([
      { recipient: 'ada@example.com', eventId: 'stripe:cs_test_123' },
    ])
    expect((await load()).payments).toMatchObject([{ status: 'paid', contactId: original.id }])
  })

  it('marks pending Stripe payments failed on expiry without downgrading a paid record', async () => {
    const [contact] = workspace.contacts
    workspace.deals.push({
      id: 'deal-1',
      title: 'Design workshop',
      contactId: contact.id,
      stageId: 'stage-1',
      value: 200,
      ownerId: 'administrator',
      updatedAt: '',
      notes: '',
    })
    for (const id of ['cs_test_expired', 'cs_test_paid'])
      workspace.payments.push({
        id,
        dealId: 'deal-1',
        contactId: contact.id,
        amount: 200,
        status: 'pending',
        url: 'https://checkout.stripe.com/test',
        createdAt: new Date().toISOString(),
      })
    sqlite
      .prepare('INSERT INTO workspace_state VALUES (1, ?, 1, ?, ?)')
      .run(JSON.stringify(workspace), 'seed', '')
    const platformEnv = { ...env, STRIPE_WEBHOOK_SECRET: 'test-stripe-webhook-secret' } as Env
    const load = async () => (await requireWorkspace(platformEnv)).workspace
    const deps = {
      readWorkspace: load,
      readScopedWorkspace: load,
      updateWorkspace: (update: Parameters<typeof mutateWorkspace>[1]) =>
        mutateWorkspace(platformEnv, update),
      canAccess: () => false,
      isAdmin: false,
    }
    const send = async (type: string, session: string, paymentStatus: string, amountTotal = 20000) => {
      const payload = JSON.stringify({
        id: `evt_${type}_${session}`,
        type,
        livemode: false,
        data: {
          object: {
            id: session,
            mode: 'payment',
            payment_status: paymentStatus,
            amount_total: amountTotal,
            currency: 'usd',
            metadata: { source: 'execution-management-crm', deal_id: 'deal-1', contact_id: contact.id },
          },
        },
      })
      const timestamp = Math.floor(Date.now() / 1000)
      const mac = createHmac('sha256', platformEnv.STRIPE_WEBHOOK_SECRET!)
        .update(`${timestamp}.${payload}`)
        .digest('hex')
      return Fx.run(
        handleIntegrations(
          new Request('https://crm.example.com/api/stripe/webhook', {
            method: 'POST',
            body: payload,
            headers: { 'Stripe-Signature': `t=${timestamp},v1=${mac}` },
          }),
          platformEnv,
          deps,
        ),
      )
    }
    const status = async (id: string) => (await load()).payments.find((item) => item.id === id)?.status
    expect((await send('checkout.session.expired', 'cs_test_expired', 'unpaid'))?.ok).toBe(true)
    expect(await status('cs_test_expired')).toBe('failed')
    expect((await send('checkout.session.async_payment_failed', 'cs_test_expired', 'unpaid'))?.ok).toBe(true)
    expect(await status('cs_test_expired')).toBe('failed')
    // Unknown sessions are ignored, and an amount mismatch is rejected rather than recorded.
    expect((await send('checkout.session.expired', 'cs_test_unknown', 'unpaid'))?.ok).toBe(true)
    expect((await load()).payments).toHaveLength(2)
    await expect(send('checkout.session.expired', 'cs_test_paid', 'unpaid', 1)).rejects.toMatchObject({
      status: 409,
    })
    expect(await status('cs_test_paid')).toBe('pending')
    // A delayed payment that failed and then succeeds is paid, and a late failure cannot undo it.
    expect((await send('checkout.session.async_payment_failed', 'cs_test_paid', 'unpaid'))?.ok).toBe(true)
    expect(await status('cs_test_paid')).toBe('failed')
    expect((await send('checkout.session.async_payment_succeeded', 'cs_test_paid', 'paid'))?.ok).toBe(true)
    expect(await status('cs_test_paid')).toBe('paid')
    expect((await send('checkout.session.expired', 'cs_test_paid', 'unpaid'))?.ok).toBe(true)
    expect((await send('checkout.session.async_payment_failed', 'cs_test_paid', 'unpaid'))?.ok).toBe(true)
    expect(await status('cs_test_paid')).toBe('paid')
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
    await Fx.run(dispatchSocialPosts(platformEnv, await load(), update))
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
      Fx.run(dispatchSocialPosts(platformEnv, scheduled, update)),
      Fx.run(dispatchSocialPosts(platformEnv, scheduled, update)),
    ])
    expect(publish).toHaveBeenCalledTimes(1)
    expect((await load()).posts).toMatchObject([
      { status: 'published', url: 'https://www.linkedin.com/feed/update/urn:li:share:123/' },
    ])
  })

  it.each([
    ['Instagram', 'instagram', 'https://cdn.example.com/photo.jpg', 'image'],
    ['TikTok', 'tiktok', 'https://cdn.example.com/clip.mp4', 'video'],
    ['Facebook', 'facebook', '', ''],
    ['LinkedIn', 'linkedin', 'https://cdn.example.com/photo.jpg', 'image'],
  ] as const)(
    'dispatches %s through Zernio, then reconciles the publish job once',
    async (platform, network, mediaUrl, mediaType) => {
      const audience = {
        ...defaultTikTokSettings,
        privacyLevel: 'PUBLIC_TO_EVERYONE',
        allowComment: true,
        contentPreviewConfirmed: true,
        expressConsentGiven: true,
      }
      workspace.posts.push({
        id: 'post-social',
        platform,
        provider: 'zernio',
        accountId: 'social-account',
        fileId: '',
        text: 'Latest updates',
        scheduledAt: new Date(Date.now() - 60_000).toISOString(),
        status: 'scheduled',
        ...(mediaUrl ? { mediaUrl, mediaApproved: true } : {}),
        ...(platform === 'TikTok' ? { tiktok: audience } : {}),
      })
      sqlite
        .prepare('INSERT INTO workspace_state VALUES (1, ?, 1, ?, ?)')
        .run(JSON.stringify(workspace), 'seed', '')
      const platformEnv = { ...env, ZERNIO_API_KEY: 'mock-zernio', SOCIAL_PUBLISH_ENABLED: 'false' } as Env
      const load = async () => (await requireWorkspace(platformEnv)).workspace
      const update = (handler: Parameters<typeof mutateWorkspace>[1]) => mutateWorkspace(platformEnv, handler)
      const submissions: { key: string | null; body: unknown }[] = []
      let jobStatus = 'running'
      const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (request, options) => {
        const url = new URL(String(request))
        expect(url.origin).toBe('https://api.zernio.com')
        expect(new Headers(options?.headers).get('Authorization')).toBe('Bearer mock-zernio')
        switch (url.pathname) {
          case '/v2/accounts/social-account':
            return Response.json({ id: 'social-account', platform: network, status: 'connected' })
          case '/v2/accounts/social-account/publishing-limits':
            expect(url.searchParams.get('mediaType')).toBe('video')
            return Response.json({
              platform: 'tiktok',
              canPostMore: true,
              creator: { nickname: 'Example creator' },
              privacyLevels: [{ value: 'PUBLIC_TO_EVERYONE', label: 'Public' }],
              postingLimits: {
                interactionSettings: { allowComment: { enabled: true } },
                maxVideoDurationSec: 600,
              },
            })
          case '/v2/media/validations':
            expect(JSON.parse(String(options?.body))).toEqual({ url: mediaUrl })
            return Response.json({
              valid: true,
              type: mediaType,
              platformLimits: { [network]: { withinLimit: true } },
            })
          case '/v2/posts':
            submissions.push({
              key: new Headers(options?.headers).get('Idempotency-Key'),
              body: JSON.parse(String(options?.body)),
            })
            return Response.json({ id: 'remote-post', status: 'publishing' }, { status: 202 })
          case '/v2/jobs/job_post_remote-post':
            return Response.json({ id: 'job_post_remote-post', status: jobStatus })
          case '/v2/posts/remote-post':
            return Response.json({
              id: 'remote-post',
              platforms: [
                {
                  platform: network,
                  accountId: 'social-account',
                  status: 'published',
                  platformPostUrl: `https://www.${network}.com/example-post`,
                },
              ],
            })
          default:
            throw new Error(`Unexpected request to ${url.pathname}`)
        }
      })
      vi.stubGlobal('fetch', fetchMock)
      const before = await load()
      await Fx.run(dispatchSocialPosts(platformEnv, before, update))
      expect(fetchMock).not.toHaveBeenCalled()
      platformEnv.SOCIAL_PUBLISH_ENABLED = 'true'
      await Promise.all([
        Fx.run(dispatchSocialPosts(platformEnv, before, update)),
        Fx.run(dispatchSocialPosts(platformEnv, before, update)),
      ])
      expect(submissions).toEqual([
        {
          key: expect.stringMatching(/^[0-9a-f]{64}$/),
          body: {
            publishNow: true,
            content: 'Latest updates',
            platforms: [
              {
                platform: network,
                accountId: 'social-account',
                ...(platform === 'TikTok' ? { platformOptions: audience } : {}),
              },
            ],
            ...(mediaUrl ? { mediaItems: [{ type: mediaType, url: mediaUrl }] } : {}),
          },
        },
      ])
      expect((await load()).posts[0].status).toBe('publishing')
      if (platform === 'TikTok') {
        // An existing job was claimed with the original composer's serialized
        // settings. A migration must neither change that fingerprint nor resubmit it.
        const post = workspace.posts[0]
        const fingerprint = createHash('sha256')
          .update(
            JSON.stringify([
              post.text,
              post.scheduledAt,
              post.platform,
              post.fileId,
              post.provider,
              post.accountId,
              post.mediaUrl,
              post.mediaApproved,
              audience,
            ]),
          )
          .digest('hex')
        expect(
          sqlite.prepare('SELECT fingerprint FROM social_publish_attempts WHERE post_id=?').get(post.id),
        ).toMatchObject({ fingerprint })
      }
      platformEnv.SOCIAL_PUBLISH_ENABLED = 'false'
      vi.setSystemTime(Date.now() + 60_000)
      await Fx.run(dispatchSocialPosts(platformEnv, await load(), update))
      expect((await load()).posts[0].status).toBe('publishing')
      jobStatus = 'succeeded'
      vi.setSystemTime(Date.now() + 60_000)
      await Fx.run(dispatchSocialPosts(platformEnv, await load(), update))
      expect((await load()).posts[0]).toMatchObject({
        status: 'published',
        url: `https://www.${network}.com/example-post`,
      })
      expect(submissions).toHaveLength(1)
    },
  )

  it('bounds publishing time and allows a reviewed post to be removed or replaced by a fresh draft only', async () => {
    const admin = {
      id: 'administrator',
      name: 'Admin',
      email: '',
      active: true,
      role: 'admin',
      access: [],
      quotaGB: 1,
    } as Workspace['members'][number]
    workspace.members = [admin]
    const item = {
      id: 'old',
      text: 'Pending',
      platform: 'Facebook',
      scheduledAt: new Date().toISOString(),
      status: 'publishing',
      fileId: '',
      provider: 'zernio',
      accountId: 'acct',
    } as const
    workspace.posts = [item]
    sqlite
      .prepare('INSERT INTO workspace_state VALUES (1, ?, 1, ?, ?)')
      .run(JSON.stringify(workspace), 'seed', '')
    const old = Date.now() - 86_400_000
    sqlite
      .prepare(
        "INSERT INTO social_publish_attempts (post_id,fingerprint,status,updated_at,started_at,provider_post_id) VALUES ('old','stale','sending',?,?, 'remote')",
      )
      .run(Date.now(), old)
    const crm = env as Env
    expect(() => mergeScopedWorkspace(workspace, { ...workspace, posts: [] }, admin)).toThrow()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await Fx.run(dispatchSocialPosts(crm, workspace, (handler) => mutateWorkspace(crm, handler)))
    const current = (await requireWorkspace(crm)).workspace
    expect(current.posts[0].status).toBe('review')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(mergeScopedWorkspace(current, { ...current, posts: [] }, admin).posts).toHaveLength(0)
    expect(() =>
      mergeScopedWorkspace(current, { ...current, posts: [{ ...item, status: 'scheduled' }] }, admin),
    ).toThrow()
    const draft = { ...item, id: 'fresh', status: 'draft', scheduledAt: '' } as const
    expect(mergeScopedWorkspace(current, { ...current, posts: [draft] }, admin).posts).toEqual([draft])
  })

  it('rejects CRM media and avoids retrying an uncertain Zernio submission', async () => {
    const post = {
      provider: 'zernio',
      platform: 'Instagram',
      status: 'scheduled',
      accountId: 'instagram-account',
      text: 'Publishable media',
      scheduledAt: new Date(Date.now() - 60_000).toISOString(),
      mediaApproved: true,
    } as const
    workspace.posts.push(
      { ...post, id: 'crm-file', fileId: 'private-file' },
      { ...post, id: 'crm-link', fileId: '', mediaUrl: 'https://crm.example.com/api/files/private-file.jpg' },
      { ...post, id: 'public-link', fileId: '', mediaUrl: 'https://cdn.example.com/public.jpg' },
    )
    sqlite
      .prepare('INSERT INTO workspace_state VALUES (1, ?, 1, ?, ?)')
      .run(JSON.stringify(workspace), 'seed', '')
    const platformEnv = { ...env, ZERNIO_API_KEY: 'mock-key', SOCIAL_PUBLISH_ENABLED: 'true' } as Env
    const load = async () => (await requireWorkspace(platformEnv)).workspace
    const update = (handler: Parameters<typeof mutateWorkspace>[1]) => mutateWorkspace(platformEnv, handler)
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (request) => {
      const path = new URL(String(request)).pathname
      if (path === '/v2/accounts/instagram-account')
        return Response.json({ id: 'instagram-account', status: 'connected', platform: 'instagram' })
      if (path === '/v2/media/validations') return Response.json({ valid: true, type: 'image' })
      throw new Error('Connection dropped after sending')
    })
    vi.stubGlobal('fetch', fetchMock)
    await Fx.run(dispatchSocialPosts(platformEnv, await load(), update))
    expect((await load()).posts.map(({ status }) => status)).toEqual(['failed', 'failed', 'review'])
    expect(fetchMock).toHaveBeenCalledTimes(3)
    vi.setSystemTime(Date.now() + 60_000)
    await Fx.run(dispatchSocialPosts(platformEnv, await load(), update))
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })
})
