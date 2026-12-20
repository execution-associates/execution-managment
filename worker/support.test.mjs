import * as Fx from './effects'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createHmac } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import runtime from './runtime'
import { localFiles, openDatabase } from '../vm/storage.mjs'
import { dispatchSupport, receiveSupport } from './support'
import { storeInboundEmail } from './files'

const crm = 'https://crm.example.org',
  website = 'https://example.org'
const visitor = 'a'.repeat(64),
  other = 'b'.repeat(64)
const config = {
  name: 'Acme care',
  instructions: 'Open from 9 to 5.',
  engine: 'cli',
  model: '',
  web: true,
  email: false,
  sms: false,
  messenger: false,
  automatic: false,
}
let env, dir, cookie, fetcher

function request(path, body, headers = {}, host = crm) {
  return runtime.fetch(
    new Request(host + path, {
      method: body ? 'POST' : 'GET',
      headers: { Origin: host, 'Content-Type': 'application/json', ...headers },
      body: body ? JSON.stringify(body) : undefined,
    }),
    env,
    {},
  )
}
async function ok(response) {
  const result = await response
  const text = await result.text()
  expect(result.status, text).toBe(200)
  return JSON.parse(text)
}
function admin(body) {
  return ok(request('/api/support', body, { cookie }))
}
function setup(overrides = {}) {
  return admin({ action: 'settings', settings: { ...config, ...overrides } })
}
function chat(text, token = visitor, nonce = crypto.randomUUID()) {
  return ok(request('/support/chat', { token, ...(text ? { nonce, text } : {}) }))
}
function cli(body) {
  return ok(request('/api/support/cli', body, { Authorization: 'Bearer ' + env.SUPPORT_TOKEN }))
}
async function claim() {
  return (await cli({ action: 'next' })).job
}
async function complete(job, text) {
  return (await cli({ action: 'complete', claim: job.claim, text })).accepted
}

beforeEach(async () => {
  fetcher = vi.fn(async () => {
    throw new Error('Unexpected outbound call')
  })
  vi.stubGlobal('fetch', fetcher)
  dir = mkdtempSync(join(tmpdir(), 'crm-support-'))
  env = {
    DB: openDatabase(dir),
    FILES: localFiles(dir),
    ADMIN_TOKEN: crypto.randomUUID(),
    ADMIN_EMAIL: 'support@example.org',
    SUPPORT_TOKEN: crypto.randomUUID(),
    PUBLIC_URL: crm,
    WEBSITE_ORIGIN: website,
  }
  cookie = (await request('/api/login', { token: env.ADMIN_TOKEN })).headers.get('set-cookie').split(';')[0]
})
afterEach(() => {
  vi.unstubAllGlobals()
  env.DB.close()
  rmSync(dir, { recursive: true, force: true })
})

it('keeps support off by default, protects configuration and limits the CLI to its dedicated token', async () => {
  expect((await request('/support')).status).toBe(404)
  expect((await request('/support/chat', { token: visitor })).status).toBe(404)
  expect((await request('/api/support')).status).toBe(401)
  expect((await request('/api/support', null, { cookie }, website)).status).toBe(404)
  expect((await admin()).settings).toMatchObject({
    web: false,
    email: false,
    sms: false,
    messenger: false,
    automatic: false,
  })
  const settings = { action: 'settings', settings: config }
  expect((await request('/api/support', settings, { cookie, Origin: website })).status).toBe(403)
  expect(
    (
      await request(
        '/api/support',
        { ...settings, settings: { ...config, automatic: true, instructions: '' } },
        { cookie },
      )
    ).status,
  ).toBe(400)
  await setup({ name: '<b>Acme</b>' })
  expect((await request('/api/support/cli', { action: 'next' }, { cookie })).status).toBe(403)
  expect(
    (await request('/api/support/cli', { action: 'next' }, { Authorization: 'Bearer ' + env.ADMIN_TOKEN }))
      .status,
  ).toBe(403)
  const page = await request('/support')
  expect(page.status).toBe(200)
  const html = await page.text()
  expect(html).toContain('&lt;b&gt;Acme&lt;/b&gt;')
  expect(html).not.toContain(config.instructions)
  expect(html).not.toContain(env.SUPPORT_TOKEN)
  expect((await request('/support/chat', { token: visitor }, { Origin: website })).status).toBe(403)
  expect((await request('/support/chat', { token: 'short' })).status).toBe(400)
})

