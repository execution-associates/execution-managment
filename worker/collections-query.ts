import { HttpError, isObject } from './http'
import {
  collectionLimits as limits,
  filterOps,
  sortable,
  systemFields,
  type FieldType,
  type FilterOp,
  type RecordFilter,
  type RecordQuery,
} from '../src/collections-model'
import { cleanDate, cleanDatetime } from './collections-values'
import {
  only,
  readableFields,
  rowAccess,
  scopeSql,
  targetSql,
  whole,
  type Context,
  type Guard,
  type StoredField,
  type StoredObject,
} from './collections-store'

/*
 * Requests never contribute SQL. Columns come from this map, and field keys, values and JSON
 * paths are bound parameters.
 */
const columns: Record<string, string> = {
  name: 'r.name',
  ownerId: 'r.owner_id',
  createdAt: 'r.created_at',
  updatedAt: 'r.updated_at',
}
interface Reference extends Guard {
  type: FieldType
  path: string
  field?: StoredField
}
function reference(ctx: Context, object: StoredObject, name: unknown): Reference {
  if (typeof name === 'string') {
    if (Object.hasOwn(systemFields, name))
      return { type: systemFields[name], sql: columns[name], params: [], path: '' }
    const field = readableFields(ctx, object).find((f) => f.key === name)
    if (field) {
      const path = '$.' + field.key
      return { type: field.type, sql: 'json_extract(r.data,?)', params: [path], path, field }
    }
  }
  // A hidden field answers exactly like one that does not exist.
  throw new HttpError(400, `Unknown field "${String(name).slice(0, 60)}".`)
}
// SQLite's lower() only folds ASCII, so the search text must be folded the same way.
const lower = (text: string) => text.replace(/[A-Z]/g, (c) => c.toLowerCase())
const compare: Partial<Record<FilterOp, string>> = { eq: '=', gt: '>', gte: '>=', lt: '<', lte: '<=' }

function condition(ctx: Context, object: StoredObject, input: unknown): Guard {
  if (!isObject(input)) throw new HttpError(400, 'Check the filters.')
  only(input, ['field', 'op', 'value'])
  const { op, value } = input as unknown as RecordFilter
  const ref = reference(ctx, object, input.field)
  const { type, sql: x, params, path } = ref
  const bad = () => new HttpError(400, `Check the filter on "${String(input.field)}".`)
  if (!filterOps[type].includes(op)) throw bad()
  const text = () => {
    if (typeof value !== 'string' || !value || value.length > 1_000) throw bad()
    return value
  }
  const result = (sql: string, ...values: unknown[]): Guard => ({ sql, params: values })

  if (type === 'link') {
    const t = targetSql(ctx, ref.field!.config.target!)
    const linked = `EXISTS(SELECT 1 FROM collection_links l JOIN ${t.table} t ON t.id=l.${t.column}
      WHERE l.record_id=r.id AND l.field_key=? AND ${t.sql}`
    const base = [ref.field!.key, ...t.params]
    if (op === 'empty') return result(`NOT ${linked})`, ...base)
    if (op === 'not_empty') return result(`${linked})`, ...base)
    return result(`${op === 'contains' ? '' : 'NOT '}${linked} AND t.id=?)`, ...base, text())
  }
  if (op === 'empty') return result(`${x} IS NULL`, ...params)
  if (op === 'not_empty') return result(`${x} IS NOT NULL`, ...params)
  if (type === 'multiSelect')
    return result(
      `${op === 'contains' ? '' : 'NOT '}EXISTS(SELECT 1 FROM json_each(r.data,?) v WHERE v.value=?)`,
      path,
      text(),
    )
  if (type === 'boolean') {
    if (typeof value !== 'boolean') throw bad()
    return result(`coalesce(${x},0)=?`, ...params, Number(value))
  }
  if (op === 'in') {
    if (
      !Array.isArray(value) ||
      !value.length ||
      value.length > 100 ||
      value.some((v) => typeof v !== 'string')
    )
      throw bad()
    return result(`coalesce(${x} IN (SELECT value FROM json_each(?)),0)`, ...params, JSON.stringify(value))
  }
  if (type === 'select' || type === 'member')
    return result(`${x} ${op === 'eq' ? 'IS' : 'IS NOT'} ?`, ...params, text())
  if (type === 'number' || type === 'currency' || type === 'date' || type === 'datetime') {
    const wanted =
      type === 'date'
        ? cleanDate(value)
        : type === 'datetime'
          ? cleanDatetime(value)
          : typeof value === 'number' && Number.isFinite(value)
            ? value
            : undefined
    if (wanted === undefined) throw bad()
    if (op === 'neq') return result(`${x} IS NOT ?`, ...params, wanted)
    return result(`coalesce(${x}${compare[op]}?,0)`, ...params, wanted)
  }
  const wanted = lower(text().trim())
  if (!wanted) throw bad()
  const y = `lower(coalesce(${x},''))`
  if (op === 'eq' || op === 'neq') return result(`${y}${op === 'eq' ? '=' : '<>'}?`, ...params, wanted)
  if (op === 'starts') return result(`instr(${y},?)=1`, ...params, wanted)
  return result(`instr(${y},?)${op === 'contains' ? '>' : '='}0`, ...params, wanted)
}

