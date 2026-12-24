import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { Miniflare } from 'miniflare'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { testDatabase } from './mail-fixture'
import { recordAuditPrune, recordAuditRoute, recordAuditWrite } from './record-audit'
import { insertRows, recordWrites } from './records'

let sqlite, env, now
const migrations = ['0001_core', '0022_crm_records', '0027_stage_timing', '0052_record_audit']
const migrationSql = (name) =>
  readFileSync(new URL('../migrations/' + name + '.sql', import.meta.url), 'utf8')
    .split(';')
    .filter((part) => part.trim())
const request = (query = '', member = { role: 'admin', active: true }, method = 'GET') =>
  recordAuditRoute(new Request('https://example.test/api/record-audit?' + query, { method }), env, { member })

const save = async (statements) => {
  sqlite.exec('BEGIN')
  try {
    for (const statement of statements) await statement.run()
    sqlite.exec('COMMIT')
  } catch (error) {
    sqlite.exec('ROLLBACK')
    throw error
  }
}

beforeEach(() => {
  now = new Date().toISOString()
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec('CREATE TABLE website_submissions(contact_id, created_at)')
  for (const migration of migrations) {
    // The migration also supports runners that submit one statement at a time.
    for (const statement of migrationSql(migration)) sqlite.exec(statement)
  }
  sqlite.prepare("INSERT INTO workspace_state VALUES(1, '{}', 0, 'current', ?)").run(now)
  sqlite
    .prepare(
      "INSERT INTO member_sessions VALUES('fixture-secret', 'member-1', 'private@example.test', ?, ?, NULL)",
    )
    .run(now, '2099-01-01T00:00:00.000Z')
  env = { DB: testDatabase(sqlite) }
})
afterEach(() => sqlite.close())

it('records persisted field changes with the session actor and excludes record values', async () => {
  const old = { id: 'c-1', name: 'Private Name', notes: 'first secret', customFields: { a: 'one', b: 'two' } }
  const next = { ...old, notes: 'second secret', customFields: { b: 'two', a: 'one' } }
  // A caller's stale field values must not be taken as the database before-image.
  await insertRows(env, 'contacts', [old], now, 'current').run()
  const workspace = { contacts: [{ ...old, name: 'Stale Name' }], deals: [], stages: [] }
  const writes = await recordWrites(
    env,
    { workspace },
    { ...workspace, contacts: [next] },
    now,
    'current',
    'fixture-secret',
  )
  await save(writes)
  const result = await (await request('entity=contacts&recordId=c-1&actorId=member-1')).json()
  expect(result.entries).toMatchObject([
    { recordId: old.id, actorId: 'member-1', action: 'updated', fields: ['notes'] },
  ])
  expect(JSON.stringify(sqlite.prepare('SELECT * FROM record_audit').all())).not.toMatch(
    /secret|private|stale/i,
  )

  const noop = { ...next, customFields: { a: 'one', b: 'two' } }
  const state = { ...workspace, contacts: [next] }
  await save(await recordWrites(env, { workspace: state }, { ...state, contacts: [noop] }, now, 'current'))
  expect(sqlite.prepare('SELECT count(*) AS n FROM record_audit').get().n).toBe(1)
})

it('handles stale guards, rolled-back writes, and embedded records without backfilling', async () => {
  const workspace = { contacts: [{ id: 'c-1', name: 'Before' }, { id: 'c-2' }], deals: [], stages: [] }
  const next = { ...workspace, contacts: [{ id: 'c-1', name: 'After' }, { id: 'c-3' }] }
  const state = { workspace, embedded: true }
  await save(await recordWrites(env, state, next, now, 'stale'))
  const writes = await recordWrites(env, state, next, now, 'current', 'fixture-secret')
  await expect(
    save([...writes, insertRows(env, 'contacts', [{ id: 'c-3' }], now, 'current')]),
  ).rejects.toThrow()
  expect(sqlite.prepare('SELECT count(*) AS n FROM record_audit').get().n).toBe(0)
  expect(sqlite.prepare('SELECT count(*) AS n FROM crm_contacts').get().n).toBe(0)

  await save(writes)
  const result = await (await request()).json()
  expect(result.entries).toMatchObject([
    { action: 'deleted', recordId: 'c-2', fields: [] },
    { action: 'updated', recordId: 'c-1', fields: ['name'] },
    { action: 'created', recordId: 'c-3', fields: [] },
  ])
})