it('isolates chat sessions, deduplicates retried messages and keeps drafts private', async () => {
  await setup()
  const nonce = crypto.randomUUID()
  await chat('Hello', visitor, nonce)
  await chat('Hello', visitor, nonce)
  expect((await chat()).messages).toHaveLength(1)
  expect((await chat(null, other)).messages).toEqual([])
  const jobs = await Promise.all([claim(), claim()])
  expect(jobs.filter(Boolean)).toHaveLength(1)
  const job = jobs.find(Boolean)
  expect(job.messages.at(-1)).toEqual({ role: 'user', content: 'Hello' })
  expect(JSON.stringify(job)).not.toContain(visitor)
  expect(await complete(job, 'Draft only')).toBe(true)
  expect(await complete(job, 'Duplicate reply')).toBe(false)
  const [thread] = (await admin()).conversations
  expect(thread.messages.at(-1)).toMatchObject({ role: 'draft', text: 'Draft only' })
  expect(JSON.stringify(thread)).not.toContain(visitor)
  expect((await chat()).messages).toHaveLength(1)
  await chat('Different visitor', other, nonce)
  const second = await claim()
  expect(second.messages.filter((m) => m.role === 'user')).toEqual([
    { role: 'user', content: 'Different visitor' },
  ])
  expect(JSON.stringify(second)).not.toContain('Draft only')
  expect(
    (await admin({ action: 'dismiss', id: thread.id })).conversations.find((c) => c.id === thread.id)
      .messages,
  ).toHaveLength(1)
  expect(fetcher).not.toHaveBeenCalled()
})

it('invalidates pending completions after a new message, admin pause or configuration change', async () => {
  await setup({ automatic: true })
  await chat('First question')
  const first = await claim()
  await chat('New information')
  expect(await complete(first, 'Stale')).toBe(false)
  const current = await claim()
  expect(current.messages.at(-1).content).toBe('New information')
  const [{ id }] = (await admin()).conversations
  await admin({ action: 'pause', id, paused: true })
  expect(await complete(current, 'Paused')).toBe(false)
  await chat('Question while paused')
  expect(await claim()).toBeNull()
  await admin({ action: 'pause', id, paused: false })
  await chat('Resume')
  const resumed = await claim()
  await setup({ automatic: true, instructions: 'New policy' })
  expect(await complete(resumed, 'Outdated')).toBe(false)
  expect((await chat()).messages.every((m) => m.role === 'user')).toBe(true)
  expect(fetcher).not.toHaveBeenCalled()
})

it('allows a human reply to take over and honors explicit requests for a person', async () => {
  await setup({ automatic: true })
  await chat('Help me')
  const job = await claim()
  const [{ id }] = (await admin()).conversations
  await admin({ action: 'reply', id, text: 'I can help.' })
  expect(await complete(job, 'Late bot reply')).toBe(false)
  const reply = await chat()
  expect(reply.paused).toBe(true)
  expect(reply.messages.at(-1)).toMatchObject({ role: 'agent', text: 'I can help.' })
  expect((await chat('Human!', other)).paused).toBe(true)
  expect(await claim()).toBeNull()
  expect((await chat(null, other)).messages).toHaveLength(1)
})

it('keeps direct Cloudflare email in review even when automatic replies are on', async () => {
  const send = vi.fn(async () => ({ messageId: 'mock-send' }))
  Object.assign(env, {
    INBOX_SEND_DOMAIN: 'example.org',
    SUPPORT_INBOX_EMAIL: env.ADMIN_EMAIL,
    EMAIL: { send },
  })
  await setup({ email: true, automatic: true })
  const sender = 'visitor@example.net'
  const raw = new TextEncoder().encode(
    'From: ' + sender + '\r\nTo: ' + env.ADMIN_EMAIL + '\r\nSubject: Help\r\n\r\nHelp me please',
  ).buffer
  const metadata = {
    recipient: env.ADMIN_EMAIL,
    sender,
    subject: 'Help',
    contentType: 'text/plain',
    transferEncoding: '7bit',
  }
  await Fx.run(storeInboundEmail(env, metadata, raw))
  await Fx.run(storeInboundEmail(env, metadata, raw))
  const job = await claim()
  expect(job.messages.at(-1).content).toContain('Help me please')
  expect(await complete(job, 'Draft response')).toBe(true)
  expect(send).not.toHaveBeenCalled()
  const [thread] = (await admin()).conversations
  expect(thread.channel).toBe('email')
  expect(thread.messages).toHaveLength(2)
  expect(thread.messages.at(-1)).toMatchObject({ role: 'draft', text: 'Draft response' })
  await admin({ action: 'reply', id: thread.id, text: 'Approved reply' })
  expect(send).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ from: env.ADMIN_EMAIL, to: sender, text: 'Approved reply' }),
  )
  expect(fetcher).not.toHaveBeenCalled()
})

