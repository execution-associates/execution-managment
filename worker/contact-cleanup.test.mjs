import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtempDisposableSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openDatabase } from '../vm/storage.mjs'
import { contactCleanupRoute, pruneContactCleanup } from './contact-cleanup'
import { recordAutomationOptOut } from './automation'
import { initializeWorkspace, mutateWorkspace, requireWorkspace } from './platform'
import { emptyFilters } from '../src/contact-filters'

let tmp, env, auth
const run = (sql, ...args) =>
  env.DB.prepare(sql)
    .bind(...args)
    .run()
const rows = async (sql, ...args) =>
  (
    await env.DB.prepare(sql)
      .bind(...args)
      .all()
  ).results.map((r) => ({ ...r }))
const one = async (sql, ...args) => (await rows(sql, ...args))[0]
const contact = async (id) => {
  const row = await one('SELECT data FROM crm_contacts WHERE id=?', id)
  return row && JSON.parse(row.data)
}
const add = (id, over = {}) =>
  run(
    "INSERT INTO crm_contacts(id,data,updated) VALUES(?,?,'today')",
    id,
    JSON.stringify({
      id,
      name: 'Avery Chen',
      company: 'Northwind',
      email: 'avery@example.org',
      phone: '',
      notes: '',
      emailConsent: true,
      smsConsent: false,
      ...over,
    }),
  )
const edit = (id, patch) =>
  run('UPDATE crm_contacts SET data=json_patch(data,?) WHERE id=?', JSON.stringify(patch), id)
async function call(body, member = auth.member) {
  const request = new Request(
    'https://crm.example.org/api/contact-cleanup',
    body && {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    },
  )
  const state = await requireWorkspace(env)
  return (await contactCleanupRoute(request, env, { ...auth, state, member })).json()
}
const merge = (ids, keepId = ids[0], choices) => call({ action: 'preview-merge', ids, keepId, choices })
const bulk = (changes, selection = { filters: emptyFilters }) =>
  call({ action: 'preview-bulk', changes, ...selection })
const apply = ({ id }) => call({ action: 'apply', id })
const undo = ({ id }) => call({ action: 'undo', id })
const refused = (promise, status = 409) => expect(promise).rejects.toMatchObject({ status })

beforeEach(async () => {
  tmp = mkdtempDisposableSync(join(tmpdir(), 'crm-cleanup-'))
  env = { DB: openDatabase(tmp.path), ADMIN_EMAIL: 'owner@example.org' }
  const state = await initializeWorkspace(env)
  auth = { member: state.workspace.members[0], state, sessionHash: 'owner' }
  await run(
    "INSERT INTO member_sessions(token_hash,member_id,member_email,created_at,expires_at) VALUES('owner',?,?,'2020','2099')",
    auth.member.id,
    auth.member.email,
  )
})
afterEach(() => {
  env.DB.close()
  tmp.remove()
})

it('is limited to active administrators and the documented endpoint', async () => {
  for (const change of [{ role: 'manager' }, { active: false }])
    await refused(call({ action: 'duplicates', kind: 'email' }, { ...auth.member, ...change }), 403)
  await refused(call({ action: 'other' }), 400)
  await refused(
    contactCleanupRoute(new Request('https://crm.example.org/api/contact-cleanup/x'), env, auth),
    404,
  )
})

it('accounts for every table that stores a contact ID', async () => {
  const tables = (await rows("SELECT name FROM sqlite_master WHERE type='table'")).map((t) => t.name)
  const found = []
  for (const table of tables) {
    const columns = await rows(`SELECT name FROM pragma_table_xinfo('${table}')`)
    const keys = await rows(
      `SELECT "from" AS name FROM pragma_foreign_key_list('${table}') WHERE "table"='crm_contacts'`,
    )
    if (columns.some((c) => c.name === 'contact_id') || keys.length) found.push(table)
  }
  // A new table here needs a decision in contact-cleanup.ts: move it, or explain why it stays.
  expect(found.sort()).toEqual([
    'automation_outbox',
    'campaign_recipients',
    'collection_links',
    'crm_activity',
    'crm_cleanup_items',
    'crm_cleanup_refs',
    'crm_contact_list_members',
    'crm_deals',
    'finance_invoices',
    'website_submissions',
    'workflow_runs',
  ])
})

