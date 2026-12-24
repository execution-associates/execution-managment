import { HttpError, isObject, json, readJsonObject } from './http'
import {
  collectionLimits as limits,
  type CollectionRecord,
  type FieldValue,
  type HistoryChange,
  type HistoryEntry,
  type RelatedGroup,
} from '../src/collections-model'
import { activeMember, cleanText, cleanValue } from './collections-values'
import { planQuery } from './collections-query'
import { auditEntry } from './collections-schema'
import {
  chunks,
  commit,
  fieldAccess,
  idPattern,
  inScope,
  numberParam,
  only,
  readableFields,
  revisionOf,
  rowAccess,
  same,
  stale,
  targetSql,
  unavailable,
  visibleTargets,
  whole,
  written,
  type Context,
  type Guard,
  type StoredField,
  type StoredObject,
} from './collections-store'

type Row = {
  id: string
  name: string
  owner_id: string | null
  data: string
  revision: number
  created_at: string
  created_by: string
  updated_at: string
  updated_by: string
  deleted_at: string | null
}
type Values = Record<string, FieldValue>
interface StoredChanges {
  /** Field key, 'name' or 'ownerId', as [before, after]. */
  values?: Record<string, [FieldValue, FieldValue]>
  links?: Record<string, { added: string[]; removed: string[] }>
  to?: number
  /** Fields a revert left alone, including ones hidden from the person who reverted. */
  skipped?: string[]
}
interface Plan {
  id: string
  /** 0 for a new record. */
  revision: number
  name: string
  ownerId: string | null
  data: Values
  deleted: boolean
  action: HistoryEntry['action']
  changes: StoredChanges
}
interface Edit {
  name?: string
  ownerId?: string | null
  values: Map<StoredField, FieldValue>
  links: Map<StoredField, { add: string[]; remove: string[] }>
}

async function present(ctx: Context, object: StoredObject, rows: Row[], perField: number) {
  const access = rowAccess(ctx, object)
  const fields = readableFields(ctx, object)
  const plain = fields.filter((f) => f.type !== 'link')
  const linkFields = fields.filter((f) => f.type === 'link')
  const linked = new Map<string, CollectionRecord['links']>(
    rows.map((r) => [r.id, Object.fromEntries(linkFields.map((f) => [f.key, { items: [], total: 0 }]))]),
  )
  const targets = [...new Set(linkFields.map((f) => f.config.target!))]
  if (rows.length && targets.length) {
    const ids = JSON.stringify(rows.map((r) => r.id))
    const results = await ctx.env.DB.batch<{
      record_id: string
      field_key: string
      id: string
      label: string | null
      total: number
    }>(
      targets.map((target) => {
        const t = targetSql(ctx, target)
        const keys = linkFields.filter((f) => f.config.target === target).map((f) => f.key)
        return ctx.env.DB.prepare(
          `SELECT record_id,field_key,id,label,total FROM (SELECT l.id AS link,l.record_id,l.field_key,t.id AS id,
            ${t.label} AS label,count(*) OVER (PARTITION BY l.record_id,l.field_key) AS total,
            row_number() OVER (PARTITION BY l.record_id,l.field_key ORDER BY l.id) AS n
            FROM collection_links l JOIN ${t.table} t ON t.id=l.${t.column}
            WHERE l.record_id IN (SELECT value FROM json_each(?))
            AND l.field_key IN (SELECT value FROM json_each(?)) AND ${t.sql})
          WHERE n<=? ORDER BY link`,
        ).bind(ids, JSON.stringify(keys), ...t.params, perField)
      }),
    )
    for (const result of results)
      for (const l of result.results) {
        const slot = linked.get(l.record_id)![l.field_key]
        slot.total = l.total
        slot.items.push({ id: l.id, label: l.label ?? '' })
      }
  }
  return rows.map((r): CollectionRecord => {
    const data = JSON.parse(r.data) as Values
    return {
      id: r.id,
      name: r.name,
      ownerId: r.owner_id,
      values: Object.fromEntries(
        plain.filter((f) => Object.hasOwn(data, f.key)).map((f) => [f.key, data[f.key]]),
      ),
      links: linked.get(r.id)!,
      revision: r.revision,
      createdAt: r.created_at,
      createdBy: r.created_by,
      updatedAt: r.updated_at,
      updatedBy: r.updated_by,
      deletedAt: r.deleted_at,
      can: {
        update: !r.deleted_at && inScope(ctx, access.update, r.owner_id),
        delete: inScope(ctx, access.delete, r.owner_id),
      },
    }
  })
}
async function findRows(ctx: Context, object: StoredObject, ids: string[]) {
  const access = rowAccess(ctx, object)
  const rows = await ctx.env.DB.prepare(
    'SELECT * FROM collection_records WHERE object_key=? AND id IN (SELECT value FROM json_each(?))',
  )
    .bind(object.key, JSON.stringify(ids))
    .all<Row>()
  // A deleted record is only visible to people who could restore it.
  return rows.results.filter((r) => inScope(ctx, r.deleted_at ? access.delete : access.read, r.owner_id))
}
async function findRow(ctx: Context, object: StoredObject, id: string) {
  const [row] = await findRows(ctx, object, [id])
  if (!row) throw unavailable()
  return row
}
async function detail(ctx: Context, object: StoredObject, id: string) {
  return (await present(ctx, object, [await findRow(ctx, object, id)], limits.links))[0]
}