it('supports 50,000 imported entries, bounded keyset pages, retention, and admin-only filters', async () => {
  for (let start = 0; start < 50_000; start += 200) {
    const rows = Array.from({ length: 200 }, (_, i) => ({ id: 'deal-' + (start + i) }))
    await save([
      insertRows(env, 'deals', rows, now, 'current'),
      recordAuditWrite(env, 'deals', 'created', rows, now, 'current', 'fixture-secret'),
      recordAuditPrune(env, now, 'current'),
    ])
  }
  const first = await (await request('entity=deals&actorId=member-1')).json()
  expect(first.entries).toHaveLength(50)
  expect(first.nextBefore).toBe(49951)
  const second = await (await request('entity=deals&actorId=member-1&before=' + first.nextBefore)).json()
  expect(second.entries[0].id).toBe(first.nextBefore - 1)
  expect((await (await request('recordId=deal-0')).json()).entries).toHaveLength(1)

  sqlite.prepare("UPDATE record_audit SET at='2000-01-01T00:00:00.000Z' WHERE id=1").run()
  expect((await (await request('recordId=deal-0')).json()).entries).toEqual([])
  await recordAuditPrune(env, now).run()
  expect(sqlite.prepare('SELECT count(*) AS n FROM record_audit').get().n).toBe(49999)
  sqlite
    .prepare("INSERT INTO record_audit VALUES (100002, ?, 'deals', 'gap', NULL, NULL, 'created', '[]')")
    .run(now)
  await recordAuditPrune(env, now).run()
  expect(sqlite.prepare('SELECT min(id) AS id FROM record_audit').get().id).toBe(3)

  for (const member of [
    { role: 'manager', active: true },
    { role: 'member', active: true },
    { role: 'admin', active: false },
  ])
    await expect(request('', member)).rejects.toMatchObject({ status: 403 })
  await expect(request('before=1.5')).rejects.toMatchObject({ status: 400 })
  await expect(request('', undefined, 'POST')).rejects.toMatchObject({ status: 405 })
}, 30_000)

it('records deal edits in a D1 batch and rolls back a failed record mutation', async () => {
  const runtime = new Miniflare({
    enableDevRegistry: false,
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          name: 'record-audit',
          compatibilityDate: '2026-12-01',
          manifest: {
            mainModule: 'worker.js',
            modules: {
              'worker.js': { type: 'esm', contents: 'export default {fetch(){return new Response()}}' },
            },
          },
          env: { DB: { type: 'd1', id: 'record-audit' } },
        },
      },
    ],
  })

  try {
    const DB = await runtime.getD1Database('DB')
    const d1 = { DB }
    await DB.prepare('CREATE TABLE website_submissions(contact_id, created_at)').run()
    for (const migration of migrations) await DB.batch(migrationSql(migration).map((sql) => DB.prepare(sql)))
    await DB.prepare("INSERT INTO workspace_state VALUES(1, '{}', 0, 'current', ?)").bind(now).run()
    const before = { id: 'd-1', stageId: 'old', value: 100, updatedAt: 'before' }
    const after = { ...before, stageId: 'new', value: 200, updatedAt: 'after' }
    await insertRows(d1, 'deals', [before], now, 'current').run()
    const workspace = { contacts: [], deals: [before], stages: [] }
    const writes = await recordWrites(d1, { workspace }, { ...workspace, deals: [after] }, now, 'current')
    await expect(DB.batch([...writes, insertRows(d1, 'deals', [before], now, 'current')])).rejects.toThrow()
    expect(await DB.prepare('SELECT count(*) AS n FROM record_audit').first('n')).toBe(0)
    expect(await DB.prepare("SELECT stage_id FROM crm_deals WHERE id='d-1'").first('stage_id')).toBe('old')
    await DB.batch(writes)
    const res = await recordAuditRoute(
      new Request('https://example.test/api/record-audit?entity=deals'),
      d1,
      { member: { role: 'admin', active: true } },
    )
    expect((await res.json()).entries).toMatchObject([
      { recordId: 'd-1', actorId: null, action: 'updated', fields: ['stageId', 'value'] },
    ])
  } finally {
    await runtime.dispose()
  }
}, 30_000)

it('attributes personal MCP edits without saving bearer tokens', async () => {
  for (const source of ['key', 'oauth']) {
    const record = { id: 'audit-' + source, name: 'Private Name' }
    await recordAuditWrite(env, 'contacts', 'created', [record], now, 'current', undefined, undefined, {
      id: 'member-1',
      source,
    }).run()
    const result = await (await request('recordId=' + record.id)).json()
    expect(result.entries).toMatchObject([{ actorId: 'member-1', agent: source, action: 'created' }])
    expect(JSON.stringify(result)).not.toContain(record.name)
  }
})