it('finds duplicates by address, phone and name, and remembers reviewed groups until they change', async () => {
  await add('a', { phone: '+1 (949) 555-0101' })
  await add('b', { email: ' AVERY@example.org', phone: '949-555-0101', name: 'Avery', company: '' })
  await add('c', { email: '', name: 'avery chen ', company: 'NORTHWIND' })
  await add('d', { email: '', name: 'Other', company: '' })
  const find = (kind) => call({ action: 'duplicates', kind })
  expect((await find('email')).groups[0].contacts.map((c) => c.id)).toEqual(['a', 'b'])
  expect((await find('phone')).groups[0].contacts.map((c) => c.id)).toEqual(['a', 'b'])
  expect((await find('name')).groups[0].contacts.map((c) => c.id)).toEqual(['a', 'c'])
  const [group] = (await find('email')).groups
  await call({ action: 'keep-separate', kind: 'email', key: group.key, signature: group.signature })
  expect((await find('email')).total).toBe(0)
  await add('e')
  expect((await find('email')).groups[0].count).toBe(3)
})

async function linkEverything() {
  await add('a', { tags: 'VIP', notes: 'First', customFields: { Plan: 'Gold' } })
  await add('b', {
    name: 'A. Chen',
    phone: '+19495550101',
    tags: 'vip, West',
    notes: 'Second',
    customFields: { Plan: 'Basic', Seat: '4' },
  })
  await run(
    "INSERT INTO crm_deals(id,data,updated) VALUES('d1',?,'today')",
    JSON.stringify({
      id: 'd1',
      title: 'Site',
      contactId: 'b',
      stageId: 's',
      value: 1,
      ownerId: auth.member.id,
      updatedAt: '',
      notes: '',
    }),
  )
  await run("INSERT INTO crm_import_links VALUES('hub','contacts','42','b'),('hub','deals','42','b')")
  for (const id of ['a', 'b', 'b'])
    await run("INSERT INTO crm_activity VALUES(?,'2026','call','Same call')", id)
  await run("INSERT INTO website_submissions(id,contact_id,created_at,notes) VALUES('w1','b','2026','Hi')")
  await run(
    "INSERT INTO finance_invoices(id,revision,contact_id,deal_id,customer,email,issuer,items,terms,due,total,last_change) VALUES('i1',1,'b','d1','A. Chen','x','Us','[]','','2026-01-01',100,'x')",
  )
  await run("INSERT INTO crm_contact_lists(id,name,created_by) VALUES('l1','Both','o'),('l2','Only b','o')")
  await run("INSERT INTO crm_contact_list_members VALUES('l1','a'),('l1','b'),('l2','b')")
  const queue = (id, channel, status) =>
    run(
      "INSERT INTO automation_outbox(id,event_id,rule_id,rule_name,contact_id,channel,provider,recipient,subject,body,status,due_at,created_at,updated_at) VALUES(?,?,'r','R','b',?,?,'x','','',?,0,0,0)",
      id,
      id,
      channel,
      channel === 'chat' ? 'slack' : 'cloudflare',
      status,
    )
  await queue('m1', 'email', 'queued')
  await queue('m2', 'chat', 'queued')
  await queue('m3', 'email', 'accepted')
  await run(
    "INSERT INTO workflow_playbooks(id,revision,status,trigger,daily_limit,definition,owner_id,owner_email,updated_at) VALUES('pb','r','active','contact.created',1,'{}','o','o',0)",
  )
  await run(
    "INSERT INTO workflow_runs(id,playbook_id,event_key,record_key,definition,contact_id,deal_id,status,due_at,created_at,updated_at) VALUES('r1','pb','e','b','{}','b','','waiting',0,0,0)",
  )
  await run("INSERT INTO email_campaigns VALUES('c1','o','o','r','','{}','active',0)")
  await run(
    "INSERT INTO campaign_recipients(campaign_id,contact_id,address,due) VALUES('c1','b','avery@example.org',0)",
  )
  await mutateWorkspace(env, () => ({
    payments: [
      {
        id: 'p1',
        dealId: 'd1',
        contactId: 'b',
        amount: 1,
        status: 'paid',
        url: '',
        createdAt: '2026-01-01T00:00:00Z',
      },
    ],
  }))
}
const owners = async () => ({
  deal: (await one('SELECT contact_id c FROM crm_deals')).c,
  links: await rows('SELECT entity,record_id FROM crm_import_links ORDER BY entity'),
  activity: await rows('SELECT contact_id,count(*) n FROM crm_activity GROUP BY 1 ORDER BY 1'),
  run: (await one('SELECT contact_id c FROM workflow_runs')).c,
  site: (await one('SELECT contact_id c FROM website_submissions')).c,
  invoice: await one('SELECT contact_id,customer,revision FROM finance_invoices'),
  lists: await rows('SELECT list_id,contact_id FROM crm_contact_list_members ORDER BY 1,2'),
  messages: (await rows('SELECT contact_id c FROM automation_outbox ORDER BY id')).map((r) => r.c),
  payment: (await requireWorkspace(env)).workspace.payments[0].contactId,
})