function ordering(ctx: Context, object: StoredObject, input: unknown): Guard {
  if (input === undefined) return { sql: 'r.updated_at DESC,r.id', params: [] }
  if (!isObject(input)) throw new HttpError(400, 'Check the sort order.')
  only(input, ['field', 'dir'])
  if (input.dir !== undefined && input.dir !== 'asc' && input.dir !== 'desc')
    throw new HttpError(400, 'Sort direction is asc or desc.')
  const ref = reference(ctx, object, input.field)
  if (!sortable(ref.type)) throw new HttpError(400, 'This field cannot be sorted.')
  let { sql, params } = ref
  if (ref.type === 'select' || ref.type === 'member') {
    // Sort by what people see: option order, or the member's name.
    const order =
      ref.type === 'select'
        ? (ref.field?.config.options ?? []).map((o) => o.value)
        : [...ctx.auth.state.workspace.members].sort((a, b) => a.name.localeCompare(b.name)).map((m) => m.id)
    params = [JSON.stringify(order), ...params]
    sql = `(SELECT o.key FROM json_each(?) o WHERE o.value=${sql})`
  } else if (ref.type === 'boolean') sql = `coalesce(${sql},0)`
  const dir = input.dir === 'desc' ? 'DESC' : 'ASC'
  if (ref.field || input.field === 'ownerId')
    return { sql: `${sql} IS NULL,${sql} COLLATE NOCASE ${dir},r.id`, params: [...params, ...params] }
  return { sql: `${sql}${input.field === 'name' ? ' COLLATE NOCASE' : ''} ${dir},r.id`, params }
}

export function planQuery(ctx: Context, object: StoredObject, body: Record<string, unknown>) {
  only(body, ['q', 'match', 'filters', 'sort', 'offset', 'limit', 'deleted'])
  const { q, match, filters, deleted } = body as RecordQuery
  if (q !== undefined && (typeof q !== 'string' || q.length > 200))
    throw new HttpError(400, 'Search for up to 200 characters.')
  if (match !== undefined && match !== 'all' && match !== 'any')
    throw new HttpError(400, 'match is all or any.')
  if (deleted !== undefined && typeof deleted !== 'boolean')
    throw new HttpError(400, 'deleted must be true or false.')
  if (filters !== undefined && (!Array.isArray(filters) || filters.length > limits.filters))
    throw new HttpError(400, `Use up to ${limits.filters} filters.`)
  const access = rowAccess(ctx, object)
  const where: Guard[] = [
    { sql: 'r.object_key=?', params: [object.key] },
    { sql: `r.deleted_at IS ${deleted ? 'NOT ' : ''}NULL`, params: [] },
    scopeSql(ctx, deleted ? access.delete : access.read, 'r'),
  ]
  const wanted = lower(q?.trim() ?? '')
  if (wanted) {
    const keys = readableFields(ctx, object)
      .filter((f) => ['text', 'longText', 'email', 'phone', 'url'].includes(f.type))
      .map((f) => f.key)
    where.push({
      sql: `instr(lower(r.name),?)>0 OR EXISTS(SELECT 1 FROM json_each(r.data) v
        WHERE v.key IN (SELECT value FROM json_each(?)) AND instr(lower(v.value),?)>0)`,
      params: [wanted, JSON.stringify(keys), wanted],
    })
  }
  const parts = (filters ?? []).map((f) => condition(ctx, object, f))
  if (parts.length)
    where.push({
      sql: parts.map((p) => '(' + p.sql + ')').join(match === 'any' ? ' OR ' : ' AND '),
      params: parts.flatMap((p) => p.params),
    })
  return {
    where: where.map((w) => '(' + w.sql + ')').join(' AND '),
    params: where.flatMap((w) => w.params),
    order: ordering(ctx, object, body.sort),
    offset: whole(body.offset, 'offset', 0, 0, 10_000_000),
    limit: whole(body.limit, 'limit', 50, 1, limits.page),
  }
}
