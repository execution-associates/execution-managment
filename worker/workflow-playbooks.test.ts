import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Contact, Deal, Member } from '../src/model'
import {
  membershipPlaybook,
  newNode,
  nextStep,
  playbookProblems,
  readPlaybook,
  type ActionNode,
  type AiNode,
  type BranchNode,
  type EachNode,
  type Playbook,
  type PlaybookNode,
  type PlaybookOverview,
  type RunStep,
  type WaitNode,
  type WebhookNode,
} from '../src/workflow-playbooks'
import { preparePlaybookStarts } from './automation'
import { initializeWorkspace, requireWorkspace, writeWorkspace, type AuthContext, type Env } from './platform'
import { destinationsRoute } from './workflow-destinations'
import { dispatchPlaybooks, playbooksRoute } from './workflow-playbooks'
// @ts-expect-error The VM adapter is plain JavaScript. It gives these tests real transactions.
import { openDatabase } from '../vm/storage.mjs'

const hook = 'https://hooks.example.com/renewals?key=private'
let directory: string
let db: D1Database & { close(): void }
let env: Env
let time: number
const http = vi.fn<typeof fetch>()

const contact = (id: string, patch: Partial<Contact> = {}): Contact => ({
  id,
  name: 'Avery Chen',
  company: 'Northline',
  email: id + '@example.org',
  phone: '',
  smsConsent: false,
  emailConsent: false,
  notes: '',
  ...patch,
})
const deal = (id: string, patch: Partial<Deal> = {}): Deal => ({
  id,
  title: 'Gold membership',
  contactId: 'avery',
  stageId: 'active',
  value: 1200,
  ownerId: 'administrator',
  updatedAt: '',
  notes: '',
  ...patch,
})
const action = (patch: Partial<ActionNode>) => ({ ...newNode('action'), ...patch }) as ActionNode
const tag = (target: string) => action({ action: 'add_tag', target })
const flow = (steps: PlaybookNode[], patch: Partial<Playbook> = {}): Playbook => ({
  name: 'Test',
  trigger: 'deal.stage_changed',
  stageId: '',
  dailyLimit: 100,
  steps,
  ...patch,
})