it('moves every reference, stops queued messages, keeps all details, and takes it back', async () => {
  await linkEverything()
  const before = await owners()
  const originals = [await contact('a'), await contact('b')]
  const preview = await merge(['a', 'b'])
  expect(preview.stops.map((s) => s.count)).toEqual([1, 1])
  expect(preview.moves).toContainEqual({ label: 'Playbook runs', count: 1 })
  expect(await contact('b')).toBeDefined()
  await apply(preview)
  await apply(preview) // A retry after a lost response changes nothing.

  const kept = await contact('a')
  expect(await contact('b')).toBeUndefined()
  expect(kept).toMatchObject({
    name: 'Avery Chen',
    phone: '+19495550101',
    tags: 'VIP, West',
    customFields: { Plan: 'Gold', Seat: '4' },
    emailConsent: true,
    smsConsent: false,
  })
  for (const text of ['First', 'Second', 'Name: A. Chen', 'Plan: Basic']) expect(kept.notes).toContain(text)
  expect(await owners()).toEqual({
    deal: 'a',
    links: [
      { entity: 'contacts', record_id: 'a' },
      { entity: 'deals', record_id: 'b' },
    ],
    activity: [{ contact_id: 'a', n: 3 }],
    run: 'a',
    site: 'a',
    invoice: { contact_id: 'a', customer: 'A. Chen', revision: 1 },
    lists: [
      { list_id: 'l1', contact_id: 'a' },
      { list_id: 'l2', contact_id: 'a' },
    ],
    messages: ['a', 'a', 'a'],
    payment: 'a',
  })
  const sending = () => rows('SELECT status FROM automation_outbox ORDER BY id')
  const stopped = [{ status: 'skipped' }, { status: 'queued' }, { status: 'accepted' }]
  expect(await sending()).toEqual(stopped)
  expect(await one('SELECT status,address FROM campaign_recipients')).toEqual({
    status: 'skipped',
    address: null,
  })

  const audit = () =>
    rows('SELECT entity,record_id,action,fields FROM record_audit ORDER BY entity,record_id')
  expect(await audit()).toEqual([
    {
      entity: 'contacts',
      record_id: 'a',
      action: 'updated',
      fields: '["phone","notes","tags","customFields"]',
    },
    { entity: 'contacts', record_id: 'b', action: 'deleted', fields: '[]' },
    { entity: 'deals', record_id: 'd1', action: 'updated', fields: '["contactId"]' },
  ])
  await run('DELETE FROM record_audit')
  await undo(preview)
  expect((await audit()).map((r) => r.action)).toEqual(['updated', 'created', 'updated'])
  expect(await owners()).toEqual(before)
  expect([await contact('a'), await contact('b')]).toEqual(originals)
  expect(await sending()).toEqual(stopped)
  expect((await one('SELECT status FROM campaign_recipients')).status).toBe('skipped')
  expect(await rows('SELECT * FROM crm_cleanup_items')).toEqual([])
  await refused(undo(preview))
})

