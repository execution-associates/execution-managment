import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { dashboardDraftRoute, dashboardTools, runDashboardTool } from './dashboard-tools'
import { testDatabase } from './mail-fixture'

const card = {
  title: 'Fixture contacts',
  source: 'contacts',
  group: 'total',
  formula: 'contacts',
  kind: 'bars',
  format: 'number',
}
let db
let env
beforeEach(() => {
  db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE workspace_state (id INTEGER PRIMARY KEY, revision INTEGER);
    INSERT INTO workspace_state VALUES (1, 12);
    CREATE TABLE member_mcp (member_id TEXT PRIMARY KEY, version TEXT, token_hash TEXT, grants TEXT);
    CREATE TABLE mcp_oauth_grants (member_id TEXT, member_version TEXT, access_hash TEXT, access_expires TEXT);
  `)
  db.exec(readFileSync(new URL('../migrations/0054_dashboard_drafts.sql', import.meta.url), 'utf8'))
  for (const id of ['admin-a', 'admin-b', 'member-c']) {
    db.prepare('INSERT INTO member_mcp VALUES (?, ?, ?, ?)').run(
      id,
      'v1',
      id + '-hash',
      JSON.stringify(dashboardTools),
    )
  }
  env = { DB: testDatabase(db) }
})
afterEach(() => db.close())

const grant = (id = 'admin-a', role = 'admin') => ({
  member: { id, role, active: true },
  hash: id + '-hash',
  version: 'v1',
  grants: [...dashboardTools],
  state: { revision: 12, embedded: true, workspace: { contacts: [{ id: 'fixture-record' }] } },
})
const run = (name, args = {}, identity = grant()) => runDashboardTool(env, identity, name, args)
const draft = (cards = [card], identity = grant()) => run('draft_dashboard', { cards }, identity)
const review = async (identity = grant()) =>
  (
    await dashboardDraftRoute(
      new Request('https://crm.example/api/reports/dashboard-draft?member=admin-a'),
      env,
      identity,
    )
  ).json()

it('discovers the aggregate schema and previews a calculated result without saving', async () => {
  const schema = await run('dashboard_schema')
  expect(schema.sources.deals.groups).not.toContain('owner')
  expect(schema.sources.contacts).toEqual({ fields: ['contacts'], groups: ['total'], periods: ['all'] })
  expect(schema.sources.aging.periods).not.toContain('all')
  expect(await run('preview_dashboard', { cards: [card] })).toMatchObject({
    previews: [{ card, totalGroups: 1, items: [{ result: 1 }] }],
  })
  expect(await review()).toBeNull()
  await expect(draft([{ ...card, group: 'company' }])).rejects.toMatchObject({ status: 400 })
  await expect(draft([{ ...card, formula: 'unknown' }])).rejects.toMatchObject({ status: 400 })
  await expect(run('preview_dashboard', { cards: Array(7).fill(card) })).rejects.toMatchObject({
    status: 400,
  })
})

it('keeps only the latest unexpired draft per admin and ignores member query overrides', async () => {
  const first = await draft()
  expect(await review()).toMatchObject({ id: first.id, cards: [card] })
  expect(await review(grant('admin-b'))).toBeNull()
  await expect(review(grant('member-c', 'member'))).rejects.toMatchObject({ status: 404 })
  const second = await draft([{ ...card, title: 'Replacement' }])
  expect(second.id).not.toBe(first.id)
  expect(await review()).toMatchObject({ id: second.id, cards: [{ title: 'Replacement' }] })
  expect(db.prepare('SELECT count(*) AS total FROM report_dashboard_drafts').get().total).toBe(1)
  db.exec("UPDATE report_dashboard_drafts SET expires_at='2000-01-01T00:00:00.000Z'")
  expect(await review()).toBeNull()
})

it('enforces admin role, explicit per-tool grants, workspace revision and the active key at write time', async () => {
  const { id } = await draft()
  await expect(draft([card], grant('member-c', 'member'))).rejects.toMatchObject({ status: 404 })
  await expect(draft([card], { ...grant(), grants: ['dashboard_schema'] })).rejects.toMatchObject({
    status: 404,
  })
  db.exec("UPDATE member_mcp SET grants='null' WHERE member_id='admin-a'")
  await expect(draft()).rejects.toMatchObject({ status: 409 })
  db.prepare("UPDATE member_mcp SET grants=? WHERE member_id='admin-a'").run(JSON.stringify(dashboardTools))
  db.exec('UPDATE workspace_state SET revision=13')
  await expect(draft()).rejects.toMatchObject({ status: 409 })
  db.exec(
    "UPDATE workspace_state SET revision=12; UPDATE member_mcp SET token_hash=NULL WHERE member_id='admin-a'",
  )
  await expect(draft()).rejects.toMatchObject({ status: 409 })
  expect(await review()).toMatchObject({ id })
})

it('guards OAuth writes against revocation', async () => {
  db.exec("INSERT INTO mcp_oauth_grants VALUES ('admin-a','v1','test-access','9999-01-01')")
  const identity = { ...grant(), hash: 'test-access', oauth: true }
  const { id } = await draft([card], identity)
  db.exec("DELETE FROM mcp_oauth_grants WHERE access_hash='test-access'")
  await expect(draft([card], identity)).rejects.toMatchObject({ status: 409 })
  expect(await review()).toMatchObject({ id })
})