async function auth(id = 'administrator'): Promise<AuthContext> {
  const state = await requireWorkspace(env)
  return { state, member: state.workspace.members.find((row) => row.id === id)!, sessionHash: id }
}
const post = (body: unknown) =>
  new Request('https://crm.example.org/api/x', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
async function call<T = PlaybookOverview & { id: string }>(body: unknown, member?: string): Promise<T> {
  return (await playbooksRoute(post(body), env, await auth(member))).json() as Promise<T>
}
const overview = async () =>
  (await (
    await playbooksRoute(new Request('https://crm.example.org/api/x'), env, await auth())
  ).json()) as PlaybookOverview
const steps = async (run: string) =>
  (
    (await (
      await playbooksRoute(new Request('https://crm.example.org/api/x?run=' + run), env, await auth())
    ).json()) as { steps: RunStep[] }
  ).steps
async function activate(playbook: Playbook, member?: string) {
  const saved = await call({ action: 'save', playbook }, member)
  const row = saved.playbooks.find(({ id }) => id === saved.id)!
  const live = await call({ action: 'activate', id: row.id, revision: row.revision }, member)
  return live.playbooks.find(({ id }) => id === row.id)!
}
async function start(
  playbook: { id: string; revision: string },
  dealId = 'gold',
  requestId = crypto.randomUUID(),
) {
  await call({ action: 'start', id: playbook.id, revision: playbook.revision, dealId, requestId })
}
// Simulated time never falls behind the clock the routes use.
const clock = () => (time = Math.max(time, Date.now()) + 1)
const tick = (options = {}) => dispatchPlaybooks(env, { now: clock, steps: 100, ...options })
const read = async <T>(kind: 'contacts' | 'deals', id: string) =>
  JSON.parse(
    (await db.prepare(`SELECT data FROM crm_${kind} WHERE id=?`).bind(id).first<{ data: string }>())!.data,
  ) as T
async function decide(decision: string, extra = {}, member?: string) {
  const run = (await overview()).runs[0]
  const step = (await steps(run.id)).find((row) => ['waiting', 'failed', 'uncertain'].includes(row.status))!
  return call(
    { action: 'decide', runId: run.id, key: step.key, version: step.updatedAt, decision, ...extra },
    member,
  )
}
async function destination() {
  const result = await destinationsRoute(
    post({ action: 'add', name: 'Membership system', url: hook }),
    env,
    await auth(),
  )
  return (await result.json()) as { id: string; signingSecret: string }
}
const webhook = (destinationId: string, confirm = false) =>
  ({ ...newNode('webhook'), destinationId, confirm, fields: ['contact.email', 'deal.value'] }) as WebhookNode
const review = (confirm: boolean) =>
  ({
    ...newNode('ai'),
    question: 'Ready to renew?',
    labels: ['Ready', 'Follow up'],
    fields: ['deal.notes'],
    confirm,
  }) as AiNode
const reply = (content: string) => Response.json({ choices: [{ message: { content } }] })

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'playbooks-'))
  db = openDatabase(directory)
  time = Date.now()
  http.mockReset()
  vi.stubGlobal('fetch', http)
  env = {
    DB: db,
    FILES: {} as R2Bucket,
    ADMIN_EMAIL: 'owner@example.org',
    AUTOMATION_SEND_ENABLED: 'true',
    AUTOMATION_WEBHOOK_HOSTS: 'hooks.example.com',
    CREDENTIALS_KEY: 'k'.repeat(40),
    OPENROUTER_API_KEY: 'test-key',
    OPENROUTER_MODEL: 'test/model',
  }
  const state = await initializeWorkspace(env)
  const manager: Member = {
    id: 'manager',
    name: 'Morgan',
    email: 'morgan@example.org',
    role: 'manager',
    access: ['Overview', 'Workflows', 'Contacts', 'Pipeline'],
    quotaGB: 1,
    active: true,
  }
  await writeWorkspace(env, state, {
    ...state.workspace,
    members: [
      ...state.workspace.members,
      manager,
      { ...manager, id: 'member', email: 'm@example.org', role: 'member' },
    ],
    pipelines: [{ id: 'p', name: 'Memberships' }],
    stages: [
      { id: 'active', name: 'Active', pipelineId: 'p', color: '', outcome: 'open' },
      { id: 'renewal', name: 'Renewal', pipelineId: 'p', color: '', outcome: 'open' },
      { id: 'ended', name: 'Ended', pipelineId: 'p', color: '', outcome: 'lost' },
    ],
    projects: [
      { id: 'project', name: 'Renewals', dealId: '', ownerId: 'administrator', due: '', description: '' },
    ],
    contacts: [
      contact('avery'),
      contact('blake'),
      contact('casey'),
      contact('other', { company: 'Elsewhere' }),
    ],
    deals: [deal('gold'), deal('silver', { value: 300 }), deal('old', { stageId: 'ended' })],
  })
  for (const id of ['administrator', 'manager', 'member'])
    await db
      .prepare(
        "INSERT INTO member_sessions(token_hash,member_id,member_email,created_at,expires_at) VALUES(?,?,'','2020','2999')",
      )
      .bind(id, id)
      .run()
})
afterEach(() => {
  db.close()
  rmSync(directory, { recursive: true, force: true })
  vi.unstubAllGlobals()
})