export async function listRecords(ctx: Context, object: StoredObject, body: Record<string, unknown>) {
  const { where, params, order, offset, limit } = planQuery(ctx, object, body)
  const from = ' FROM collection_records r WHERE ' + where
  const [rows, count] = await ctx.env.DB.batch([
    ctx.env.DB.prepare(`SELECT r.*${from} ORDER BY ${order.sql} LIMIT ? OFFSET ?`).bind(
      ...params,
      ...order.params,
      limit,
      offset,
    ),
    ctx.env.DB.prepare('SELECT count(*) AS total' + from).bind(...params),
  ])
  return json({
    records: await present(ctx, object, rows.results as Row[], limits.linkPreview),
    total: (count.results[0] as { total: number }).total,
    offset,
    limit,
  })
}
export function listParams(url: URL) {
  const p = url.searchParams
  const sort = p.get('sort')
  return {
    q: p.get('q') ?? undefined,
    offset: numberParam(p, 'offset'),
    limit: numberParam(p, 'limit'),
    sort: sort ? { field: sort, dir: p.get('dir') ?? undefined } : undefined,
    deleted: p.has('deleted') ? p.get('deleted') === 'true' : undefined,
  }
}

function idList(value: unknown, name: string) {
  if (value === undefined) return []
  if (
    !Array.isArray(value) ||
    value.length > limits.linkChange ||
    value.some((id) => typeof id !== 'string' || !idPattern.test(id))
  )
    throw new HttpError(400, `${name}: send up to ${limits.linkChange} record ids at a time.`)
  return [...new Set(value as string[])]
}
function parseEdit(ctx: Context, object: StoredObject, body: Record<string, unknown>): Edit {
  const fields = new Map(readableFields(ctx, object).map((f) => [f.key, f]))
  const writable = (key: string, link: boolean) => {
    const field = fields.get(key)
    if (!field || (field.type === 'link') !== link)
      throw new HttpError(400, `Unknown ${link ? 'link ' : ''}field "${key.slice(0, 60)}".`)
    if (fieldAccess(ctx, field) !== 'write')
      throw new HttpError(403, `${field.name}: you can only read this field.`)
    return field
  }
  const { values = {}, links = {} } = body
  if (!isObject(values) || !isObject(links)) throw new HttpError(400, 'Check the values and links.')
  const edit: Edit = { values: new Map(), links: new Map() }
  if (body.name !== undefined) edit.name = cleanText(body.name, object.nameLabel, 300, true)
  if (body.ownerId !== undefined) {
    if (body.ownerId !== null && typeof body.ownerId !== 'string')
      throw new HttpError(400, 'Choose an active team member as owner.')
    edit.ownerId = body.ownerId
  }
  for (const [key, value] of Object.entries(values)) {
    const field = writable(key, false)
    edit.values.set(field, cleanValue(ctx, field, value))
  }
  for (const [key, change] of Object.entries(links)) {
    const field = writable(key, true)
    if (!isObject(change)) throw new HttpError(400, `${field.name}: use add and remove lists.`)
    only(change, ['add', 'remove'])
    const add = idList(change.add, field.name)
    const remove = idList(change.remove, field.name)
    if (add.some((id) => remove.includes(id)))
      throw new HttpError(400, `${field.name}: an item cannot be both added and removed.`)
    if (field.config.multiple === false && add.length > 1)
      throw new HttpError(400, `${field.name}: this field holds one item.`)
    edit.links.set(field, { add, remove })
  }
  return edit
}

