import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../vm/storage.mjs'
import { collectionPermissions, roleTools } from '../src/mcp-policy'
import { runCollectionTool } from './collection-tools'
import { digest, newToken } from './http'
import { handleMcp } from './mcp'
import { identifyMember } from './member-mcp'
import { runPersonalTool } from './personal-tools'
import { initializeWorkspace, writeWorkspace } from './platform'

const origin = 'https://crm.example.org'
let directory, env, admin, member, inherited, oauth

async function rpc(token, method, params) {
  const response = await handleMcp(
    new Request(origin + '/mcp', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
    env,
  )
  return { status: response.status, ...(await response.json()) }
}

async function call(token, name, args) {
  const rpcResponse = await rpc(token, 'tools/call', { name, arguments: args })
  if (!rpcResponse.result) return { ...rpcResponse.error, status: rpcResponse.status }
  const result = JSON.parse(rpcResponse.result.content[0].text)
  return rpcResponse.result.isError ? { ...result, isError: true } : result
}

async function key(memberId, grants) {
  const token = 'exa_mcp_' + newToken()
  await env.DB.prepare('INSERT INTO member_mcp(member_id, version, grants, token_hash) VALUES (?, ?, ?, ?)')
    .bind(memberId, crypto.randomUUID(), JSON.stringify(grants), await digest(token))
    .run()
  return token
}

const object = 'properties'
const argsFor = (id) => ({ object, id })
const tools = Object.keys(collectionPermissions)
async function fixtureRecord(token, id, extra = {}) {
  const result = await call(token, 'create_collection_record', { object, id, name: id, ...extra })
  expect(result.record?.id, JSON.stringify(result)).toBe(id)
  return result.record
}

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'crm-collections-mcp-'))
  env = { DB: openDatabase(directory), MCP_TOKEN: newToken() }
  const state = await initializeWorkspace(env)
  const administrator = state.workspace.members[0]
  const teammate = {
    id: 'agent',
    name: 'Agent',
    role: 'member',
    email: 'agent@example.org',
    access: ['Contacts', 'Pipeline'],
    active: true,
    quotaGB: 1,
  }
  expect(
    await writeWorkspace(env, state, {
      ...state.workspace,
      members: [
        ...state.workspace.members,
        teammate,
        { ...teammate, id: 'legacy', email: 'legacy@example.org' },
      ],
    }),
  ).toMatchObject({ revision: state.revision + 1 })
  admin = await key(administrator.id, [...tools, 'list_contacts'])
  member = await key(teammate.id, tools)
  inherited = await key('legacy', null)
  const profile = await identifyMember(env, member)
  const now = new Date().toISOString()
  const future = new Date(Date.now() + 3600_000).toISOString()
  oauth = 'exa_mcp_at_' + newToken()
  await env.DB.prepare(
    `
    INSERT INTO mcp_oauth_grants(id, client_id, member_id, member_version, tools,
      access_hash, access_expires, refresh_hash, refresh_expires, ends_at, created_at)
    VALUES ('fixture', 'client', ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `,
  )
    .bind(
      teammate.id,
      profile.version,
      JSON.stringify(['create_collection_record']),
      await digest(oauth),
      future,
      'refresh',
      future,
      future,
      now,
    )
    .run()
  const created = await call(admin, 'manage_collection_schema', {
    action: 'create_object',
    changes: {
      key: object,
      name: 'Property',
      plural: 'Properties',
      fields: [
        { key: 'price', name: 'Price', type: 'number' },
        { key: 'commission', name: 'Commission', type: 'number', access: { member: 'none' } },
        { key: 'contact', name: 'Contact', type: 'link', target: 'contacts' },
      ],
    },
  })
  expect(created.object?.key, JSON.stringify(created)).toBe(object)
})

afterEach(() => {
  env?.DB.close()
  if (directory) rmSync(directory, { recursive: true, force: true })
})