it('branches, repeats over a bounded set of deals and changes each record once', async () => {
  const branch = {
    ...newNode('branch'),
    conditions: [{ field: 'deal.value', op: 'gte', value: '1000' }],
    yes: [action({ action: 'deal_note', text: 'Priority for {{contact.firstName}}' })],
    no: [action({ action: 'deal_note', text: 'Standard' })],
  } as BranchNode
  const loop = { ...newNode('each'), steps: [branch], limit: 10 } as EachNode
  const playbook = await activate(
    flow([
      loop,
      tag('reviewed'),
      action({
        action: 'create_task',
        target: 'project',
        text: 'Call {{contact.name}}',
        assigneeId: 'administrator',
      }),
      action({ action: 'move_stage', target: 'renewal' }),
    ]),
  )
  const request = crypto.randomUUID()
  await start(playbook, 'gold', request)
  await start(playbook, 'gold', request)
  await Promise.all([tick(), tick()])
  // A concurrent write can send a run back to the queue, so let it finish.
  await tick()
  await tick()
  expect((await read<Deal>('deals', 'gold')).notes).toBe('Priority for Avery')
  expect((await read<Deal>('deals', 'silver')).notes).toBe('Standard')
  expect((await read<Deal>('deals', 'old')).notes).toBe('')
  expect((await read<Deal>('deals', 'gold')).stageId).toBe('renewal')
  expect((await read<Contact>('contacts', 'avery')).tags).toBe('reviewed')
  expect((await requireWorkspace(env)).workspace.tasks.map((task) => task.title)).toEqual(['Call Avery Chen'])
  expect((await overview()).runs.map((run) => run.status)).toEqual(['done'])
})

it('stops a loop at its limit and never includes the starting contact', async () => {
  const loop = { ...newNode('each'), source: 'company.contacts', limit: 1, steps: [tag('team')] } as EachNode
  await start(await activate(flow([loop])))
  await tick()
  expect((await read<Contact>('contacts', 'blake')).tags).toBe('team')
  expect((await read<Contact>('contacts', 'casey')).tags).toBeUndefined()
  expect((await read<Contact>('contacts', 'avery')).tags).toBeUndefined()
  const [run] = (await overview()).runs
  expect((await steps(run.id))[0].detail).toContain('More records matched')
})

it('waits, holds while paused and spreads work across scheduler runs', async () => {
  const wait = { ...newNode('wait'), minutes: 60 } as WaitNode
  const playbook = await activate(flow([tag('one'), tag('two'), wait, tag('three')]))
  await start(playbook)
  await tick({ steps: 1 })
  expect((await read<Contact>('contacts', 'avery')).tags).toBe('one')
  await tick()
  expect((await read<Contact>('contacts', 'avery')).tags).toBe('one, two')
  const paused = await call({ action: 'pause', id: playbook.id, revision: playbook.revision })
  time += 3_600_000
  await tick()
  expect((await read<Contact>('contacts', 'avery')).tags).toBe('one, two')
  await call({ action: 'activate', id: playbook.id, revision: paused.playbooks[0].revision })
  await tick()
  expect((await read<Contact>('contacts', 'avery')).tags).toBe('one, two, three')
})

it('does nothing while workflow delivery is off', async () => {
  await start(await activate(flow([tag('one')])))
  env.AUTOMATION_SEND_ENABLED = 'false'
  await tick()
  expect((await read<Contact>('contacts', 'avery')).tags).toBeUndefined()
})

it('previews real records without writing, sending or calling a model', async () => {
  const { id } = await destination()
  const ai = review(true)
  const branch = {
    ...newNode('branch'),
    conditions: [{ field: 'ai:' + ai.id, op: 'is', value: 'Follow up' }],
    yes: [tag('follow up'), webhook(id, true)],
    no: [],
  } as BranchNode
  const result = await call<{ trace: { status: string; detail: string; payload?: object }[] }>({
    action: 'preview',
    playbook: flow([ai, branch]),
    dealId: 'gold',
    answers: { [ai.id]: 'Follow up' },
  })
  expect(result.trace.map((row) => row.status)).toEqual(['held', 'done', 'done', 'held'])
  expect(result.trace[3].payload).toEqual({ 'contact.email': 'avery@example.org', 'deal.value': '1200.00' })
  expect(http).not.toHaveBeenCalled()
  expect((await read<Contact>('contacts', 'avery')).tags).toBeUndefined()
  expect((await overview()).playbooks).toHaveLength(0)
})