/** Current links of the touched fields, and which of the items involved the caller may open. */
interface LinkState {
  /** record id, field key, item id. True when the item itself is deleted or its object archived. */
  current: Map<string, Map<string, Map<string, boolean>>>
  visible: Map<StoredField, Map<string, string>>
}
async function loadLinks(
  ctx: Context,
  rows: { id: string }[],
  edit: Pick<Edit, 'links'>,
): Promise<LinkState> {
  const state: LinkState = { current: new Map(), visible: new Map() }
  if (!edit.links.size) return state
  const found = await ctx.env.DB.prepare(
    `SELECT l.record_id,l.field_key,coalesce(l.contact_id,l.deal_id,l.target_record_id) AS id,
      t.id IS NOT NULL AND (t.deleted_at IS NOT NULL OR o.archived_at IS NOT NULL) AS gone
    FROM collection_links l LEFT JOIN collection_records t ON t.id=l.target_record_id
    LEFT JOIN collection_objects o ON o.key=t.object_key
    WHERE l.record_id IN (SELECT value FROM json_each(?)) AND l.field_key IN (SELECT value FROM json_each(?))`,
  )
    .bind(JSON.stringify(rows.map((r) => r.id)), JSON.stringify([...edit.links.keys()].map((f) => f.key)))
    .all<{ record_id: string; field_key: string; id: string; gone: number }>()
  const single = new Map<string, Set<string>>()
  for (const l of found.results) {
    let record = state.current.get(l.record_id)
    if (!record) state.current.set(l.record_id, (record = new Map()))
    let field = record.get(l.field_key)
    if (!field) record.set(l.field_key, (field = new Map()))
    field.set(l.id, l.gone === 1)
    if (!single.has(l.field_key)) single.set(l.field_key, new Set())
    single.get(l.field_key)!.add(l.id)
  }
  for (const [field, { add, remove }] of edit.links) {
    // Adding to a single field replaces its current item, so that one matters too.
    const replaced = field.config.multiple === false ? (single.get(field.key) ?? []) : []
    state.visible.set(
      field,
      await visibleTargets(ctx, field.config.target!, [...add, ...remove, ...replaced]),
    )
  }
  return state
}

const required = (field: StoredField) => new HttpError(400, `${field.name} is required.`)
function planEdit(
  ctx: Context,
  object: StoredObject,
  row: Row | { id: string; created: true },
  edit: Edit,
  links: LinkState,
  action: Plan['action'],
): Plan {
  const old = 'created' in row ? null : row
  const data: Values = old ? JSON.parse(old.data) : {}
  const values: NonNullable<StoredChanges['values']> = {}
  const linked: NonNullable<StoredChanges['links']> = {}
  const all = rowAccess(ctx, object).update === 'all'

  const name = edit.name ?? old?.name
  if (!name) throw new HttpError(400, `Enter ${object.nameLabel}.`)
  if (name !== old?.name) values.name = [old?.name ?? null, name]
  const ownerId = edit.ownerId !== undefined ? edit.ownerId : old ? old.owner_id : ctx.member.id
  if (ownerId !== (old ? old.owner_id : null)) {
    if (!all && (old || ownerId !== ctx.member.id))
      throw new HttpError(403, 'Your role cannot assign records to someone else.')
    if (ownerId !== null && !activeMember(ctx, ownerId))
      throw new HttpError(400, 'Choose an active team member as owner.')
    values.ownerId = [old?.owner_id ?? null, ownerId]
  } else if (!old && !all) throw new HttpError(403, 'Your role cannot create unassigned records.')

  for (const [field, value] of edit.values) {
    const before = Object.hasOwn(data, field.key) ? data[field.key] : null
    if (field.required && value === null && (!old || before !== null)) throw required(field)
    if (same(before, value)) continue
    values[field.key] = [before, value]
    if (value === null) delete data[field.key]
    else data[field.key] = value
  }
  for (const [field, { add, remove }] of edit.links) {
    const current = links.current.get(row.id)?.get(field.key) ?? new Map<string, boolean>()
    const visible = links.visible.get(field)!
    if (add.some((id) => !visible.has(id)))
      throw new HttpError(400, `${field.name}: a chosen item is unavailable.`)
    if (field.config.target === object.key && add.includes(row.id))
      throw new HttpError(400, `${field.name}: a record cannot link to itself.`)
    const added = add.filter((id) => !current.has(id))
    const removed = remove.filter((id) => current.has(id) && visible.has(id))
    if (field.config.multiple === false && added.length)
      for (const [id, gone] of current) {
        if (removed.includes(id)) continue
        if (!gone && !visible.has(id))
          throw new HttpError(
            409,
            `${field.name}: this field holds an item you cannot open. Ask an administrator.`,
          )
        removed.push(id)
      }
    const total = current.size + added.length - removed.length
    if (total > limits.links)
      throw new HttpError(400, `${field.name}: a record can hold up to ${limits.links} linked items.`)
    if (field.required && !total && (!old || removed.length)) throw required(field)
    if (added.length || removed.length) linked[field.key] = { added, removed }
  }
  if (!old)
    for (const field of object.fields)
      if (
        field.required &&
        fieldAccess(ctx, field) === 'write' &&
        !edit.values.has(field) &&
        !edit.links.has(field)
      )
        throw required(field)
  if (new TextEncoder().encode(JSON.stringify(data)).length > limits.recordBytes)
    throw new HttpError(413, 'This record holds too much text. Shorten a long field.')
  return {
    id: row.id,
    revision: old?.revision ?? 0,
    name,
    ownerId,
    data,
    deleted: false,
    action,
    changes: {
      ...(Object.keys(values).length ? { values } : {}),
      ...(Object.keys(linked).length ? { links: linked } : {}),
    },
  }
}
const planState = (row: Row, action: 'delete' | 'restore'): Plan => ({
  id: row.id,
  revision: row.revision,
  name: row.name,
  ownerId: row.owner_id,
  data: JSON.parse(row.data),
  deleted: action === 'delete',
  action,
  changes: {},
})
const changesSomething = (plan: Plan) =>
  plan.action === 'delete' || plan.action === 'restore' || Boolean(plan.changes.values || plan.changes.links)