it('dispatches through OpenRouter, handles human handoff without exposing internal responses', async () => {
  env.OPENROUTER_API_KEY = 'fake-openrouter'
  await setup({ engine: 'openrouter', model: 'mock/model', automatic: true })
  await chat('When are you open?')
  const answer = (text) => Response.json({ choices: [{ message: { content: text } }] })
  fetcher.mockResolvedValueOnce(answer('From 9 to 5.')).mockResolvedValueOnce(answer('[HANDOFF]'))
  await Fx.run(dispatchSupport(env))
  expect(fetcher).toHaveBeenCalledTimes(1)
  const [url, init] = fetcher.mock.calls[0]
  expect(url).toBe('https://openrouter.ai/api/v1/chat/completions')
  expect(init.redirect).toBe('error')
  expect(init.headers.Authorization).toBe('Bearer fake-openrouter')
  expect(JSON.parse(init.body)).toMatchObject({
    model: 'mock/model',
    messages: [
      { role: 'system', content: expect.stringContaining(config.instructions) },
      { role: 'user', content: 'When are you open?' },
    ],
  })
  expect(init.body).not.toContain(visitor)
  expect((await chat()).messages.at(-1)).toMatchObject({ role: 'assistant', text: 'From 9 to 5.' })
  await chat('Can I change my account?')
  await Fx.run(dispatchSupport(env))
  const handoff = await chat()
  expect(handoff.paused).toBe(true)
  expect(handoff.messages.at(-1).role).toBe('user')
  expect(JSON.stringify(handoff)).not.toContain('[HANDOFF]')
  expect((await admin()).conversations[0].messages.at(-1).role).toBe('error')
  await Fx.run(dispatchSupport(env))
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it('survives malformed provider failures and releases support claims', async () => {
  env.OPENROUTER_API_KEY = 'fake-openrouter'
  await setup({ engine: 'openrouter', model: 'mock/model', automatic: true })
  const failures = [
    () => new Response('not json', { status: 200 }),
    () => Response.json(null),
    () => Response.json({ choices: 'not-an-array' }),
    () => Response.json({ choices: [{ message: { content: 42 } }] }),
    () => new Response(null, { status: 200 }),
    () => new Response(null, { status: 502 }),
    () => Promise.resolve(null),
    () => Promise.reject(new Error('network unreachable')),
    () => {
      throw new Error('synchronous provider failure')
    },
  ]
  for (const [index, fail] of failures.entries()) {
    const question = 'Malformed provider question ' + index
    await chat(question, 'd'.repeat(62) + String(index).padStart(2, '0'))
    fetcher.mockImplementationOnce(fail)
    await Fx.run(dispatchSupport(env))
    const row = await env.DB.prepare(
      'SELECT claim, claimed, sending, paused, messages FROM support_threads WHERE messages LIKE ?',
    )
      .bind('%' + question + '%')
      .first()
    expect(row.claim).toBeNull()
    expect(row.claimed).toBeNull()
    expect(row.sending).toBe(0)
    expect(row.paused).toBe(1)
    expect(JSON.parse(row.messages).at(-1)).toMatchObject({
      role: 'error',
      text: 'A team member needs to reply.',
    })
  }
})

it('continues dispatching after one provider failure and returns 502 for malformed practice replies', async () => {
  env.OPENROUTER_API_KEY = 'fake-openrouter'
  await setup({ engine: 'openrouter', model: 'mock/model', automatic: true })
  await chat('Fails first', 'e'.repeat(62) + '01')
  await new Promise((resolve) => setTimeout(resolve, 5))
  await chat('Succeeds second', 'e'.repeat(62) + '02')
  fetcher
    .mockResolvedValueOnce(Response.json(null))
    .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: 'Handled.' } }] }))
  await Fx.run(dispatchSupport(env))
  const threads = (await admin()).conversations
  const failed = threads.find((c) => c.sender && c.messages.at(-1)?.text === 'A team member needs to reply.')
  expect(failed.messages.at(-1).role).toBe('error')
  expect(threads.some((c) => c.messages.some((m) => m.text === 'Handled.'))).toBe(true)
  const practice = {
    action: 'practice',
    settings: { ...config, engine: 'openrouter', model: 'mock/model', automatic: true },
    question: 'When are you open?',
  }
  fetcher.mockResolvedValueOnce(Response.json(null))
  expect((await request('/api/support', practice, { cookie })).status).toBe(502)
})