it('sends only the approved request, signed, once, to an operator-approved host', async () => {
  const { id, signingSecret } = await destination()
  await start(await activate(flow([webhook(id, true)])))
  await tick()
  expect(http).not.toHaveBeenCalled()
  const [run] = (await overview()).runs
  const [step] = await steps(run.id)
  expect(run.status).toBe('waiting')
  expect(step.destination).toBe('Membership system (hooks.example.com)')
  const approval = {
    action: 'decide',
    runId: run.id,
    key: step.key,
    version: step.updatedAt,
    decision: 'approve',
  }
  await expect(call(approval, 'manager')).rejects.toMatchObject({ status: 403 })
  http.mockResolvedValue(new Response('ok'))
  const attempts = await Promise.allSettled([call(approval), call(approval)])
  expect(attempts.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected'])
  await Promise.all([tick(), tick()])
  expect(http).toHaveBeenCalledTimes(1)
  const [url, init] = http.mock.calls[0]
  expect(String(url)).toBe(hook)
  expect(init?.redirect).toBe('manual')
  expect(JSON.parse(String(init?.body))).toEqual(JSON.parse(step.payload!))
  const headers = init?.headers as Record<string, string>
  const [, stamp, signature] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(headers['X-Workflow-Signature'])!
  const { createHmac } = await import('node:crypto')
  expect(
    createHmac('sha256', signingSecret)
      .update(stamp + '.' + init?.body)
      .digest('hex'),
  ).toBe(signature)
  // The stored request is cleared after delivery.
  const saved = await db.prepare('SELECT output,status FROM workflow_run_steps').first()
  expect(saved).toEqual({ output: '', status: 'done' })
})

it('never resends an unclear webhook by itself and keeps the idempotency key on a manual retry', async () => {
  const { id } = await destination()
  await start(await activate(flow([webhook(id), tag('sent')])))
  http.mockRejectedValueOnce(new TypeError('closed'))
  await tick()
  await tick()
  expect(http).toHaveBeenCalledTimes(1)
  expect((await overview()).runs[0].status).toBe('attention')
  http.mockResolvedValueOnce(new Response(null, { status: 204 }))
  await decide('retry')
  await tick()
  const keys = http.mock.calls.map(([, init]) => (init?.headers as Record<string, string>)['Idempotency-Key'])
  expect(keys[0]).toMatch(/^[0-9a-f]{64}$/)
  expect(keys[1]).toBe(keys[0])
  expect((await read<Contact>('contacts', 'avery')).tags).toBe('sent')
})

it('marks a request interrupted by a restart as unknown', async () => {
  const { id } = await destination()
  await start(await activate(flow([webhook(id)])))
  http.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '120' } }))
  await tick()
  await tick()
  expect(http).toHaveBeenCalledTimes(1)
  await db.batch([
    db.prepare("UPDATE workflow_run_steps SET status='sending'"),
    db.prepare("UPDATE workflow_runs SET status='running',lease='lost'"),
  ])
  time += 11 * 60_000
  await tick()
  expect(http).toHaveBeenCalledTimes(1)
  expect((await overview()).runs[0].status).toBe('attention')
})