async function save(ctx: Context, object: StoredObject, plans: Plan[]) {
  const { env, member } = ctx
  const now = new Date().toISOString()
  const created = plans.filter((p) => !p.revision)
  const updated = plans.filter((p) => p.revision)
  const conditions: Guard[] = []
  if (created.length)
    conditions.push({
      sql: 'NOT EXISTS(SELECT 1 FROM collection_records WHERE id IN (SELECT value FROM json_each(?)))',
      params: [JSON.stringify(created.map((p) => p.id))],
    })
  if (updated.length)
    conditions.push({
      sql: `(SELECT count(*) FROM json_each(?) j JOIN collection_records r ON r.id=json_extract(j.value,'$[0]')
        AND r.revision=json_extract(j.value,'$[1]') WHERE r.object_key=?)=?`,
      params: [JSON.stringify(updated.map((p) => [p.id, p.revision])), object.key, updated.length],
    })
  const targetOf = new Map(object.fields.map((f) => [f.key, f.config.target]))
  const links = plans.flatMap((p) =>
    Object.entries(p.changes.links ?? {}).flatMap(([field, change]) =>
      (['added', 'removed'] as const).flatMap((kind) =>
        change[kind].map((id) => ({ kind, target: targetOf.get(field)!, row: [p.id, field, id] })),
      ),
    ),
  )
  const targets = [...new Set(links.map((l) => l.target))]
  // Each target adds conditions, and D1 allows 100 parameters per statement.
  if (targets.length > 10) throw new HttpError(400, 'Change links to up to 10 different objects at a time.')
  for (const target of targets) {
    const ids = [
      ...new Set(links.filter((l) => l.target === target && l.kind === 'added').map((l) => l.row[2])),
    ]
    if (!ids.length) continue
    const t = targetSql(ctx, target)
    conditions.push({
      sql: `(SELECT count(*) FROM ${t.table} t WHERE t.id IN (SELECT value FROM json_each(?)) AND ${t.sql})=?`,
      params: [JSON.stringify(ids), ...t.params, ids.length],
    })
  }
  const columns = ['contact_id', 'deal_id', 'target_record_id'] as const
  const rowsFor = (column: string, kind: string) =>
    chunks(
      links.filter((l) => l.kind === kind && targetSql(ctx, l.target).column === column).map((l) => l.row),
    )
  const record = (p: Plan) => ({
    id: p.id,
    name: p.name,
    ownerId: p.ownerId,
    data: p.data,
    deleted: p.deleted,
  })
  return commit(ctx, object, conditions, (writeId) => [
    ...chunks(created.map(record)).map((part) =>
      env.DB.prepare(
        `INSERT INTO collection_records(id,object_key,name,owner_id,data,created_at,created_by,updated_at,updated_by)
        SELECT json_extract(value,'$.id'),?,json_extract(value,'$.name'),json_extract(value,'$.ownerId'),
        json_extract(value,'$.data'),?,?,?,? FROM json_each(?) WHERE ${written}`,
      ).bind(object.key, now, member.id, now, member.id, part, writeId),
    ),
    ...chunks(updated.map(record)).map((part) =>
      env.DB.prepare(
        `UPDATE collection_records SET name=json_extract(j.value,'$.name'),owner_id=json_extract(j.value,'$.ownerId'),
        data=json_extract(j.value,'$.data'),revision=collection_records.revision+1,updated_at=?,updated_by=?,
        deleted_at=CASE WHEN json_extract(j.value,'$.deleted') THEN ? END FROM json_each(?) j
        WHERE collection_records.id=json_extract(j.value,'$.id') AND ${written}`,
      ).bind(now, member.id, now, part, writeId),
    ),
    ...columns.flatMap((column) => [
      ...rowsFor(column, 'removed').map((part) =>
        env.DB.prepare(
          `DELETE FROM collection_links WHERE (record_id,field_key,${column}) IN (SELECT json_extract(value,'$[0]'),
          json_extract(value,'$[1]'),json_extract(value,'$[2]') FROM json_each(?)) AND ${written}`,
        ).bind(part, writeId),
      ),
      ...rowsFor(column, 'added').map((part) =>
        env.DB.prepare(
          `INSERT OR IGNORE INTO collection_links(record_id,field_key,${column}) SELECT json_extract(value,'$[0]'),
          json_extract(value,'$[1]'),json_extract(value,'$[2]') FROM json_each(?) WHERE ${written}`,
        ).bind(part, writeId),
      ),
    ]),
    ...chunks(
      plans.map((p) => ({ id: p.id, revision: p.revision + 1, action: p.action, changes: p.changes })),
    ).map((part) =>
      env.DB.prepare(
        `INSERT INTO collection_history(record_id,revision,action,at,actor,changes)
          SELECT json_extract(value,'$.id'),json_extract(value,'$.revision'),json_extract(value,'$.action'),?,?,
          json_extract(value,'$.changes') FROM json_each(?) WHERE ${written}`,
      ).bind(now, member.id, part, writeId),
    ),
  ])
}

