import { it, expect, vi, beforeEach, afterEach } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { mailMigrations, testDatabase } from './mail-fixture'
import { campaigns, dispatchCampaigns } from './campaigns'
import { initializeWorkspace } from './platform'
import { emptyFilters } from '../src/contact-filters'
import { acceptAutomationUnsubscribe } from './automation'
import { contactLists } from './contact-lists'

let db, env, auth
const first = { subject: 'Welcome {{firstName}}', body: 'Hi {{name}}', wait: 0 }
const config = {
  name: 'Launch',
  provider: 'cloudflare',
  start: 0,
  filters: { ...emptyFilters, list: 'list:west' },
  steps: [first],
}
const req = (body) =>
  new Request(
    'https://crm.example.org/api/campaigns',
    body
      ? { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }
      : {},
  )
const call = async (body, ctx = auth) => (await campaigns(req(body), env, ctx)).json()
const review = async (changes = {}, key = {}) =>
  (await call({ action: 'review', config: { ...config, ...changes }, ...key })).row
const action = async (row, action = 'launch', approved = row.total) =>
  (await call({ action, id: row.id, revision: row.revision, approved })).row
function contact(id, changes = {}) {
  const c = {
    id,
    name: 'Avery Chen',
    company: 'Test',
    email: id + '@example.org',
    tags: 'list:west',
    emailConsent: true,
    phone: '',
    notes: '',
    ...changes,
  }
  db.prepare("INSERT OR REPLACE INTO crm_contacts(id,data,updated) VALUES(?,?,'today')").run(
    id,
    JSON.stringify(c),
  )
}
beforeEach(async () => {
  db = new DatabaseSync(':memory:')
  for (const file of mailMigrations)
    db.exec(readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'))
  env = {
    DB: testDatabase(db),
    ADMIN_EMAIL: 'owner@example.org',
    EMAIL_FROM: 'news@example.org',
    EMAIL: { send: vi.fn(async () => ({ messageId: 'mock' })) },
    AUTOMATION_PUBLIC_URL: 'https://crm.example.org',
    AUTOMATION_UNSUBSCRIBE_SECRET: 's'.repeat(32),
    AUTOMATION_SEND_ENABLED: 'true',
  }
  const state = await initializeWorkspace(env)
  auth = { member: state.workspace.members[0], state, sessionHash: 'owner' }
  db.prepare(
    "INSERT INTO member_sessions(token_hash,member_id,member_email,created_at,expires_at) VALUES('owner',?,?,'2020','2099')",
  ).run(auth.member.id, auth.member.email)
  contact('a')
})
afterEach(() => db.close())

it('freezes exactly the filtered opt-ins across all pages, rejects stale approvals and sends once', async () => {
  contact('b', { email: 'A@example.org' })
  contact('c', { emailConsent: false })
  contact('d', { tags: 'list:western' })
  contact('e', { company: 'Other' })
  const draft = await review({
    filters: { ...config.filters, rules: [{ field: 'company', op: 'equals', value: 'Test' }] },
  })
  expect(draft.total).toBe(1)
  contact('new')
  await dispatchCampaigns(env)
  expect(env.EMAIL.send).not.toHaveBeenCalled()
  await expect(action(draft, 'launch', 2)).rejects.toMatchObject({ status: 409 })
  await action(draft)
  await expect(action(draft)).rejects.toMatchObject({ status: 409 })
  await Promise.all([dispatchCampaigns(env), dispatchCampaigns(env)])
  expect(env.EMAIL.send).toHaveBeenCalledTimes(1)
  const sent = env.EMAIL.send.mock.calls[0][0]
  expect(sent.to).toBe('a@example.org')
  expect(sent.subject).toBe('Welcome Avery')
  expect(sent.text).toContain('https://crm.example.org/api/unsubscribe?token=')
  expect((await call()).rows[0]).toMatchObject({ accepted: 1, status: 'complete' })
})
it('respects delayed starts, pause/resume, real send intervals and suppression between steps', async () => {
  for (const id of ['b', 'c', 'd', 'e', 'f']) contact(id)
  const start = Date.now() + 3600000
  const row = await action(await review({ steps: [first, { ...first, wait: 5 }], start }))
  await dispatchCampaigns(env, start - 1)
  const paused = await action(row, 'pause')
  await dispatchCampaigns(env, start)
  expect(env.EMAIL.send).not.toHaveBeenCalled()
  await action(paused, 'resume')
  await dispatchCampaigns(env, start + 60000)
  expect(env.EMAIL.send).toHaveBeenCalledTimes(6)
  contact('b', { emailConsent: false })
  contact('c', { tags: 'list:east' })
  contact('d', { email: 'replacement@example.org' })
  db.exec("DELETE FROM crm_contacts WHERE id='e'")
  const link = env.EMAIL.send.mock.calls
    .find(([msg]) => msg.to === 'f@example.org')[0]
    .text.split('Unsubscribe: ')[1]
  expect(await acceptAutomationUnsubscribe(env, new URL(link).searchParams.get('token'), true)).toBe(true)
  await dispatchCampaigns(env, start + 359999)
  expect(env.EMAIL.send).toHaveBeenCalledTimes(6)
  await dispatchCampaigns(env, start + 360000)
  expect(env.EMAIL.send).toHaveBeenCalledTimes(7)
  expect(env.EMAIL.send.mock.calls.at(-1)[0].to).toBe('a@example.org')
  expect((await call()).rows[0]).toMatchObject({ accepted: 7, skipped: 5, status: 'complete' })
})

it('blocks missing grants, unconfigured delivery, revoked sessions, listless sends and stale edits', async () => {
  for (const member of [
    { ...auth.member, role: 'member' },
    { ...auth.member, role: 'manager', access: ['Contacts'] },
  ]) {
    await expect(call(undefined, { ...auth, member })).rejects.toMatchObject({ status: 403 })
  }
  await expect(review({ filters: emptyFilters })).rejects.toMatchObject({ status: 400 })
  await expect(review({ steps: [{ ...first, body: '{{deal.title}}' }] })).rejects.toMatchObject({
    status: 400,
  })
  const draft = await review()
  const key = { id: draft.id, revision: draft.revision }
  const newer = await review({ name: 'New name' }, key)
  await expect(review({}, key)).rejects.toMatchObject({ status: 409 })
  await expect(action(draft)).rejects.toMatchObject({ status: 409 })
  env.AUTOMATION_SEND_ENABLED = 'false'
  await expect(action(newer)).rejects.toMatchObject({ status: 400 })
  env.AUTOMATION_SEND_ENABLED = 'true'
  env.AUTOMATION_UNSUBSCRIBE_SECRET = ''
  await expect(action(newer)).rejects.toMatchObject({ status: 400 })
  env.AUTOMATION_UNSUBSCRIBE_SECRET = 's'.repeat(32)
  db.exec("UPDATE member_sessions SET revoked_at='now'")
  await expect(action(newer)).rejects.toMatchObject({ status: 409 })
  expect((await call()).rows[0]).toMatchObject({ total: 1, status: 'draft', config: { name: 'New name' } })
})
it('pauses if the creator loses access before a send', async () => {
  await action(await review())
  db.exec("UPDATE workspace_state SET document=json_set(document,'$.members[0].active',0)")
  await dispatchCampaigns(env)
  expect(env.EMAIL.send).not.toHaveBeenCalled()
  expect((await call()).rows[0].status).toBe('paused')
})
it('does not replay uncertain deliveries even after a resume', async () => {
  const active = await action(await review())
  env.EMAIL.send.mockResolvedValueOnce({})
  await dispatchCampaigns(env)
  const paused = (await call()).rows[0]
  expect(paused).toMatchObject({ id: active.id, status: 'paused', uncertain: 1 })
  await action(paused, 'resume')
  await dispatchCampaigns(env)
  expect(env.EMAIL.send).toHaveBeenCalledTimes(1)
})
it('shares a delivery budget and pauses on limits without duplicating previous sends', async () => {
  env.CAMPAIGN_BATCH_SIZE = '2'
  contact('b')
  contact('c')
  await action(await review())
  const start = Date.now()
  await dispatchCampaigns(env, start)
  expect(env.EMAIL.send).toHaveBeenCalledTimes(2)
  env.EMAIL.send.mockRejectedValueOnce({ code: 'E_RATE_LIMIT_EXCEEDED' })
  await dispatchCampaigns(env, start + 60000)
  const paused = (await call()).rows[0]
  expect(paused).toMatchObject({ status: 'paused', accepted: 2 })
  expect(paused.notice).toContain('limits')
  await action(paused, 'resume')
  await dispatchCampaigns(env, start + 120000)
  expect((await call()).rows[0]).toMatchObject({ status: 'complete', accepted: 3 })
  expect(db.prepare('SELECT count(address) n FROM campaign_recipients').get().n).toBe(0)
})
it('never repeats a crashed claim, even on later delivery runs', async () => {
  await action(await review())
  db.exec("UPDATE campaign_recipients SET status='sending',claimed=1")
  await dispatchCampaigns(env)
  await dispatchCampaigns(env)
  expect(env.EMAIL.send).not.toHaveBeenCalled()
  expect((await call()).rows[0]).toMatchObject({ uncertain: 1, status: 'complete' })
})
it('honors manual membership, smart list criteria and cancellation', async () => {
  const list = async (kind) =>
    (
      await (
        await contactLists(req({ action: 'create', kind, name: kind, filters: config.filters }), env, auth)
      ).json()
    ).id
  const id = await list('snapshot')
  const smart = await list('smart')
  const a = await action(await review({ filters: { ...emptyFilters, list: id } }))
  const b = await action(await review({ filters: { ...emptyFilters, list: smart } }))
  expect([a.total, b.total]).toEqual([1, 1])
  db.prepare('DELETE FROM crm_contact_list_members WHERE list_id=?').run(id)
  await action(b, 'cancel')
  await dispatchCampaigns(env)
  expect(env.EMAIL.send).not.toHaveBeenCalled()
  expect((await call()).rows.find((r) => r.id === a.id).skipped).toBe(1)
})
it('snapshots a 50,501-address list with one batched insert, then discards cleanly', async () => {
  db.exec(
    "WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<50500) INSERT INTO crm_contacts(id,data,updated) SELECT 'p'||n,json_object('id','p'||n,'name','Person '||n,'email',n||'@example.org','emailConsent',json('true'),'tags','list:west'),'today' FROM ids",
  )
  const row = await review()
  expect(row.total).toBe(50501)
  await action(row, 'discard')
  expect(db.prepare('SELECT count(*) n FROM campaign_recipients').get().n).toBe(0)
}, 30000)