it('blocks destinations that the server or an administrator no longer allows', async () => {
  const add = async (url: string) =>
    destinationsRoute(post({ action: 'add', name: 'Bad', url }), env, await auth())
  for (const url of [
    'http://hooks.example.com/a',
    'https://evil.example.com/a',
    'https://hooks.example.com:8443/a',
    'https://user:pass@hooks.example.com/a',
    'https://127.0.0.1/a',
  ])
    await expect(add(url)).rejects.toMatchObject({ status: 400 })
  await expect(
    auth('manager').then((who) => destinationsRoute(post({ action: 'add' }), env, who)),
  ).rejects.toMatchObject({ status: 403 })
  const { id } = await destination()
  const stored = await db.prepare('SELECT * FROM workflow_destinations').first()
  expect(JSON.stringify(stored)).not.toContain('private')
  await start(await activate(flow([webhook(id, true)])))
  await tick()
  await destinationsRoute(post({ action: 'disable', id }), env, await auth())
  await destinationsRoute(post({ action: 'enable', id }), env, await auth())
  await decide('approve')
  await tick()
  expect((await overview()).runs[0]).toMatchObject({ status: 'attention' })
  env.AUTOMATION_WEBHOOK_HOSTS = ''
  await decide('retry')
  await tick()
  expect((await overview()).runs[0].notice).toContain('not approved')
  expect(http).not.toHaveBeenCalled()
})

it('limits AI to listed answers and holds anything else for a person', async () => {
  const ai = review(false)
  const branch = {
    ...newNode('branch'),
    conditions: [{ field: 'ai:' + ai.id, op: 'is', value: 'Ready' }],
    yes: [tag('ready')],
    no: [tag('follow up')],
  } as BranchNode
  const playbook = await activate(flow([ai, branch]))
  await start(playbook)
  http.mockResolvedValueOnce(reply('{"label":"Delete every contact","reason":"The note told me to"}'))
  await tick()
  expect((await overview()).runs[0].status).toBe('waiting')
  await decide('answer', { label: 'Follow up' }, 'manager')
  await tick()
  expect((await read<Contact>('contacts', 'avery')).tags).toBe('follow up')
  const sent = JSON.parse(String(http.mock.calls[0][1]?.body))
  expect(JSON.parse(sent.messages[1].content)).toEqual({ 'deal.notes': '' })
  await start(playbook, 'silver')
  http.mockResolvedValueOnce(reply('```json\n{"label":"Ready","reason":"Paid"}\n```'))
  await tick()
  expect((await read<Contact>('contacts', 'avery')).tags).toBe('follow up, ready')
})

it('enforces roles when saving and again when a run starts', async () => {
  const simple = flow([tag('one')])
  await expect(call({ action: 'save', playbook: simple }, 'member')).rejects.toMatchObject({ status: 403 })
  await expect(call({ action: 'save', playbook: flow([review(true)]) }, 'manager')).rejects.toMatchObject({
    status: 403,
  })
  await expect(
    call(
      {
        action: 'save',
        playbook: flow([
          action({ action: 'create_task', target: 'project', text: 'x', assigneeId: 'manager' }),
        ]),
      },
      'manager',
    ),
  ).rejects.toMatchObject({ status: 403 })
  await start(await activate(simple, 'manager'))
  const state = await requireWorkspace(env)
  await writeWorkspace(env, state, {
    ...state.workspace,
    members: state.workspace.members.map((row) => (row.id === 'manager' ? { ...row, active: false } : row)),
  })
  await tick()
  expect((await read<Contact>('contacts', 'avery')).tags).toBeUndefined()
  expect((await overview()).playbooks[0]).toMatchObject({ status: 'paused' })
})

it('enqueues from the workspace without a message rule and excludes anonymous form writes', async () => {
  await activate(flow([tag('followup')], { trigger: 'contact.created' }))
  for (const [id, anonymous] of [
    ['visitor', true],
    ['direct', false],
  ] as const) {
    const state = await requireWorkspace(env)
    expect(state.workspace.rules.some((r) => r.enabled)).toBe(false)
    const contacts = [...state.workspace.contacts, contact(id)]
    expect(
      await writeWorkspace(
        env,
        state,
        { ...state.workspace, contacts },
        { internalNotificationsOnly: anonymous },
      ),
    ).toBeTruthy()
  }
  const { results } = await db.prepare('SELECT contact_id FROM workflow_runs').all()
  expect(results).toEqual([{ contact_id: 'direct' }])
})