export async function createRecord(request: Request, ctx: Context, object: StoredObject) {
  if (!rowAccess(ctx, object).create) throw new HttpError(403, 'Your role cannot create these records.')
  const body = await readJsonObject(request, 300_000)
  only(body, ['id', 'name', 'ownerId', 'values', 'links'])
  if (body.id !== undefined && (typeof body.id !== 'string' || !idPattern.test(body.id)))
    throw new HttpError(400, 'Record ids use letters, numbers, dots, dashes and underscores.')
  const row = { id: (body.id as string | undefined) ?? crypto.randomUUID(), created: true as const }
  const edit = parseEdit(ctx, object, body)
  const plan = planEdit(ctx, object, row, edit, await loadLinks(ctx, [], edit), 'create')
  // The same answer for a taken id as for any conflict, so ids of hidden records cannot be probed.
  if (!(await save(ctx, object, [plan]))) throw stale()
  return json({ record: await detail(ctx, object, row.id) }, 201)
}

const editable = (ctx: Context, object: StoredObject, row: Row) => {
  if (!inScope(ctx, rowAccess(ctx, object).update, row.owner_id))
    throw new HttpError(403, 'Your role cannot edit this record.')
}
export async function updateRecord(request: Request, ctx: Context, object: StoredObject, id: string) {
  const body = await readJsonObject(request, 300_000)
  only(body, ['revision', 'name', 'ownerId', 'values', 'links'])
  const row = await findRow(ctx, object, id)
  editable(ctx, object, row)
  if (row.deleted_at) throw new HttpError(409, 'Restore this record before editing it.')
  if (revisionOf(body.revision) !== row.revision) throw stale()
  const edit = parseEdit(ctx, object, body)
  const plan = planEdit(ctx, object, row, edit, await loadLinks(ctx, [row], edit), 'update')
  if (changesSomething(plan) && !(await save(ctx, object, [plan]))) throw stale()
  return json({ record: await detail(ctx, object, id) })
}

export async function setDeleted(
  ctx: Context,
  object: StoredObject,
  id: string,
  revision: unknown,
  action: 'delete' | 'restore',
) {
  const row = await findRow(ctx, object, id)
  if (!inScope(ctx, rowAccess(ctx, object).delete, row.owner_id))
    throw new HttpError(403, `Your role cannot ${action} this record.`)
  if (revisionOf(revision) !== row.revision || !row.deleted_at !== (action === 'delete')) throw stale()
  if (!(await save(ctx, object, [planState(row, action)]))) throw stale()
  return json({ record: await detail(ctx, object, id) })
}
export async function purgeRecord(ctx: Context, object: StoredObject, id: string, revision: unknown) {
  if (!ctx.admin) throw new HttpError(403, 'Only administrators can permanently delete records.')
  const row = await findRow(ctx, object, id)
  if (!row.deleted_at) throw new HttpError(409, 'Delete this record before removing it permanently.')
  if (revisionOf(revision) !== row.revision) throw stale()
  const done = await commit(
    ctx,
    object,
    [
      {
        sql: 'EXISTS(SELECT 1 FROM collection_records WHERE id=? AND revision=? AND deleted_at IS NOT NULL)',
        params: [id, row.revision],
      },
    ],
    (writeId) => [
      // Foreign keys remove its history and its links in both directions.
      ctx.env.DB.prepare(`DELETE FROM collection_records WHERE id=? AND ${written}`).bind(id, writeId),
      auditEntry(ctx, object.key, 'record.purge', id, {}, writeId),
    ],
  )
  if (!done) throw stale()
  return json({ ok: true })
}