it('undo keeps later edits and references removed from the kept contact', async () => {
  await linkEverything()
  const preview = await merge(['a', 'b'])
  await apply(preview)
  await edit('a', { phone: '+12025550100' })
  await run("DELETE FROM crm_contact_list_members WHERE list_id='l2'")
  await run("UPDATE crm_deals SET data=json_set(data,'$.contactId','other')")
  const result = await undo(preview)
  expect(result.notes.join()).toContain('phone')
  expect((await contact('a')).phone).toBe('+12025550100')
  expect((await contact('b')).phone).toBe('+19495550101')
  const now = await owners()
  expect(now.deal).toBe('other')
  expect(now.lists.some((l) => l.list_id === 'l2')).toBe(false)
})

it('undoes chained merges only in reverse order', async () => {
  for (const id of ['a', 'b', 'c']) await add(id)
  await run("INSERT INTO crm_activity VALUES('a','2026','call','x')")
  const first = await merge(['b', 'a'])
  await apply(first)
  const second = await merge(['c', 'b'])
  await apply(second)
  await refused(undo(first))
  await undo(second)
  await undo(first)
  expect((await one('SELECT contact_id c FROM crm_activity')).c).toBe('a')
})

it('refuses to change a custom record behind its back', async () => {
  await add('a')
  await add('b', { name: 'Bo Reed' })
  const reviewed = await merge(['a', 'b'])
  await run(
    "INSERT INTO collection_objects(key,name,plural,access,created_at) VALUES('home','Home','Homes','{}','')",
  )
  await run(
    "INSERT INTO collection_records(id,object_key,name,data,revision,created_at,created_by,updated_at,updated_by) VALUES('h1','home','Lake','{}',4,'','','','')",
  )
  await run("INSERT INTO collection_links(record_id,field_key,contact_id) VALUES('h1','buyers','b')")
  const state = async () => [
    await rows('SELECT record_id,contact_id FROM collection_links'),
    await rows('SELECT revision FROM collection_records'),
    await rows('SELECT * FROM collection_history'),
  ]
  const before = await state()
  for (const attempt of [() => apply(reviewed), () => merge(['a', 'b'])])
    await expect(attempt()).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('Bo Reed (Homes: 1)'),
    })
  await run("UPDATE collection_records SET deleted_at='2026'")
  await expect(merge(['a', 'b'])).rejects.toThrow('deleted')
  expect(await contact('b')).toBeDefined()
  // Keeping the linked contact needs no change to the custom record.
  const kept = await merge(['a', 'b'], 'b')
  await apply(kept)
  await undo(kept)
  await run('UPDATE collection_records SET deleted_at=NULL')
  expect(await state()).toEqual(before)
})

it('credits whoever applied and undid a change, and lets only the previewer apply it', async () => {
  await add('a')
  await add('b')
  const other = { ...auth.member, id: 'second', name: 'Second Admin', email: 'second@example.org' }
  await mutateWorkspace(env, (ws) => ({ members: [...ws.members, other] }))
  await run(
    "INSERT INTO member_sessions(token_hash,member_id,member_email,created_at,expires_at) VALUES('other','second',?,'2020','2099')",
    other.email,
  )
  const owner = auth
  const second = { ...auth, member: other, sessionHash: 'other' }
  const actors = async () =>
    (await rows('SELECT DISTINCT actor_id a FROM record_audit ORDER BY id')).map((r) => r.a)
  for (const preview of [await merge(['a', 'b']), await bulk({ addTags: ['x'] })]) {
    await run('DELETE FROM record_audit')
    auth = second
    await refused(apply(preview), 403)
    expect(await actors()).toEqual([])
    auth = owner
    await apply(preview)
    expect(await actors()).toEqual([owner.member.id])
    await run('DELETE FROM record_audit')
    auth = second
    await undo(preview)
    expect(await actors()).toEqual(['second'])
    expect((await call()).history.find((h) => h.id === preview.id)).toMatchObject({
      actor: owner.member.name,
      undoneBy: 'Second Admin',
    })
    auth = owner
    await run("DELETE FROM crm_cleanup_ops WHERE status='undone'")
  }
})

it('waits for a running playbook step before merging or undoing', async () => {
  await linkEverything()
  const status = (value) => run('UPDATE workflow_runs SET status=?', value)
  const preview = await merge(['a', 'b'])
  await status('running')
  await expect(apply(preview)).rejects.toThrow('in progress')
  await expect(merge(['a', 'b'])).rejects.toThrow('in progress')
  expect((await owners()).run).toBe('b')
  await status('queued')
  await apply(preview)
  expect((await owners()).run).toBe('a')
  await status('running')
  await expect(undo(preview)).rejects.toThrow('in progress')
  expect(await contact('b')).toBeUndefined()
  await status('done')
  await undo(preview)
  expect((await owners()).run).toBe('b')
})