it('adds no inherited tools and exposes no collections to a service token', async () => {
  expect(roleTools({ role: 'admin', active: true, access: [] }).some((tool) => tools.includes(tool))).toBe(
    false,
  )
  for (const token of [inherited, env.MCP_TOKEN]) {
    const response = await rpc(token, 'tools/list')
    expect(response.result?.tools.some(({ name }) => tools.includes(name))).toBe(false)
    expect(await call(token, 'query_collection', { object })).toMatchObject({ code: -32602 })
  }
  const response = await rpc(member, 'tools/list')
  expect(response.result.tools.map(({ name }) => name)).toContain('query_collection')
  expect(response.result.tools.map(({ name }) => name)).not.toContain('manage_collection_schema')
  expect(
    await call(member, 'manage_collection_schema', { action: 'create_object', changes: { name: 'Blocked' } }),
  ).toMatchObject({ code: -32602 })
})

it('shares row, field and history restrictions with the collections API', async () => {
  const contact = { id: 'linked-contact', name: 'Private contact', email: '' }
  await env.DB.prepare('INSERT INTO crm_contacts(id, data, updated) VALUES (?, ?, ?)')
    .bind(contact.id, JSON.stringify(contact), new Date().toISOString())
    .run()
  const other = await fixtureRecord(admin, 'other', { values: { price: 10, commission: 5 } })
  expect(other.links.contact.items).toEqual([])
  const own = await fixtureRecord(admin, 'own', {
    ownerId: 'agent',
    values: { price: 20 },
    links: { contact: { add: [contact.id] } },
  })
  expect(own.links.contact.items).toEqual([{ id: contact.id, label: contact.name }])
  const definitions = await call(member, 'list_collections')
  expect(definitions.objects[0].fields.map(({ key }) => key)).toEqual(['price'])
  expect((await call(member, 'get_collection_record', argsFor(own.id))).record.links).toEqual({})
  expect(await call(member, 'get_collection_record', argsFor('other'))).toMatchObject({ isError: true })
  expect(
    (
      await call(member, 'query_collection', {
        object,
        filters: [{ field: 'price', op: 'gte', value: 15 }],
      })
    ).records.map(({ id }) => id),
  ).toEqual([own.id])
  const edited = await call(admin, 'update_collection_record', {
    ...argsFor(own.id),
    revision: own.revision,
    values: { price: 30, commission: 15 },
  })
  expect(edited.record.revision).toBeGreaterThan(own.revision)
  const history = await call(member, 'collection_record_history', argsFor(own.id))
  expect(history.entries[0].changes.map(({ field }) => field)).toEqual(['price'])
  expect(
    await call(member, 'update_collection_record', {
      ...argsFor(own.id),
      revision: edited.record.revision,
      values: { commission: 99 },
    }),
  ).toMatchObject({ isError: true })
})

it('requires matching previews for bulk and revert and returns all-or-nothing conflicts', async () => {
  const a = await fixtureRecord(admin, 'a', { values: { price: 1 } })
  const b = await fixtureRecord(admin, 'b', { values: { price: 2 } })
  const batch = {
    object,
    action: 'update',
    records: [a, b].map(({ id, revision }) => ({ id, revision })),
    values: { price: 3 },
  }
  const bulkTool = 'bulk_edit_collection_records'
  const preview = await call(admin, bulkTool, { ...batch, mode: 'preview' })
  expect(preview).toMatchObject({ changed: 2, receipt: expect.any(String) })
  expect((await call(admin, 'get_collection_record', argsFor(a.id))).record.values.price).toBe(1)
  expect(
    await call(admin, bulkTool, { ...batch, values: { price: 5 }, mode: 'apply', receipt: preview.receipt }),
  ).toMatchObject({ isError: true })
  await call(admin, 'update_collection_record', {
    ...argsFor(b.id),
    revision: b.revision,
    values: { price: 4 },
  })
  expect(await call(admin, bulkTool, { ...batch, mode: 'apply', receipt: preview.receipt })).toMatchObject({
    conflicts: [b.id],
    isError: true,
  })
  expect((await call(admin, 'get_collection_record', argsFor(a.id))).record.values.price).toBe(1)
  const next = { ...batch, records: [batch.records[0]] }
  const ready = await call(admin, bulkTool, { ...next, mode: 'preview' })
  const applied = await call(admin, bulkTool, { ...next, mode: 'apply', receipt: ready.receipt })
  expect(applied.changed).toBe(1)
  const change = { ...argsFor(a.id), revision: applied.records[0].revision, to: a.revision }
  const revertTool = 'revert_collection_record'
  const revert = await call(admin, revertTool, { ...change, mode: 'preview' })
  expect(revert.changes).toContainEqual({ field: 'price', before: 3, after: 1 })
  expect((await call(admin, 'get_collection_record', argsFor(a.id))).record.values.price).toBe(3)
  const reverted = await call(admin, revertTool, { ...change, mode: 'apply', receipt: revert.receipt })
  expect(reverted.record).toMatchObject({ revision: change.revision + 1, values: { price: 1 } })
})