export async function bulkEdit(request: Request, ctx: Context, object: StoredObject) {
  const body = await readJsonObject(request, 500_000)
  const { action, records, preview } = body
  if (action !== 'update' && action !== 'delete' && action !== 'restore')
    throw new HttpError(400, 'Bulk action is update, delete or restore.')
  only(body, ['action', 'records', 'preview', ...(action === 'update' ? ['ownerId', 'values', 'links'] : [])])
  if (preview !== undefined && typeof preview !== 'boolean')
    throw new HttpError(400, 'preview must be true or false.')
  if (!Array.isArray(records) || !records.length || records.length > limits.bulk)
    throw new HttpError(400, `Choose 1 to ${limits.bulk} records.`)
  const wanted = new Map<string, number>()
  for (const r of records) {
    if (!isObject(r) || typeof r.id !== 'string' || !idPattern.test(r.id) || wanted.has(r.id))
      throw new HttpError(400, 'List each record once with its id and revision.')
    wanted.set(r.id, revisionOf(r.revision))
  }
  const ids = [...wanted.keys()]
  const load = async () => {
    const rows = new Map((await findRows(ctx, object, ids)).map((r) => [r.id, r]))
    const conflicts = ids.filter((id) => {
      const row = rows.get(id)
      return !row || row.revision !== wanted.get(id) || !row.deleted_at !== (action !== 'restore')
    })
    return { rows, conflicts }
  }
  const conflict = (conflicts: string[]) =>
    json({ error: 'Some records changed or are unavailable. Nothing was saved.', conflicts }, 409)
  const { rows, conflicts } = await load()
  if (conflicts.length) return conflict(conflicts)
  const scope = rowAccess(ctx, object)[action === 'update' ? 'update' : 'delete']
  const list = ids.map((id) => rows.get(id)!)
  if (list.some((r) => !inScope(ctx, scope, r.owner_id)))
    throw new HttpError(403, `Your role cannot ${action} every chosen record.`)
  let plans: Plan[]
  if (action === 'update') {
    const edit = parseEdit(ctx, object, body)
    const linkCount = [...edit.links.values()].reduce((n, l) => n + l.add.length + l.remove.length, 0)
    if (linkCount * list.length > limits.bulkLinks)
      throw new HttpError(400, `Change up to ${limits.bulkLinks} links in one bulk edit.`)
    const links = await loadLinks(ctx, list, edit)
    plans = list.map((row) => planEdit(ctx, object, row, edit, links, 'update'))
  } else plans = list.map((row) => planState(row, action))
  const changed = new Set(plans.filter(changesSomething).map((p) => p.id))
  if (
    !preview &&
    changed.size &&
    !(await save(
      ctx,
      object,
      plans.filter((p) => changed.has(p.id)),
    ))
  )
    return conflict((await load()).conflicts)
  if (preview) {
    const described = await describe(
      ctx,
      object,
      plans.map((p) => p.changes),
    )
    return json({
      records: list.map((r, i) => ({ id: r.id, revision: r.revision, changes: described[i] })),
      changed: changed.size,
    })
  }
  return json({
    records: list.map((r) => ({ id: r.id, revision: r.revision + Number(changed.has(r.id)) })),
    changed: changed.size,
  })
}

/** Turns stored changes into what this caller may see. */
async function describe(ctx: Context, object: StoredObject, list: StoredChanges[]) {
  const fields = new Map(readableFields(ctx, object).map((f) => [f.key, f]))
  const ids = new Map<StoredField, Set<string>>()
  for (const { links = {} } of list)
    for (const [key, change] of Object.entries(links)) {
      const field = fields.get(key)
      if (!field) continue
      if (!ids.has(field)) ids.set(field, new Set())
      for (const id of [...change.added, ...change.removed]) ids.get(field)!.add(id)
    }
  const labels = new Map<string, Map<string, string>>()
  for (const [field, set] of ids) labels.set(field.key, await visibleTargets(ctx, field.config.target!, set))
  return list.map(({ values = {}, links = {} }) => {
    const out: HistoryChange[] = []
    for (const [field, [before, after]] of Object.entries(values))
      if (field === 'name' || field === 'ownerId' || fields.has(field)) out.push({ field, before, after })
    for (const [field, change] of Object.entries(links)) {
      const known = labels.get(field)
      if (!known) continue
      const items = (list: string[]) =>
        list.filter((id) => known.has(id)).map((id) => ({ id, label: known.get(id)! }))
      const added = items(change.added)
      const removed = items(change.removed)
      if (added.length || removed.length) out.push({ field, added, removed })
    }
    return out
  })
}
export async function historyPage(request: Request, ctx: Context, object: StoredObject, id: string) {
  await findRow(ctx, object, id)
  const params = new URL(request.url).searchParams
  const limit = whole(numberParam(params, 'limit'), 'limit', 30, 1, 50)
  const max = Number.MAX_SAFE_INTEGER
  const before = whole(numberParam(params, 'before'), 'revision', max, 1, max)
  const rows = await ctx.env.DB.prepare(
    `SELECT revision,action,at,actor,changes FROM collection_history
    WHERE record_id=? AND revision<? ORDER BY revision DESC LIMIT ?`,
  )
    .bind(id, before, limit + 1)
    .all<{ revision: number; action: HistoryEntry['action']; at: string; actor: string; changes: string }>()
  const page = rows.results.slice(0, limit)
  const stored = page.map((r) => JSON.parse(r.changes) as StoredChanges)
  const visible = await describe(ctx, object, stored)
  const known = new Set(['name', 'ownerId', ...readableFields(ctx, object).map((f) => f.key)])
  const skipped = stored.map((s) => (s.skipped ?? []).filter((key) => known.has(key)))
  const entries: HistoryEntry[] = page.flatMap((r, i) =>
    (r.action === 'update' || r.action === 'revert') && !visible[i].length
      ? []
      : [
          {
            revision: r.revision,
            action: r.action,
            at: r.at,
            by: r.actor,
            ...(stored[i].to ? { revertedTo: stored[i].to } : {}),
            ...(skipped[i].length ? { skipped: skipped[i] } : {}),
            changes: visible[i],
          },
        ],
  )
  return json({ entries, next: rows.results.length > limit ? page[page.length - 1].revision : null })
}