it('never widens consent when merging', async () => {
  await add('yes', { phone: '+19495550101', smsConsent: true })
  await add('no', { emailConsent: false, email: 'old@example.org' })
  await add('blank', { email: '', emailConsent: false })
  await add('local', { phone: '(949) 555-0101', email: '', emailConsent: false, smsConsent: true })
  expect((await merge(['yes', 'no'])).after.emailConsent).toBe(false)
  expect((await merge(['yes', 'no'], 'yes', { email: 'no' })).after.emailConsent).toBe(false)
  // A record without an address says nothing about email.
  const fine = await merge(['yes', 'blank'])
  expect(fine.after).toMatchObject({ emailConsent: true, smsConsent: true })
  await recordAutomationOptOut(env, 'email', 'avery@example.org')
  await refused(apply(fine))
  expect(await contact('blank')).toBeDefined()
  const again = await merge(['yes', 'blank'])
  expect(again.after.emailConsent).toBe(false)
  expect(again.consent.join()).toContain('opted out')
  await recordAutomationOptOut(env, 'sms', '+19495550101')
  expect((await merge(['local', 'blank'])).after.smsConsent).toBe(false)
})

it('never restores consent that was withdrawn or opted out after a merge', async () => {
  await add('a')
  await add('b', { email: 'second@example.org' })
  await add('c', { email: 'third@example.org' })
  const first = await merge(['a', 'b'])
  await apply(first)
  await recordAutomationOptOut(env, 'email', 'second@example.org')
  expect((await undo(first)).notes.join()).toContain('Consent')
  expect([(await contact('a')).emailConsent, (await contact('b')).emailConsent]).toEqual([true, false])
  const second = await merge(['a', 'c'])
  await apply(second)
  await edit('a', { emailConsent: false })
  await undo(second)
  expect([(await contact('a')).emailConsent, (await contact('c')).emailConsent]).toEqual([false, false])
})

it('refuses stale previews, messages in flight, open checkouts and ended sessions', async () => {
  await add('a')
  await add('b')
  const stale = await merge(['a', 'b'])
  await edit('b', { company: 'New' })
  await refused(apply(stale))
  const live = await merge(['a', 'b'])
  await run("INSERT INTO email_campaigns VALUES('c1','o','o','r','','{}','active',0)")
  await run(
    "INSERT INTO campaign_recipients(campaign_id,contact_id,due,status,claimed) VALUES('c1','b',0,'sending',1)",
  )
  await refused(apply(live))
  await run("UPDATE campaign_recipients SET status='sent'")
  const payment = {
    id: 'p',
    dealId: '',
    contactId: 'b',
    amount: 1,
    status: 'pending',
    url: 'x',
    createdAt: new Date().toISOString(),
  }
  await mutateWorkspace(env, () => ({ payments: [payment] }))
  await refused(apply(live))
  await refused(merge(['a', 'b']))
  await mutateWorkspace(env, () => ({ payments: [{ ...payment, createdAt: '2020-01-01T00:00:00Z' }] }))
  await run("UPDATE member_sessions SET revoked_at='2026'")
  await refused(apply(live))
  expect(await contact('b')).toBeDefined()
  expect((await one('SELECT count(*) n FROM crm_cleanup_refs')).n).toBe(0)
  await run('UPDATE member_sessions SET revoked_at=NULL')
  await apply(live)
  expect(await contact('b')).toBeUndefined()
})

