import { afterEach, beforeEach, it, expect } from 'vitest'
import { mkdtempDisposableSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openDatabase } from '../vm/storage.mjs'
import { importRoute } from './import'
import { crmRoute } from './crm'
import { initializeWorkspace, requireWorkspace } from './platform'
let tmp, env, auth
const source = 'custom'
const batch = (rows, extra = {}) =>
  new Request('https://crm.example.org/api/import', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      source,
      runId: 'pilot',
      entity: 'contacts',
      batch: 0,
      action: 'batch',
      rows,
      ...extra,
    }),
  })
beforeEach(async () => {
  tmp = mkdtempDisposableSync(join(tmpdir(), 'crm-test-'))
  env = { DB: openDatabase(tmp.path), ADMIN_EMAIL: 'pilot@example.org' }
  const state = await initializeWorkspace(env)
  auth = { member: state.workspace.members[0], state, sessionHash: 'pilot' }
  await env.DB.prepare(
    "INSERT INTO member_sessions(token_hash,member_id,member_email,created_at,expires_at) VALUES('pilot',?,?,?,?)",
  )
    .bind(
      auth.member.id,
      auth.member.email,
      new Date().toISOString(),
      new Date(Date.now() + 60000).toISOString(),
    )
    .run()
})
afterEach(() => {
  env.DB.close()
  tmp.remove()
})
it('checks CSV duplicates without saving records, import receipts or links', async () => {
  const rows = [{ externalId: '1', email: 'one@example.org' }, { email: 'one@example.org' }, {}]
  const preview = () => batch(rows, { action: 'preview' })
  await expect(
    importRoute(preview(), env, { ...auth, member: { ...auth.member, role: 'member' } }),
  ).rejects.toMatchObject({ status: 403 })
  expect(await (await importRoute(preview(), env, auth)).json()).toMatchObject({
    preview: true,
    imported: 1,
    skipped: 1,
    invalid: 1,
  })
  for (const table of ['crm_contacts', 'crm_import_batches', 'crm_import_links'])
    expect(await env.DB.prepare('SELECT * FROM ' + table).first()).toBeNull()
  expect((await requireWorkspace(env)).revision).toEqual(auth.state.revision)
  expect(await (await importRoute(batch(rows), env, auth)).json()).toMatchObject({
    replayed: false,
    imported: 1,
  })
  expect(await (await importRoute(preview(), env, auth)).json()).toMatchObject({
    preview: true,
    imported: 0,
    skipped: 2,
  })
})
it('limits imports to admins and checks session validity at commit', async () => {
  const rows = [{ externalId: 'c1', email: 'one@example.org' }]
  await expect(
    importRoute(batch(rows), env, { ...auth, member: { ...auth.member, role: 'manager' } }),
  ).rejects.toMatchObject({ status: 403 })
  await expect(importRoute(batch(rows), env, { ...auth, sessionHash: 'revoked' })).rejects.toMatchObject({
    status: 409,
  })
  for (const table of ['crm_contacts', 'crm_import_batches', 'crm_import_links'])
    expect(await env.DB.prepare('SELECT * FROM ' + table).first()).toBeNull()
})
it('replays identical batches only, without duplicating or overriding existing contacts', async () => {
  const rows = [
    { name: 'Ada', phone: '+1 (202) 555-0101', externalId: 'c1' },
    { name: 'Alias', phone: '12025550101', externalId: 'c2' },
  ]
  const send = async () => (await importRoute(batch(rows), env, auth)).json()
  expect(await send()).toMatchObject({ imported: 1, skipped: 1, replayed: false })
  expect(await send()).toMatchObject({ imported: 1, skipped: 1, replayed: true })
  await expect(importRoute(batch([]), env, auth)).rejects.toMatchObject({ status: 409 })
  auth.state = await requireWorkspace(env)
  const result = await importRoute(
    batch(
      [
        { title: 'Renewal', contactExternalId: 'c2', pipeline: 'Unapproved', stage: 'Won' },
        { title: 'Missing', contactExternalId: 'bad' },
        { title: 'Malformed', value: 'N/A' },
      ],
      { entity: 'deals' },
    ),
    env,
    auth,
  )
  expect(await result.json()).toMatchObject({ imported: 1, invalid: 2 })
  const { workspace } = await requireWorkspace(env)
  expect(workspace.contacts[0]).toMatchObject({ name: 'Ada', emailConsent: false, smsConsent: false })
  expect(workspace.deals[0].contactId).toBe(workspace.contacts[0].id)
  expect(workspace.stages).toMatchObject([{ name: 'Imported', outcome: 'open' }])
})
it('prevents cross-owner reads and changes through pages or remote record details', async () => {
  await importRoute(batch([{ title: 'Private deal', externalId: '1' }], { entity: 'deals' }), env, auth)
  auth.state = await requireWorkspace(env)
  const original = auth.state.workspace.deals[0]
  const member = { ...auth.member, id: 'other', role: 'member', access: ['Pipeline'] }
  const scoped = { ...auth, member }
  const req = new Request('https://crm.example.org/api/deals?q=Private')
  expect(await (await crmRoute(req, env, scoped, 'deals')).json()).toEqual({
    deals: [],
    contacts: [],
    total: 0,
    value: 0,
  })
  await expect(crmRoute(req, env, scoped, 'deals', original.id)).rejects.toMatchObject({ status: 404 })
  await expect(crmRoute(req, env, scoped, 'contacts')).rejects.toMatchObject({ status: 403 })
  const update = new Request(req.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ original, deal: { ...original, ownerId: member.id } }),
  })
  await expect(crmRoute(update, env, scoped, 'deals')).rejects.toMatchObject({ status: 404 })
})

it('holds new deals outside existing source stages when the team elects to redesign', async () => {
  const stage = { name: 'Lead' },
    pipeline = { name: 'Sales', stages: [stage] }
  const deal = { title: 'One', pipeline: 'Sales', stage: 'Lead' }
  await importRoute(batch([deal], { entity: 'deals', pipelines: [pipeline] }), env, auth)
  auth.state = await requireWorkspace(env)
  const other = { ...deal, title: 'Two' }
  const input = { entity: 'deals', runId: 'redesign', holdDeals: true }
  await expect(
    importRoute(batch([other], { ...input, pipelines: [pipeline] }), env, auth),
  ).rejects.toMatchObject({ status: 400 })
  const result = await importRoute(batch([deal, other], input), env, auth)
  expect(await result.json()).toMatchObject({ skipped: 1, imported: 1 })
  const { workspace } = await requireWorkspace(env)
  expect(workspace.deals[1].stageId).toBe(workspace.stages.find((s) => s.name === 'Imported').id)
  expect(workspace.deals[0].stageId).toBe(workspace.stages.find((s) => s.name === 'Lead').id)
})