export async function revertRecord(request: Request, ctx: Context, object: StoredObject, id: string) {
  const body = await readJsonObject(request)
  only(body, ['revision', 'to', 'preview'])
  if (body.preview !== undefined && typeof body.preview !== 'boolean')
    throw new HttpError(400, 'preview must be true or false.')
  const row = await findRow(ctx, object, id)
  editable(ctx, object, row)
  if (row.deleted_at) throw new HttpError(409, 'Restore this record before reverting it.')
  if (revisionOf(body.revision) !== row.revision) throw stale()
  const to = whole(body.to, 'earlier revision', null, 1, row.revision - 1)
  const later = 'FROM collection_history WHERE record_id=? AND revision>? AND revision<=?'
  const bounds = [id, to, row.revision]
  const size = await ctx.env.DB.prepare('SELECT count(*) AS n,sum(length(changes)) AS bytes ' + later)
    .bind(...bounds)
    .first<{ n: number; bytes: number }>()
  if (!size || size.n !== row.revision - to)
    throw new HttpError(409, 'The history for this revision is incomplete.')
  if (size.n > 1_000 || size.bytes > 4_000_000)
    throw new HttpError(400, 'That revision is too far back. Revert to a more recent one first.')
  const entries = await ctx.env.DB.prepare('SELECT changes ' + later + ' ORDER BY revision DESC')
    .bind(...bounds)
    .all<{ changes: string }>()

  // Walk back from today. The oldest entry seen last decides the final state.
  const past = new Map<string, FieldValue>()
  const pastLinks = new Map<string, Map<string, boolean>>()
  for (const entry of entries.results) {
    const { values = {}, links = {} } = JSON.parse(entry.changes) as StoredChanges
    for (const [key, [before]] of Object.entries(values)) past.set(key, before)
    for (const [key, change] of Object.entries(links)) {
      if (!pastLinks.has(key)) pastLinks.set(key, new Map())
      for (const item of change.added) pastLinks.get(key)!.set(item, false)
      for (const item of change.removed) pastLinks.get(key)!.set(item, true)
    }
  }

  const edit: Edit = { values: new Map(), links: new Map() }
  const skipped: { field: string; reason: string }[] = []
  const empty: LinkState = { current: new Map(), visible: new Map() }
  // Try each field alone, so one that no longer fits does not block the rest.
  const attempt = (field: string, part: Partial<Edit>, state = empty) => {
    try {
      planEdit(ctx, object, row, { values: new Map(), links: new Map(), ...part }, state, 'revert')
      return true
    } catch (error) {
      if (!(error instanceof HttpError)) throw error
      skipped.push({ field, reason: error.message })
      return false
    }
  }
  const name = past.get('name')
  if (typeof name === 'string') edit.name = name
  if (past.has('ownerId')) {
    const ownerId = past.get('ownerId') as string | null
    if (attempt('ownerId', { ownerId })) edit.ownerId = ownerId
  }
  const data = JSON.parse(row.data) as Values
  const readOnly = 'You can only read this field.'
  const candidates: Edit['links'] = new Map()
  for (const field of readableFields(ctx, object)) {
    const writable = fieldAccess(ctx, field) === 'write'
    if (field.type === 'link') {
      const change = pastLinks.get(field.key)
      if (!change) continue
      const pick = (wanted: boolean) => [...change].filter(([, on]) => on === wanted).map(([item]) => item)
      candidates.set(field, { add: pick(true), remove: pick(false) })
    } else if (past.has(field.key)) {
      const value = past.get(field.key)!
      if (same(value, Object.hasOwn(data, field.key) ? data[field.key] : null)) continue
      if (!writable) {
        skipped.push({ field: field.key, reason: readOnly })
        continue
      }
      try {
        cleanValue(ctx, field, value)
      } catch (error) {
        if (!(error instanceof HttpError)) throw error
        skipped.push({ field: field.key, reason: error.message })
        continue
      }
      if (attempt(field.key, { values: new Map([[field, value]]) })) edit.values.set(field, value)
    }
  }
  const links = await loadLinks(ctx, [row], { links: candidates })
  for (const [field, change] of candidates) {
    const current = links.current.get(id)?.get(field.key) ?? new Map<string, boolean>()
    const visible = links.visible.get(field)!
    const add = change.add.filter((item) => !current.has(item))
    const remove = change.remove.filter((item) => current.has(item))
    if (!add.length && !remove.length) continue
    if (fieldAccess(ctx, field) !== 'write') {
      if ([...add, ...remove].some((item) => visible.has(item)))
        skipped.push({ field: field.key, reason: readOnly })
      continue
    }
    const part = { add: add.filter((i) => visible.has(i)), remove: remove.filter((i) => visible.has(i)) }
    const missing = part.add.length < add.length || part.remove.length < remove.length
    if (missing) skipped.push({ field: field.key, reason: 'Some linked items are unavailable.' })
    // Removing the current item without its predecessor would leave a single link blank.
    if (missing && field.config.multiple === false) continue
    if (attempt(field.key, { links: new Map([[field, part]]) }, links)) edit.links.set(field, part)
  }
  const plan = planEdit(ctx, object, row, edit, links, 'revert')
  const [changes] = await describe(ctx, object, [plan.changes])
  plan.changes.to = to
  const left = new Set(skipped.map((s) => s.field))
  // Hidden differences are stored for people who can see the field, and never returned here.
  const hidden = object.fields.filter((f) => fieldAccess(ctx, f) === 'none')
  const hiddenLinks = await loadLinks(ctx, [row], {
    links: new Map(hidden.filter((f) => pastLinks.has(f.key)).map((f) => [f, { add: [], remove: [] }])),
  })
  for (const { key } of hidden) {
    const current = hiddenLinks.current.get(id)?.get(key)
    if (
      (past.has(key) && !same(past.get(key), Object.hasOwn(data, key) ? data[key] : null)) ||
      [...(pastLinks.get(key) ?? [])].some(([item, on]) => on !== Boolean(current?.has(item)))
    )
      left.add(key)
  }
  if (left.size) plan.changes.skipped = [...left]
  if (!body.preview && changesSomething(plan) && !(await save(ctx, object, [plan]))) throw stale()
  return json({ record: await detail(ctx, object, id), changes, skipped })
}