it('edits tags, company and custom fields exactly and undoes only untouched contacts', async () => {
  await add('a', { tags: 'VIP;  Old "x"\\y, west', customFields: { 'A "b".c': '1', Other: 'z' } })
  await add('b', { tags: 'WEST', company: 'Acme' })
  await add('c')
  const originals = [await contact('a'), await contact('b'), await contact('c')]
  const changes = {
    addTags: ['West', 'New'],
    removeTags: ['old "x"\\y'],
    company: 'Acme',
    field: { name: 'A "b".c', value: '2' },
  }
  const preview = await bulk(changes)
  expect(preview).toMatchObject({ matched: 3, changed: 3 })
  expect(await contact('a')).toEqual(originals[0])
  await add('late')
  await apply(preview)
  expect(await contact('a')).toEqual({
    ...originals[0],
    tags: 'VIP, west, New',
    company: 'Acme',
    customFields: { 'A "b".c': '2', Other: 'z' },
  })
  expect((await contact('b')).tags).toBe('WEST, New')
  expect((await contact('c')).tags).toBe('West, New')
  expect((await contact('late')).tags).toBeUndefined()
  expect((await bulk(changes, { ids: ['a', 'b', 'c'] })).changed).toBe(0)
  await edit('b', { tags: 'Mine' })
  await edit('a', { notes: 'Later note' })
  expect(await undo(preview)).toMatchObject({ restored: 2, kept: 1 })
  expect(await contact('a')).toEqual({ ...originals[0], notes: 'Later note' })
  expect((await contact('b')).tags).toBe('Mine')
  const restored = await contact('c')
  expect(restored.tags).toBeUndefined()
  expect(restored.customFields ?? {}).toEqual({})
})

it('withdraws consent in bulk but never grants it or puts it back', async () => {
  await add('a', { smsConsent: true })
  await add('b', { emailConsent: false })
  await refused(bulk({ emailConsent: true }), 400)
  const both = await bulk({ withdrawEmail: true, addTags: ['Quiet'] })
  expect(both).toMatchObject({ changed: 2, emailWithdrawn: 1 })
  await apply(both)
  expect(await rows('SELECT record_id,fields FROM record_audit ORDER BY record_id')).toEqual([
    { record_id: 'a', fields: '["tags","emailConsent"]' },
    { record_id: 'b', fields: '["tags"]' },
  ])
  await undo(both)
  expect(await contact('a')).toMatchObject({ emailConsent: false, smsConsent: true })
  expect((await contact('a')).tags).toBeUndefined()
  const only = await bulk({ withdrawSms: true })
  expect(only.changed).toBe(1)
  await apply(only)
  expect((await call()).history[0].undoable).toBe(false)
  await refused(undo(only))
  expect((await contact('a')).smsConsent).toBe(false)
})

it('expires previews and deletes stored values after the undo window', async () => {
  await add('a')
  const waiting = await bulk({ addTags: ['x'] })
  await run('UPDATE crm_cleanup_ops SET created=created-3700000')
  await refused(apply(waiting))
  await pruneContactCleanup(env)
  await refused(apply(waiting), 404)
  const applied = await bulk({ addTags: ['x'] })
  await apply(applied)
  await pruneContactCleanup(env, Date.now() + 31 * 86400000)
  await refused(undo(applied), 404)
  expect((await one('SELECT count(*) n FROM crm_cleanup_items')).n).toBe(0)
})

it('previews, applies and undoes across 50,500 contacts in one revision each', async () => {
  await run(
    "WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<50500) INSERT INTO crm_contacts(id,data,updated) SELECT 'p'||n,json_object('id','p'||n,'name','Person '||n,'company','C'||n,'email','p'||(n/2)||'@example.org','phone','','notes','','tags','west','emailConsent',json('true'),'smsConsent',json('false')),'today' FROM ids",
  )
  const page = await call({ action: 'duplicates', kind: 'email', offset: 25200 })
  expect(page.total).toBe(25249)
  expect(page.groups).toHaveLength(20)
  const { revision } = await requireWorkspace(env)
  const preview = await bulk({ addTags: ['2027'], removeTags: ['West'] })
  expect(preview.changed).toBe(50500)
  await apply(preview)
  expect((await one("SELECT count(*) n FROM crm_contacts WHERE json_extract(data,'$.tags')='2027'")).n).toBe(
    50500,
  )
  expect(await undo(preview)).toMatchObject({ restored: 50500, kept: 0 })
  expect((await one("SELECT count(*) n FROM crm_contacts WHERE json_extract(data,'$.tags')='west'")).n).toBe(
    50500,
  )
  expect((await requireWorkspace(env)).revision).toBe(revision + 2)
}, 60000)