it('accepts a signed Messenger webhook once and prevents replies outside the Page window', async () => {
  Object.assign(env, {
    META_PAGE_ID: '811',
    META_APP_SECRET: 'test-app-secret',
    META_VERIFY_TOKEN: 'test-verify-token',
    META_PAGE_TOKEN: 'test-page-token',
  })
  await setup({ messenger: true, automatic: true })
  const payload = {
    object: 'page',
    entry: [
      {
        id: '811',
        messaging: [
          {
            sender: { id: '723' },
            recipient: { id: '811' },
            timestamp: Date.now(),
            message: { mid: 'mid-9', text: 'Do you deliver?' },
          },
        ],
      },
    ],
  }
  const signature = createHmac('sha256', env.META_APP_SECRET).update(JSON.stringify(payload)).digest('hex')
  const post = () => request('/api/support/meta', payload, { 'X-Hub-Signature-256': 'sha256=' + signature })
  expect((await request('/api/support/meta', payload)).status).toBe(403)
  expect((await post()).status).toBe(200)
  const job = await claim()
  expect((await post()).status).toBe(200)
  fetcher.mockResolvedValueOnce(Response.json({ recipient_id: '723', message_id: 'answer-9' }))
  expect(await complete(job, 'Yes')).toBe(true)
  expect(await complete(job, 'Second reply')).toBe(false)
  expect(await claim()).toBeNull()
  const [thread] = (await admin()).conversations
  expect(thread.channel).toBe('messenger')
  expect(thread.messages.map((m) => m.text)).toEqual(['Do you deliver?', 'Yes'])
  await env.DB.prepare('UPDATE support_threads SET received=? WHERE id=?')
    .bind(Date.now() - 86_400_000, thread.id)
    .run()
  const manual = await request(
    '/api/support',
    { action: 'reply', id: thread.id, text: 'Late reply' },
    { cookie },
  )
  expect(manual.status).toBe(409)
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('routes signed Twilio texts once and blocks pending replies after STOP', async () => {
  Object.assign(env, {
    TWILIO_FROM: '+12025550123',
    TWILIO_INBOX_EMAIL: env.ADMIN_EMAIL,
    TWILIO_ACCOUNT_SID: 'AC' + '1'.repeat(32),
    TWILIO_API_KEY_SID: 'SK' + '2'.repeat(32),
    TWILIO_API_KEY_SECRET: 'test-api-secret',
    TWILIO_AUTH_TOKEN: crypto.randomUUID(),
    SUPPORT_SMS_ENABLED: 'true',
  })
  await setup({ sms: true, automatic: true })
  async function text(body, index) {
    const url = crm + '/api/twilio/inbound'
    const params = new URLSearchParams({
      To: env.TWILIO_FROM,
      From: '+12025550456',
      AccountSid: env.TWILIO_ACCOUNT_SID,
      Body: body,
      MessageSid: 'SM' + index.toString().repeat(32),
    })
    params.sort()
    const signature = createHmac('sha1', env.TWILIO_AUTH_TOKEN)
      .update(url + Array.from(params).flat().join(''))
      .digest('base64')
    const res = await runtime.fetch(
      new Request(url, { method: 'POST', body: params, headers: { 'X-Twilio-Signature': signature } }),
      env,
      {},
    )
    expect(res.status).toBe(200)
  }
  await text('Hello', 1)
  await text('Hello', 1)
  const job = await claim()
  expect(job.messages.filter((m) => m.role === 'user')).toHaveLength(1)
  fetcher.mockImplementationOnce(async () => {
    await text('Another question', 2)
    return Response.json({ sid: 'SM100' })
  })
  expect(await complete(job, 'Welcome')).toBe(true)
  expect((await admin()).conversations[0].messages.some((m) => m.text === 'Welcome')).toBe(true)
  const pending = await claim()
  expect(pending.messages.at(-1)).toEqual({ role: 'user', content: 'Another question' })
  await text('STOP', 3)
  const blocked = await request(
    '/api/support/cli',
    { action: 'complete', claim: pending.claim, text: 'Blocked reply' },
    { Authorization: 'Bearer ' + env.SUPPORT_TOKEN },
  )
  expect(blocked.status).toBe(403)
  expect((await blocked.json()).error).toContain('opted out')
  await text('Follow-up', 4)
  expect(await claim()).toBeNull()
  expect(fetcher).toHaveBeenCalledTimes(1)
  const [thread] = (await admin()).conversations
  expect(thread.channel).toBe('sms')
  expect(thread.messages.filter((m) => m.role === 'user').map((m) => m.text)).toEqual([
    'Hello',
    'Another question',
  ])
})

const teamOnly = { web: 'team', email: 'team', sms: 'team', messenger: 'team' }
const training = {
  goal: 'Help customers choose a lesson',
  handoff: 'Pass custom class requests to an instructor',
  faqs: [{ question: 'When is class?', answer: 'Tuesday at noon.' }],
}

it('isolates channel permissions and uses goals, handoff guidance and approved answers', async () => {
  const { settings } = await setup({
    ...training,
    sms: true,
    email: true,
    automatic: true,
    access: { ...teamOnly, web: 'automatic', sms: 'draft' },
  })
  expect(settings.access).toEqual({ ...teamOnly, web: 'automatic', sms: 'draft' })
  await Fx.run(receiveSupport(env, {
    channel: 'email',
    sender: 'info@example.org',
    externalId: '1',
    text: 'Human eyes only',
  }))
  expect(await claim()).toBeNull()
  await Fx.run(receiveSupport(env, {
    channel: 'sms',
    sender: '+12025550100',
    externalId: '2',
    text: 'When is class?',
  }))
  const sms = await claim()
  const guidance = sms.messages[0].content
  expect(guidance).toContain(training.goal)
  expect(guidance).toContain(training.handoff)
  expect(guidance).toContain(training.faqs[0].answer)
  expect(guidance).toContain(training.faqs[0].question)
  expect(JSON.stringify(sms)).not.toContain('Human eyes only')
  expect(await complete(sms, 'Tuesday at noon.')).toBe(true)
  const inbox = (await admin()).conversations
  expect(inbox.find((c) => c.channel === 'sms').messages.at(-1).role).toBe('draft')
  expect(inbox.find((c) => c.channel === 'email').messages).toHaveLength(1)
  await chat('Hello')
  expect(await complete(await claim(), 'Welcome')).toBe(true)
  const visitorView = await chat()
  expect(visitorView.messages.at(-1).role).toBe('assistant')
  expect(JSON.stringify(visitorView)).not.toContain('revision')
  expect(fetcher).not.toHaveBeenCalled()
})

it('keeps human replies, team-only history, old settings and paused messages out of AI context', async () => {
  await setup({ access: teamOnly })
  await chat('Team only')
  expect(await claim()).toBeNull()
  const enabled = { access: { ...teamOnly, web: 'draft' }, context: 'recent' }
  await setup(enabled)
  await chat('Question')
  const first = await claim()
  expect(first.messages.slice(1).map((m) => m.content)).toEqual(['Question'])
  const [{ id }] = (await admin()).conversations
  await admin({ action: 'reply', id, text: 'Staff reply' })
  await chat('While paused')
  await admin({ action: 'pause', id, paused: false })
  await chat('Next question')
  const second = await claim()
  expect(second.messages.slice(1).map((m) => m.content)).toEqual(['Question', 'Next question'])
  await setup({ ...enabled, goal: 'New goal' })
  expect(await complete(second, 'Obsolete reply')).toBe(false)
  await chat('New policy question')
  expect((await claim()).messages.slice(1).map((m) => m.content)).toEqual(['New policy question'])
  await setup({ ...enabled, context: 'latest' })
  await chat('First of two')
  await chat('Second of two')
  expect((await claim()).messages.slice(1).map((m) => m.content)).toEqual(['Second of two'])
})

it('refuses invalid access, context or incomplete and oversized training examples', async () => {
  for (const invalid of [
    { access: { ...teamOnly, email: 'automatic' }, email: true },
    { access: { ...teamOnly, web: 'admin' } },
    { access: {} },
    { context: 'unlimited' },
    { goal: 'g'.repeat(401) },
    { handoff: 'h'.repeat(601) },
    { faqs: Array(9).fill(training.faqs[0]) },
    { faqs: [{ question: 'Example?', answer: '  ' }] },
    { faqs: [{ question: 'Q', answer: 'a'.repeat(601) }] },
    { access: { ...teamOnly, web: 'automatic' }, instructions: '' },
  ]) {
    const res = await request(
      '/api/support',
      { action: 'settings', settings: { ...config, ...invalid } },
      { cookie },
    )
    expect(res.status).toBe(400)
  }
  expect((await admin()).settings).toMatchObject({ web: false, context: 'latest', access: teamOnly })
  const legacy = await setup({ automatic: true, email: true, sms: true })
  expect(legacy.settings.access).toEqual({
    web: 'automatic',
    sms: 'automatic',
    email: 'draft',
    messenger: 'team',
  })
  const disabled = await setup({ access: { ...teamOnly, web: 'automatic' }, web: false })
  expect(disabled.settings).toMatchObject({ access: teamOnly, automatic: false })
})

it('lets an admin practice unsaved instructions through a gateway with no customer history or delivery', async () => {
  await setup()
  await chat('Do not send this')
  const body = {
    action: 'practice',
    settings: { ...config, ...training, engine: 'openrouter', model: 'mock/model', automatic: true },
    question: 'When is class?',
  }
  expect((await request('/api/support', body)).status).toBe(401)
  expect((await request('/api/support', body, { cookie })).status).toBe(400)
  env.OPENROUTER_API_KEY = 'fake-key'
  fetcher.mockResolvedValueOnce(Response.json({ choices: [{ message: { content: 'Tuesday at noon.' } }] }))
  expect(await admin(body)).toEqual({ reply: 'Tuesday at noon.' })
  const requestBody = JSON.parse(fetcher.mock.calls[0][1].body)
  expect(requestBody.messages).toEqual([
    { role: 'system', content: expect.stringContaining(training.goal) },
    { role: 'user', content: body.question },
  ])
  expect(JSON.stringify(requestBody)).not.toContain('Do not send this')
  expect((await chat()).messages).toHaveLength(1)
  expect((await admin()).settings.goal).toBe('')
  expect((await admin()).conversations).toHaveLength(1)
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('runs CLI practice in a private session without enabling any customer channel', async () => {
  const body = { action: 'practice', settings: { ...config, ...training }, question: 'Book a lesson?' }
  expect((await request('/api/support', body, { cookie })).status).toBe(409)
  await setup({ web: false })
  const { id } = await admin(body)
  const check = { action: 'practice-result', id }
  expect(await admin(check)).toEqual({ pending: true })
  const secondCookie = (await request('/api/login', { token: env.ADMIN_TOKEN })).headers
    .get('set-cookie')
    .split(';')[0]
  expect((await request('/api/support', check, { cookie: secondCookie })).status).toBe(409)
  const job = await claim()
  expect(job.messages[0].content).toContain(training.goal)
  expect(job.messages.at(-1).content).toBe(body.question)
  expect(await claim()).toBeNull()
  expect(await complete(job, '[HANDOFF]')).toBe(true)
  expect(await complete(job, 'Too late')).toBe(false)
  expect(await admin(check)).toEqual({ handoff: true })
  expect((await admin()).conversations).toEqual([])
  expect((await request('/support')).status).toBe(404)
  await admin(body)
  const stale = await claim()
  await setup({ goal: 'Updated' })
  expect(await complete(stale, 'Old result')).toBe(false)
  const expired = await admin(body)
  await env.DB.prepare('UPDATE support_practice SET created=0').run()
  expect(await claim()).toBeNull()
  expect(
    (await request('/api/support', { action: 'practice-result', id: expired.id }, { cookie })).status,
  ).toBe(409)
  await Fx.run(dispatchSupport(env))
  expect(await env.DB.prepare('SELECT * FROM support_practice').first()).toBeNull()
  expect(fetcher).not.toHaveBeenCalled()
})