export async function readRecord(ctx: Context, object: StoredObject, id: string) {
  return json({ record: await detail(ctx, object, id) })
}

export async function relatedRecords(ctx: Context, url: URL) {
  const type = url.searchParams.get('type') ?? ''
  const id = url.searchParams.get('id') ?? ''
  if (!idPattern.test(id) || !(type === 'contacts' || type === 'deals' || ctx.objects.has(type)))
    throw new HttpError(400, 'Send the type and id of a contact, deal or record.')
  if (!(await visibleTargets(ctx, type, [id])).size) throw unavailable()
  const sources = [...ctx.objects.values()].flatMap((object) => {
    const { read } = rowAccess(ctx, object)
    if (read === 'none') return []
    return readableFields(ctx, object)
      .filter((field) => field.type === 'link' && field.config.target === type)
      .map((field) => ({ object, field, all: read === 'all' }))
  })
  if (!sources.length) return json({ groups: [] })
  const rows = await ctx.env.DB.prepare(
    `SELECT object_key,field_key,id,name,total FROM (SELECT r.object_key,l.field_key,r.id,r.name,
      count(*) OVER (PARTITION BY r.object_key,l.field_key) AS total,
      row_number() OVER (PARTITION BY r.object_key,l.field_key ORDER BY r.name COLLATE NOCASE,r.id) AS n
      FROM collection_links l JOIN collection_records r ON r.id=l.record_id
      JOIN json_each(?) p ON json_extract(p.value,'$[0]')=r.object_key AND json_extract(p.value,'$[1]')=l.field_key
      WHERE l.${targetSql(ctx, type).column}=? AND r.deleted_at IS NULL
      AND (json_extract(p.value,'$[2]')=1 OR r.owner_id=?))
    WHERE n<=50 ORDER BY n`,
  )
    .bind(JSON.stringify(sources.map((s) => [s.object.key, s.field.key, Number(s.all)])), id, ctx.member.id)
    .all<{ object_key: string; field_key: string; id: string; name: string; total: number }>()
  const groups = sources.flatMap(({ object, field }): RelatedGroup[] => {
    const found = rows.results.filter((r) => r.object_key === object.key && r.field_key === field.key)
    if (!found.length) return []
    return [
      {
        object: { key: object.key, name: object.name, plural: object.plural },
        field: { key: field.key, name: field.name },
        records: found.map((r) => ({ id: r.id, label: r.name })),
        total: found[0].total,
      },
    ]
  })
  return json({ groups })
}
