import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Miniflare } from 'miniflare'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../vm/storage.mjs'
import { collectionsRoute } from './collections'
import { emptyWorkspace } from '../src/model'
import { writeWorkspace } from './platform'

const sections = ['Overview', 'Contacts', 'Pipeline']
const people = [
  { id: 'administrator', name: 'Ada', role: 'admin' },
  { id: 'mona', name: 'Mona', role: 'manager' },
  { id: 'max', name: 'Max', role: 'member' },
  { id: 'mia', name: 'Mia', role: 'member' },
  { id: 'cass', name: 'Cass', role: 'member', customRoleId: 'closer' },
  { id: 'gone', name: 'Gone', role: 'member', active: false },
].map((p) => ({ email: p.id + '@example.org', access: sections, quotaGB: 1, active: true, ...p }))
const customRoles = [
  { id: 'closer', name: 'Closer', base: 'member', access: sections, agentAccess: [], tools: [] },
]

const hosts = {
  'VM SQLite': async () => {
    const directory = mkdtempSync(join(tmpdir(), 'crm-collections-'))
    const DB = openDatabase(directory)
    return {
      DB,
      close: () => {
        DB.close()
        rmSync(directory, { recursive: true, force: true })
      },
    }
  },
  D1: async () => {
    const mf = new Miniflare({
      enableDevRegistry: false,
      telemetry: { enabled: false },
      workers: [
        {
          config: {
            name: 'collections-test',
            compatibilityDate: '2026-12-01',
            manifest: {
              mainModule: 'worker.js',
              modules: {
                'worker.js': { type: 'esm', contents: 'export default { fetch: () => new Response() }' },
              },
            },
            env: { DB: { type: 'd1', id: 'collections-test' } },
          },
        },
      ],
    })
    const DB = await mf.getD1Database('DB')
    const sql = readdirSync('migrations')
      .filter((n) => n.endsWith('.sql') && n < '0045')
      .sort()
      .flatMap((n) => readFileSync(join('migrations', n), 'utf8').split(';'))
      .filter((s) => s.trim())
    await DB.batch(sql.map((s) => DB.prepare(s)))
    return { DB, close: () => mf.dispose() }
  },
}