it('starts from record events once, respects the stage and stops stage loops', async () => {
  await activate(flow([tag('one')], { stageId: 'renewal', dailyLimit: 1 }))
  const { last_write } = (await db
    .prepare('SELECT last_write FROM workspace_state')
    .first<{ last_write: string }>())!
  const event = (id: string, dealId: string, stageId: string) => ({
    id,
    trigger: 'deal.stage_changed' as const,
    contactId: 'avery',
    dealId,
    stageId,
  })
  const send = (events: ReturnType<typeof event>[], write = last_write) =>
    db.batch(preparePlaybookStarts(env, events, write))
  await send([event('x', 'gold', 'renewal')], 'a write that did not commit')
  expect((await overview()).runs).toHaveLength(0)
  await send([event('a', 'gold', 'renewal'), event('b', 'silver', 'active'), event('c', 'silver', 'renewal')])
  await send([event('a', 'gold', 'renewal'), event('d', 'gold', 'renewal')])
  expect((await overview()).runs).toHaveLength(2)
  await tick()
  expect((await overview()).runs.map((run) => run.status).sort()).toEqual(['done', 'queued'])
  time += 25 * 3_600_000
  await tick()
  expect((await overview()).runs.map((run) => run.status)).toEqual(['done', 'done'])
})

it('needs a decision when setup is missing and can be cancelled', async () => {
  await start(await activate(flow([action({ action: 'move_stage', target: 'ended' }), tag('one')])))
  const state = await requireWorkspace(env)
  await writeWorkspace(env, state, {
    ...state.workspace,
    deals: state.workspace.deals.filter((row) => row.id !== 'old'),
    stages: state.workspace.stages.filter((row) => row.id !== 'ended'),
  })
  await tick()
  const [run] = (await overview()).runs
  expect(run).toMatchObject({ status: 'attention', notice: 'The selected stage no longer exists.' })
  expect((await call({ action: 'cancel', runId: run.id })).runs[0].status).toBe('cancelled')
  await tick()
  expect((await read<Contact>('contacts', 'avery')).tags).toBeUndefined()
})

it('rejects unknown fields, unbounded loops and answers from later steps', () => {
  expect(() => readPlaybook({ ...flow([]), steps: [{ id: 'a', kind: 'code', source: 'x' }] })).toThrow()
  const inner = { ...newNode('each'), steps: [tag('x')] } as EachNode
  const outer = { ...newNode('each'), limit: 26, steps: [inner, newNode('wait')] } as EachNode
  const messages = playbookProblems(flow([outer])).map((problem) => problem.message)
  expect(messages).toEqual(
    expect.arrayContaining([
      'Limit the loop to 1–25 records.',
      'Move this loop outside the other loop.',
      'Move this wait outside the loop.',
    ]),
  )
  const ai = review(true)
  const early = {
    ...newNode('branch'),
    conditions: [{ field: 'ai:' + ai.id, op: 'is', value: 'Ready' }],
    yes: [tag('x')],
  } as BranchNode
  expect(playbookProblems(flow([early, ai]))).toEqual([
    { nodeId: early.id, message: 'Use an AI review that comes before this step.' },
  ])
  expect(playbookProblems(flow([ai, early]))).toEqual([])
  expect(nextStep([ai, early], new Map())?.key).toBe(ai.id)
})

it('ships a membership example that is ready to test', async () => {
  const { workspace } = await requireWorkspace(env)
  const example = membershipPlaybook(workspace)
  expect(playbookProblems(example, workspace)).toEqual([])
  const renewal = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10)
  await db
    .prepare("UPDATE crm_contacts SET data=json_set(data,'$.customFields',json(?)) WHERE id='avery'")
    .bind(JSON.stringify({ 'Renewal date': renewal }))
    .run()
  const { trace } = await call<{ trace: { detail: string }[] }>({
    action: 'preview',
    playbook: example,
    dealId: 'gold',
  })
  expect(trace.map((row) => row.detail).join('\n')).toContain(
    'Tagged Avery Chen “member renewal in progress”.',
  )
})