it('fails closed without an injected guard or after a key or app connection is revoked', async () => {
  const personal = await identifyMember(env, admin)
  const write = { object, id: 'never', name: 'Never written' }
  await expect(runCollectionTool(env, personal, 'create_collection_record', write)).rejects.toThrow()
  await env.DB.prepare('UPDATE member_mcp SET version=? WHERE token_hash=?')
    .bind(newToken(), personal.hash)
    .run()
  await expect(runPersonalTool(env, personal, 'create_collection_record', write)).rejects.toThrow()
  const app = await identifyMember(env, oauth)
  expect(app.grants).toEqual(['create_collection_record'])
  expect(await call(oauth, 'query_collection', { object })).toMatchObject({ code: -32602 })
  await fixtureRecord(oauth, 'app')
  await env.DB.prepare("DELETE FROM mcp_oauth_grants WHERE id='fixture'").run()
  await expect(runPersonalTool(env, app, 'create_collection_record', write)).rejects.toThrow()
  expect(
    await env.DB.prepare('SELECT id FROM collection_records WHERE id=?').bind(write.id).first(),
  ).toBeNull()
})

it('restores archived fields and records and invalidates previews after schema changes', async () => {
  const record = await fixtureRecord(admin, 'recyclable', { values: { price: 10 } })
  const bulkTool = 'bulk_edit_collection_records'
  const edit = {
    object,
    action: 'update',
    records: [{ id: record.id, revision: record.revision }],
    values: { price: 99 },
  }
  const { receipt } = await call(admin, bulkTool, { ...edit, mode: 'preview' })
  const definition = await call(admin, 'list_collections', { object })
  const archived = await call(admin, 'manage_collection_schema', {
    action: 'archive_field',
    object,
    field: 'price',
    revision: definition.object.revision,
  })
  expect(archived.object.revision).toBeGreaterThan(definition.object.revision)
  expect(await call(admin, bulkTool, { ...edit, mode: 'apply', receipt })).toMatchObject({
    error: 'Preview this exact change again before applying it.',
  })
  const restored = await call(admin, 'manage_collection_schema', {
    action: 'update_field',
    object,
    field: 'price',
    revision: archived.object.revision,
    changes: { archived: false },
  })
  expect(restored.object.fields).toContainEqual(expect.objectContaining({ key: 'price', archived: false }))
  const audit = await call(admin, 'collection_audit', { object })
  expect(audit.entries.slice(0, 2).map(({ action }) => action)).toEqual(['field.restore', 'field.archive'])
  const changeState = 'change_collection_record_state'
  const deleted = await call(admin, changeState, {
    ...argsFor(record.id),
    revision: record.revision,
    action: 'delete',
  })
  expect(deleted.record.deletedAt).toEqual(expect.any(String))
  const recovered = await call(admin, changeState, {
    ...argsFor(record.id),
    revision: deleted.record.revision,
    action: 'restore',
  })
  expect(recovered.record).toMatchObject({ deletedAt: null, values: { price: 10 } })
})