describe.each(Object.entries(hosts))('collections on %s', (_name, open) => {
  let host, workspace, extra
  const call = async (who, method, path, body, status = 200) => {
    const member = workspace.members.find((m) => m.id === who)
    let response
    try {
      response = await collectionsRoute(
        new Request('https://crm.example.org/api/collections' + path, {
          method,
          ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
        }),
        { DB: host.DB },
        { member, state: { workspace, revision: 0 }, sessionHash: '' },
        ...extra,
      )
    } catch (error) {
      if (!error.status) throw error
      response = Response.json({ error: error.message }, { status: error.status })
    }
    const result = await response.json()
    expect({ status: response.status, error: result.error }).toEqual({
      status,
      error: status < 400 ? undefined : expect.any(String),
    })
    return result
  }
  const admin = (...args) => call('administrator', ...args)
  const run = (sql, ...params) =>
    host.DB.prepare(sql)
      .bind(...params)
      .run()
  const count = (table) => host.DB.prepare('SELECT count(*) AS n FROM ' + table).first('n')
  const saveWorkspace = () =>
    run(
      "INSERT INTO workspace_state(id,document,revision,last_write,updated_at) VALUES(1,?,0,'x','x') ON CONFLICT(id) DO UPDATE SET document=excluded.document",
      JSON.stringify(workspace),
    )
  const build = () =>
    admin(
      'POST',
      '',
      {
        name: 'Property',
        plural: 'Properties',
        nameLabel: 'Address',
        fields: [
          { name: 'Price', type: 'currency' },
          {
            name: 'Status',
            type: 'select',
            options: [
              { value: 'open', label: 'Open' },
              { value: 'sold', label: 'Sold' },
            ],
          },
          { name: 'Notes', type: 'longText' },
          { name: 'Buyers', type: 'link', target: 'contacts' },
          { name: 'Deal', type: 'link', target: 'deals', multiple: false },
          {
            name: 'Commission',
            type: 'number',
            access: { member: 'none', manager: 'read', closer: 'write' },
          },
          {
            name: 'Tags',
            type: 'multiSelect',
            options: ['a', 'b', 'c'].map((value) => ({ value, label: value })),
          },
          { name: 'Viewed', type: 'boolean' },
          { name: 'Listed', type: 'date' },
          { name: 'Closing', type: 'datetime' },
          { name: 'Agent', type: 'member' },
          { name: 'Site', type: 'url' },
        ],
      },
      201,
    ).then((r) => r.object)
  const add = async (who, body, status = 201) =>
    (await call(who, 'POST', '/properties/records', body, status)).record

  beforeEach(async () => {
    host = await open()
    extra = []
    workspace = { ...emptyWorkspace(), members: structuredClone(people), customRoles }
    await saveWorkspace()
    for (const id of ['c1', 'c2', 'c3'])
      await run(
        "INSERT INTO crm_contacts(id,data,updated) VALUES(?,?,'x')",
        id,
        JSON.stringify({ id, name: 'Contact ' + id, company: '', email: '', phone: '' }),
      )
    for (const [id, ownerId] of [
      ['d1', 'max'],
      ['d2', 'mia'],
    ])
      await run(
        "INSERT INTO crm_deals(id,data,updated) VALUES(?,?,'x')",
        id,
        JSON.stringify({ id, title: 'Deal ' + id, ownerId, contactId: 'c1', stageId: 's', value: 1 }),
      )
  }, 60_000)
  afterEach(async () => {
    // Every batch must remove its own marker.
    expect(await count('collection_writes')).toBe(0)
    await host.close()
  })

  it('lets only administrators edit the schema and protects data in use', async () => {
    const object = await build()
    expect(object.key).toBe('properties')
    expect(object.fields.map((f) => f.key).slice(0, 4)).toEqual(['price', 'status', 'notes', 'buyers'])
    for (const who of ['mona', 'max']) {
      await call(who, 'POST', '', { name: 'X' }, 403)
      await call(who, 'PATCH', '/properties', { revision: 1, name: 'X' }, 403)
      await call(who, 'POST', '/properties/fields', { revision: 1, name: 'X', type: 'text' }, 403)
      await call(who, 'DELETE', '/properties?revision=1', undefined, 403)
      await call(who, 'GET', '/properties/audit', undefined, 403)
    }
    await admin('POST', '', { key: 'properties', name: 'Again' }, 409)
    await admin('POST', '', { key: "x'; DROP TABLE crm_contacts", name: 'Bad' }, 400)
    await admin('POST', '', { name: 'Bad', access: { nobody: { read: 'all' } } }, 400)
    const wide = { read: 'own', create: true, update: 'all', delete: 'none' }
    await admin('PATCH', '/properties', { revision: 1, access: { member: wide } }, 400)
    const field = (body, status) => admin('POST', '/properties/fields', body, status)
    await field({ revision: 1, name: 'price', type: 'text' }, 409)
    await field({ revision: 1, name: 'Link', type: 'link', target: 'nothing' }, 400)
    const next = (await field({ revision: 1, name: 'Área 1', type: 'text' }, 201)).object
    expect(next.revision).toBe(2)
    expect(next.fields.at(-1).key).toBe('area_1')
    await field({ revision: 1, name: 'Stale', type: 'text' }, 409)

    const record = await add('administrator', {
      name: 'A',
      values: { status: 'open', area_1: 'x', tags: ['b'] },
    })
    const options = [{ value: 'sold', label: 'Closed' }]
    await admin('PATCH', '/properties/fields/status', { revision: 2, options }, 409)
    await admin(
      'PATCH',
      '/properties/fields/tags',
      { revision: 2, options: [{ value: 'a', label: 'a' }] },
      409,
    )
    const patch = { revision: record.revision, values: { status: 'sold' } }
    await admin('PATCH', '/properties/records/' + record.id, patch)
    const renamed = (await admin('PATCH', '/properties/fields/status', { revision: 2, options })).object
    expect(renamed.fields[1].options).toEqual(options)

    await admin('DELETE', '/properties/fields/area_1?revision=3')
    expect((await admin('GET', '/properties/records/' + record.id)).record.values).not.toHaveProperty(
      'area_1',
    )
    expect((await admin('GET', '/properties')).object.fields.some((f) => f.key === 'area_1')).toBe(false)
    expect((await admin('GET', '/properties?archived=true')).object.fields.at(-1).archived).toBe(true)
    await admin('PATCH', '/properties/fields/area_1', { revision: 4, archived: false })
    expect((await admin('GET', '/properties/records/' + record.id)).record.values.area_1).toBe('x')

    const order = (await admin('GET', '/properties')).object.fields.map((f) => f.key).reverse()
    await admin('PATCH', '/properties', { revision: 5, fieldOrder: order.slice(1) }, 400)
    const sorted = (await admin('PATCH', '/properties', { revision: 5, fieldOrder: order })).object
    expect(sorted.fields.map((f) => f.key)).toEqual(order)
    await admin('DELETE', '/properties?revision=6')
    await admin('GET', '/properties/records', undefined, 404)
    await call('mona', 'GET', '/properties', undefined, 404)
    expect((await admin('GET', '')).objects).toEqual([])
    await admin('PATCH', '/properties', { revision: 7, archived: false })
    expect((await admin('GET', '/properties/records')).total).toBe(1)
    const audit = await admin('GET', '/properties/audit?limit=2')
    expect(audit.entries.map((e) => e.action)).toEqual(['object.restore', 'object.archive'])
    expect((await admin('GET', '/properties/audit?before=' + audit.next)).entries.at(-1).action).toBe(
      'object.create',
    )
  }, 60_000)

  it('validates typed values and required fields', async () => {
    await build()
    const values = {
      price: 12.5,
      status: 'open',
      notes: ' hi ',
      tags: ['c', 'a'],
      viewed: true,
      listed: '2026-02-28',
      closing: '2026-02-28T09:00:00+02:00',
      agent: 'max',
      site: 'https://example.org',
    }
    const record = await add('administrator', { name: ' Elm ', values })
    expect(record.name).toBe('Elm')
    expect(record.values).toEqual({
      ...values,
      notes: 'hi',
      tags: ['a', 'c'],
      closing: '2026-02-28T07:00:00.000Z',
    })
    for (const bad of [
      { price: '12' },
      { status: 'nope' },
      { tags: ['a', 'z'] },
      { viewed: 1 },
      { listed: '2026-02-30' },
      { closing: '2026-02-28T09:00' },
      { agent: 'gone' },
      { site: 'javascript:alert(1)' },
      { notes: 'x'.repeat(20_001) },
      { buyers: ['c1'] },
      { unknown: 1 },
      { constructor: 1 },
    ])
      await add('administrator', { name: 'Bad', values: bad }, 400)
    await add('administrator', { name: '', values: {} }, 400)
    await add('administrator', { name: 'A', id: record.id }, 409)
    await admin('PATCH', '/properties/fields/notes', { revision: 1, required: true })
    await add('administrator', { name: 'Missing notes' }, 400)
    const path = '/properties/records/' + record.id
    await admin('PATCH', path, { revision: 1, values: { notes: '' } }, 400)
    const cleared = (await admin('PATCH', path, { revision: 1, values: { price: null, tags: [] } })).record
    expect(cleared.values).not.toHaveProperty('price')
    expect(cleared.values).not.toHaveProperty('tags')
    expect((await admin('PATCH', path, { revision: 2, name: 'Elm' })).record.revision).toBe(2)
    await admin('PATCH', path, { revision: 1, name: 'Stale' }, 409)
  }, 60_000)

  it('enforces row and field access for each role', async () => {
    await build()
    const mine = await add('max', { name: 'Mine', values: { price: 1 } })
    const theirs = await add('mia', { name: 'Theirs' })
    const secret = await add('administrator', { name: 'Hidden', ownerId: 'max', values: { commission: 7 } })
    expect(mine.ownerId).toBe('max')
    expect((await call('max', 'GET', '/properties/records')).total).toBe(2)
    expect((await call('mona', 'GET', '/properties/records')).total).toBe(3)
    const at = (r) => '/properties/records/' + r.id
    await call('max', 'GET', at(theirs), undefined, 404)
    await call('max', 'PATCH', at(theirs), { revision: 1, name: 'x' }, 404)
    await call('max', 'GET', at(theirs) + '/history', undefined, 404)
    await call('max', 'DELETE', at(mine) + '?revision=1', undefined, 403)
    await call('max', 'PATCH', at(mine), { revision: 1, ownerId: 'mia' }, 403)
    await add('max', { name: 'x', ownerId: 'mia' }, 403)
    await add('max', { name: 'x', ownerId: null }, 403)
    await call('mona', 'PATCH', at(mine), { revision: 1, ownerId: 'gone' }, 400)

    const seen = JSON.stringify([
      await call('max', 'GET', ''),
      await call('max', 'GET', at(secret)),
      await call('max', 'GET', at(secret) + '/history'),
    ])
    expect(seen.toLowerCase()).not.toContain('commission')
    expect(seen).not.toContain('"access"')
    const commission = { field: 'commission', op: 'gt', value: 1 }
    await call('max', 'POST', '/properties/query', { filters: [commission] }, 400)
    await call('max', 'POST', '/properties/query', { sort: { field: 'commission' } }, 400)
    await call('max', 'PATCH', at(secret), { revision: 1, values: { commission: 1 } }, 400)
    await call('mona', 'PATCH', at(secret), { revision: 1, values: { commission: 1 } }, 403)
    expect((await call('mona', 'POST', '/properties/query', { filters: [commission] })).total).toBe(1)

    // The custom role has its own field rule and falls back to its base role for rows.
    const own = await add('cass', { name: 'Cass', values: { commission: 3 } })
    expect(own.values.commission).toBe(3)
    await call('cass', 'GET', at(mine), undefined, 404)
    const access = { closer: { read: 'all', create: false, update: 'none', delete: 'none' } }
    await admin('PATCH', '/properties', { revision: 1, access })
    expect((await call('cass', 'GET', at(mine))).record.can).toEqual({ update: false, delete: false })
    await call('cass', 'PATCH', at(own), { revision: 1, name: 'x' }, 403)
    await add('cass', { name: 'x' }, 403)
    await admin('PATCH', '/properties', {
      revision: 2,
      access: { member: { read: 'none', create: false, update: 'none', delete: 'none' } },
    })
    await call('max', 'GET', '/properties/records', undefined, 404)
    expect((await call('max', 'GET', '')).objects).toEqual([])
  }, 60_000)

  it('links many contacts, deals and records without exposing or disturbing hidden ones', async () => {
    await build()
    await admin(
      'POST',
      '/properties/fields',
      { revision: 1, name: 'Near', type: 'link', target: 'properties' },
      201,
    )
    const a = await add('max', {
      name: 'A',
      links: { buyers: { add: ['c1', 'c2'] }, deal: { add: ['d1'] } },
    })
    const b = await add('max', { name: 'B', links: { buyers: { add: ['c1'] }, near: { add: [a.id] } } })
    expect(a.links.buyers).toEqual({
      items: [
        { id: 'c1', label: 'Contact c1' },
        { id: 'c2', label: 'Contact c2' },
      ],
      total: 2,
    })
    expect(b.links.near.items).toEqual([{ id: a.id, label: 'A' }])
    const at = (r) => '/properties/records/' + r.id
    await call('max', 'PATCH', at(a), { revision: 1, links: { deal: { add: ['d2'] } } }, 400)
    await call('max', 'PATCH', at(a), { revision: 1, links: { near: { add: [a.id] } } }, 400)
    const moved = (await admin('PATCH', at(a), { revision: 1, links: { deal: { add: ['d2'] } } })).record
    expect(moved.links.deal.items.map((i) => i.id)).toEqual(['d2'])
    expect((await call('max', 'GET', at(a))).record.links.deal).toEqual({ items: [], total: 0 })
    await call('max', 'PATCH', at(a), { revision: 2, links: { deal: { add: ['d1'] } } }, 409)
    const same = (await call('max', 'PATCH', at(a), { revision: 2, links: { deal: { remove: ['d2'] } } }))
      .record
    expect(same.revision).toBe(2)
    const history = JSON.stringify(await call('max', 'GET', at(a) + '/history'))
    expect(history).not.toContain('d2')

    const query = async (who, filter) =>
      (
        await call(who, 'POST', '/properties/query', { filters: [filter], sort: { field: 'name' } })
      ).records.map((r) => r.name)
    expect(await query('max', { field: 'buyers', op: 'contains', value: 'c1' })).toEqual(['A', 'B'])
    expect(await query('max', { field: 'buyers', op: 'not_contains', value: 'c2' })).toEqual(['B'])
    expect(await query('max', { field: 'deal', op: 'contains', value: 'd2' })).toEqual([])
    expect(await query('max', { field: 'deal', op: 'empty' })).toEqual(['A', 'B'])
    expect(await query('mona', { field: 'deal', op: 'not_empty' })).toEqual(['A'])

    const related = await call('max', 'GET', '/related?type=contacts&id=c1')
    expect(related.groups).toMatchObject([{ field: { key: 'buyers' }, total: 2 }])
    expect((await call('mia', 'GET', '/related?type=contacts&id=c1')).groups).toEqual([])
    await call('max', 'GET', '/related?type=deals&id=d2', undefined, 404)
    expect((await call('max', 'GET', '/related?type=properties&id=' + a.id)).groups[0].records[0].label).toBe(
      'B',
    )

    extra = [undefined, { contacts: false }]
    const narrowed = JSON.stringify([
      await admin('GET', ''),
      await admin('GET', at(a)),
      await admin('GET', at(a) + '/history'),
    ])
    expect(narrowed).not.toMatch(/buyers|Contact c1/)
    await admin('GET', '/related?type=contacts&id=c1', undefined, 404)
    await admin('PATCH', at(a), { revision: 2, links: { buyers: { add: ['c3'] } } }, 400)
    await admin(
      'POST',
      '/properties/fields',
      { revision: 2, name: 'Sly', type: 'link', target: 'contacts' },
      400,
    )
    extra = []
    workspace.members.find((m) => m.id === 'max').access = ['Overview', 'Contacts']
    expect((await call('max', 'GET', at(a))).record.links).not.toHaveProperty('deal')

    const contact = { id: 'c1', name: 'Contact c1' }
    await expect(
      writeWorkspace(
        { DB: host.DB },
        { workspace: { ...workspace, contacts: [contact] }, revision: 0 },
        workspace,
      ),
    ).rejects.toMatchObject({ status: 409 })
    // A raw administrator SQL delete outside the application still cleans up foreign keys.
    await run('DELETE FROM crm_contacts WHERE id=?', 'c1')
    expect((await admin('GET', at(b))).record.links.buyers.total).toBe(0)
    expect((await admin('GET', at(a))).record.links.buyers.total).toBe(1)
  }, 60_000)

  it('filters, searches, sorts and pages on the server', async () => {
    await build()
    const rows = [
      [
        'Elm',
        {
          price: 300,
          status: 'sold',
          tags: ['a'],
          viewed: true,
          listed: '2026-01-02',
          notes: "50% off_ 'q'",
        },
      ],
      ['oak', { price: 100, status: 'open', tags: ['a', 'b'], listed: '2026-03-01' }],
      ['Pine', { price: 200, commission: 9 }],
      ['Ash', {}],
    ]
    for (const [name, values] of rows) await add('administrator', { name, ownerId: 'max', values })
    const names = async (body, who = 'max') =>
      (await call(who, 'POST', '/properties/query', { sort: { field: 'name' }, ...body })).records.map(
        (r) => r.name,
      )
    const where = (field, op, value) => names({ filters: [{ field, op, value }] })
    expect(await names({})).toEqual(['Ash', 'Elm', 'oak', 'Pine'])
    expect(await names({ q: 'OAK' })).toEqual(['oak'])
    expect(await names({ q: "% off_ 'q" })).toEqual(['Elm'])
    expect(await where('price', 'gte', 200)).toEqual(['Elm', 'Pine'])
    expect(await where('price', 'neq', 100)).toEqual(['Ash', 'Elm', 'Pine'])
    expect(await where('price', 'empty')).toEqual(['Ash'])
    expect(await where('status', 'in', ['open', 'sold'])).toEqual(['Elm', 'oak'])
    expect(await where('status', 'neq', 'sold')).toEqual(['Ash', 'oak', 'Pine'])
    expect(await where('tags', 'contains', 'b')).toEqual(['oak'])
    expect(await where('tags', 'not_contains', 'a')).toEqual(['Ash', 'Pine'])
    expect(await where('viewed', 'eq', false)).toEqual(['Ash', 'oak', 'Pine'])
    expect(await where('listed', 'lt', '2026-02-01')).toEqual(['Elm'])
    expect(await where('name', 'starts', 'P')).toEqual(['Pine'])
    expect(await where('ownerId', 'eq', 'max')).toHaveLength(4)
    expect(await where('createdAt', 'gt', '2099-01-01T00:00:00Z')).toEqual([])
    const both = [
      { field: 'price', op: 'eq', value: 100 },
      { field: 'name', op: 'eq', value: 'ASH' },
    ]
    expect(await names({ filters: both })).toEqual([])
    expect(await names({ filters: both, match: 'any' })).toEqual(['Ash', 'oak'])
    expect(await names({ sort: { field: 'price', dir: 'desc' } })).toEqual(['Elm', 'Pine', 'oak', 'Ash'])
    expect((await names({ sort: { field: 'status' } })).slice(0, 2)).toEqual(['oak', 'Elm'])
    const page = await call('max', 'GET', '/properties/records?sort=name&limit=2&offset=2')
    expect(page).toMatchObject({ total: 4, offset: 2, limit: 2 })
    expect(page.records.map((r) => r.name)).toEqual(['oak', 'Pine'])
    for (const body of [
      { limit: 101 },
      { offset: -1 },
      { filters: [{ field: 'price) OR 1=1 --', op: 'eq', value: 1 }] },
      { filters: [{ field: 'price', op: "= 1 OR '1'='1", value: 1 }] },
      { filters: [{ field: 'price', op: 'eq', value: '1' }] },
      { sort: { field: 'tags' } },
      { sort: { field: 'name', dir: 'desc; DROP TABLE crm_deals' } },
      { where: '1=1' },
    ])
      await call('max', 'POST', '/properties/query', body, 400)
    // Twelve filters on link fields use the most parameters.
    const many = Array(12).fill({ field: 'deal', op: 'not_contains', value: 'd1' })
    expect((await names({ filters: many, q: 'a', sort: { field: 'status' } })).length).toBeGreaterThan(0)
  }, 60_000)

  it('applies bulk edits completely or not at all, with a dry run', async () => {
    await build()
    const rows = []
    for (const name of ['A', 'B', 'C']) rows.push(await add('max', { name, values: { status: 'open' } }))
    const records = rows.map(({ id, revision }) => ({ id, revision }))
    const bulk = (who, body, status) => call(who, 'POST', '/properties/bulk', body, status)
    const update = {
      action: 'update',
      records,
      values: { status: 'sold' },
      links: { buyers: { add: ['c1', 'c2'] } },
    }
    const dry = await bulk('max', { ...update, preview: true })
    expect(dry.changed).toBe(3)
    expect(dry.records[0]).toEqual({
      ...records[0],
      changes: [
        { field: 'status', before: 'open', after: 'sold' },
        {
          field: 'buyers',
          added: [
            { id: 'c1', label: 'Contact c1' },
            { id: 'c2', label: 'Contact c2' },
          ],
          removed: [],
        },
      ],
    })
    expect((await admin('GET', '/properties/records/' + rows[0].id)).record).toMatchObject({
      revision: 1,
      values: { status: 'open' },
    })
    const stale = [records[0], { ...records[1], revision: 9 }, { id: 'missing', revision: 1 }]
    for (const preview of [true, false])
      expect((await bulk('max', { ...update, records: stale, preview }, 409)).conflicts).toEqual([
        rows[1].id,
        'missing',
      ])
    await bulk('max', { ...update, action: 'delete', values: undefined, links: undefined }, 403)
    await bulk('max', { ...update, records: [records[0], records[0]] }, 400)
    expect(await count('collection_history')).toBe(3)
    expect((await bulk('max', update)).records.map((r) => r.revision)).toEqual([2, 2, 2])
    expect(await count('collection_links')).toBe(6)
    const now = records.map((r) => ({ ...r, revision: 2 }))
    expect(await bulk('max', { ...update, records: now })).toEqual({ records: now, changed: 0 })
    await bulk('mona', { action: 'delete', records: now })
    expect((await call('max', 'GET', '/properties/records')).total).toBe(0)
    await call('max', 'GET', '/properties/records/' + rows[0].id, undefined, 404)
    const gone = now.map((r) => ({ ...r, revision: 3 }))
    expect((await bulk('mona', { action: 'restore', records: gone, preview: true })).changed).toBe(3)
    expect((await call('mona', 'GET', '/properties/records?deleted=true')).total).toBe(3)
    await bulk('mona', { action: 'restore', records: gone })
    expect((await call('max', 'GET', '/properties/records')).records[0].links.buyers.total).toBe(2)
  }, 60_000)

  it('records history and reverts safely within the caller’s access', async () => {
    await build()
    const r = await add('max', {
      name: 'Elm',
      values: { price: 1, status: 'open' },
      links: { buyers: { add: ['c1'] } },
    })
    const path = '/properties/records/' + r.id
    const patch = (who, revision, body) => call(who, 'PATCH', path, { revision, ...body })
    await patch('max', 1, {
      name: 'Oak',
      values: { price: 2, notes: 'x' },
      links: { buyers: { add: ['c2'], remove: ['c1'] } },
    })
    await patch('administrator', 2, { values: { commission: 5 } })
    await patch('administrator', 3, { values: { status: 'sold' } })
    const history = await call('max', 'GET', path + '/history')
    expect(history.entries.map((e) => e.revision)).toEqual([4, 2, 1])
    expect(history.entries[1].changes).toContainEqual({ field: 'price', before: 1, after: 2 })
    expect(history.entries[1].changes.at(-1)).toEqual({
      field: 'buyers',
      added: [{ id: 'c2', label: 'Contact c2' }],
      removed: [{ id: 'c1', label: 'Contact c1' }],
    })
    expect((await admin('GET', path + '/history?limit=2')).next).toBe(3)

    const revert = (who, body, status) => call(who, 'POST', path + '/revert', body, status)
    await revert('max', { revision: 4, to: 4 }, 400)
    await revert('max', { revision: 3, to: 1 }, 409)
    await revert('mia', { revision: 4, to: 1 }, 404)
    const preview = await revert('max', { revision: 4, to: 1, preview: true })
    expect(preview.record).toMatchObject({ revision: 4, name: 'Oak' })
    expect(preview.changes).toHaveLength(5)
    const done = await revert('max', { revision: 4, to: 1 })
    expect(done.skipped).toEqual([])
    expect(done.record).toMatchObject({ revision: 5, name: 'Elm', values: { price: 1, status: 'open' } })
    expect(done.record.values).not.toHaveProperty('notes')
    expect(done.record.links.buyers.items.map((i) => i.id)).toEqual(['c1'])
    // The hidden field is neither reverted nor mentioned.
    expect((await admin('GET', path)).record.values.commission).toBe(5)
    expect((await admin('GET', path + '/history')).entries[0]).toMatchObject({
      action: 'revert',
      revertedTo: 1,
      skipped: ['commission'],
    })
    expect((await call('max', 'GET', path + '/history')).entries[0]).not.toHaveProperty('skipped')
    const partial = await call('mona', 'POST', path + '/revert', { revision: 5, to: 2 })
    expect(partial.record).toMatchObject({ name: 'Oak', values: { commission: 5, price: 2 } })
    expect(partial.skipped).toEqual([{ field: 'commission', reason: expect.any(String) }])

    await run('DELETE FROM crm_contacts WHERE id=?', 'c1')
    const missing = await revert('max', { revision: 6, to: 1 })
    expect(missing.skipped).toEqual([{ field: 'buyers', reason: 'Some linked items are unavailable.' }])
    expect(missing.record.name).toBe('Elm')

    await admin('DELETE', path + '?revision=7&permanent=true', undefined, 409)
    await admin('DELETE', path + '?revision=7')
    await admin('PATCH', path, { revision: 8, name: 'x' }, 409)
    await admin('POST', path + '/restore', { revision: 8 })
    await admin('DELETE', path + '?revision=9')
    await call('mona', 'DELETE', path + '?revision=10&permanent=true', undefined, 403)
    await admin('DELETE', path + '?revision=10&permanent=true')
    expect([
      await count('collection_records'),
      await count('collection_history'),
      await count('collection_links'),
    ]).toEqual([0, 0, 0])
    expect((await admin('GET', '/properties/audit')).entries[0]).toMatchObject({
      action: 'record.purge',
      subject: r.id,
    })
  }, 60_000)

  it('writes nothing when a guard, the member or a revision changed underneath', async () => {
    const object = await build()
    const record = await add('max', { name: 'Elm' })
    const path = '/properties/records/' + record.id
    const change = { revision: 1, name: 'Oak' }
    extra = [{ sql: 'EXISTS(SELECT 1 FROM workspace_state WHERE revision=?)', params: [99] }]
    await call('max', 'PATCH', path, change, 409)
    await add('max', { name: 'New' }, 409)
    await call(
      'max',
      'POST',
      '/properties/bulk',
      { action: 'update', records: [record].map(({ id }) => ({ id, revision: 1 })), values: { price: 1 } },
      409,
    )
    await admin('PATCH', '/properties', { revision: object.revision, name: 'X' }, 409)
    await admin('DELETE', path + '?revision=1', undefined, 409)
    extra = [{ sql: 'EXISTS(SELECT 1 FROM workspace_state WHERE revision=?)', params: [0] }]
    const results = await Promise.allSettled([
      call('max', 'PATCH', path, change),
      call('max', 'PATCH', path, { ...change, name: 'Fir' }),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    extra = []
    const actual = structuredClone(workspace)
    // The stored member changes after this request was authenticated, then before a new one.
    for (const update of [{ active: false }, { access: ['Overview', 'Pipeline'] }]) {
      workspace = structuredClone(actual)
      Object.assign(
        workspace.members.find((m) => m.id === 'max'),
        update,
      )
      await saveWorkspace()
      await call('max', 'GET', '', undefined, 403)
      workspace = structuredClone(actual)
      await call('max', 'PATCH', path, { revision: 2, name: 'Late' }, 409)
    }
    expect(await count('collection_records')).toBe(1)
    expect(await count('collection_history')).toBe(2)
    expect((await admin('GET', '/properties')).object.name).toBe('Property')
  }, 60_000)
})
