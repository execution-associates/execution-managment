import { canAccess, type AuthContext, type Env } from './platform'
import { HttpError } from './http'
import type { Member } from '../src/model'
import {
  defaultRowAccess,
  type AccessMap,
  type FieldAccess,
  type FieldDef,
  type FieldOption,
  type FieldType,
  type ObjectDef,
  type RowAccess,
  type RowScope,
} from '../src/collections-model'

/** Trusted server-side SQL only, checked inside the same batch as each write. */
export interface Guard {
  sql: string
  params: unknown[]
}
/** Narrows built-in link targets below the member's own access. false hides the type. */
export interface Builtins {
  contacts?: boolean
  deals?: boolean
}
export interface StoredField {
  key: string
  name: string
  type: FieldType
  help: string
  required: boolean
  config: { options?: FieldOption[]; currency?: string; target?: string; multiple?: boolean }
  access: AccessMap<FieldAccess>
  position: number
  archived: boolean
}
export interface StoredObject {
  key: string
  name: string
  plural: string
  description: string
  icon: string
  nameLabel: string
  access: AccessMap<RowAccess>
  revision: number
  archived: boolean
  fields: StoredField[]
}
export interface Context {
  env: Env
  auth: AuthContext
  member: Member
  admin: boolean
  guard?: Guard
  builtins?: Builtins
  objects: Map<string, StoredObject>
}

export const unavailable = () => new HttpError(404, 'This record or object is unavailable.')
export const stale = () => new HttpError(409, 'This changed or your access did. Reload before saving.')

type ObjectRow = {
  key: string
  name: string
  plural: string
  description: string
  icon: string
  name_label: string
  access: string
  revision: number
  archived_at: string | null
}
type FieldRow = {
  object_key: string
  key: string
  name: string
  type: FieldType
  help: string
  required: number
  config: string
  access: string
  position: number
  archived_at: string | null
}
export async function openContext(
  env: Env,
  auth: AuthContext,
  guard?: Guard,
  builtins?: Builtins,
): Promise<Context> {
  const [objects, fields] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM collection_objects ORDER BY plural COLLATE NOCASE,key'),
    env.DB.prepare('SELECT * FROM collection_fields ORDER BY object_key,position,key'),
  ])
  const map = new Map<string, StoredObject>()
  for (const o of objects.results as ObjectRow[])
    map.set(o.key, {
      key: o.key,
      name: o.name,
      plural: o.plural,
      description: o.description,
      icon: o.icon,
      nameLabel: o.name_label,
      access: JSON.parse(o.access),
      revision: o.revision,
      archived: o.archived_at !== null,
      fields: [],
    })
  for (const f of fields.results as FieldRow[])
    map.get(f.object_key)?.fields.push({
      key: f.key,
      name: f.name,
      type: f.type,
      help: f.help,
      required: f.required === 1,
      config: JSON.parse(f.config),
      access: JSON.parse(f.access),
      position: f.position,
      archived: f.archived_at !== null,
    })
  return {
    env,
    auth,
    member: auth.member,
    admin: auth.member.role === 'admin',
    guard,
    builtins,
    objects: map,
  }
}

function entry<T>(member: Member, map: AccessMap<T>): T | undefined {
  if (member.customRoleId && Object.hasOwn(map, member.customRoleId)) return map[member.customRoleId]
  return Object.hasOwn(map, member.role) ? map[member.role] : undefined
}
const none: RowAccess = { read: 'none', create: false, update: 'none', delete: 'none' }
export function rowAccess(ctx: Context, object: StoredObject): RowAccess {
  if (object.archived || !ctx.member.active) return none
  if (ctx.admin) return { read: 'all', create: true, update: 'all', delete: 'all' }
  return entry(ctx.member, object.access) ?? defaultRowAccess[ctx.member.role as 'member' | 'manager'] ?? none
}
export const inScope = (ctx: Context, scope: RowScope, ownerId: string | null) =>
  scope === 'all' || (scope === 'own' && ownerId === ctx.member.id)
export function scopeSql(ctx: Context, scope: RowScope, alias: string): Guard {
  if (scope === 'all') return { sql: '1=1', params: [] }
  if (scope === 'own') return { sql: alias + '.owner_id=?', params: [ctx.member.id] }
  return { sql: '1=0', params: [] }
}

export function targetReadable(ctx: Context, target: string) {
  if (target === 'contacts') return ctx.builtins?.contacts !== false && canAccess(ctx.member, 'Contacts')
  if (target === 'deals') return ctx.builtins?.deals !== false && canAccess(ctx.member, 'Pipeline')
  const object = ctx.objects.get(target)
  // Administrators keep seeing the field definition while its target object is archived.
  return Boolean(object && (ctx.admin || rowAccess(ctx, object).read !== 'none'))
}
export function fieldAccess(ctx: Context, field: StoredField): FieldAccess {
  if (field.archived || (field.type === 'link' && !targetReadable(ctx, field.config.target!))) return 'none'
  return ctx.admin ? 'write' : (entry(ctx.member, field.access) ?? 'write')
}
export const readableFields = (ctx: Context, object: StoredObject) =>
  object.fields.filter((f) => fieldAccess(ctx, f) !== 'none')

/** The items of a link target that this caller may open. */
export interface TargetSql extends Guard {
  table: string
  column: 'contact_id' | 'deal_id' | 'target_record_id'
  label: string
}
export function targetSql(ctx: Context, target: string): TargetSql {
  const readable = targetReadable(ctx, target)
  if (target === 'contacts')
    return {
      table: 'crm_contacts',
      column: 'contact_id',
      label: 't.name',
      sql: readable ? '1=1' : '1=0',
      params: [],
    }
  if (target === 'deals')
    return {
      table: 'crm_deals',
      column: 'deal_id',
      label: "json_extract(t.data,'$.title')",
      ...(readable
        ? scopeSql(ctx, ctx.member.role === 'member' ? 'own' : 'all', 't')
        : { sql: '1=0', params: [] }),
    }
  const object = ctx.objects.get(target)
  const scope = scopeSql(ctx, object ? rowAccess(ctx, object).read : 'none', 't')
  return {
    table: 'collection_records',
    column: 'target_record_id',
    label: 't.name',
    sql: 't.object_key=? AND t.deleted_at IS NULL AND ' + scope.sql,
    params: [target, ...scope.params],
  }
}
export async function visibleTargets(ctx: Context, target: string, ids: Iterable<string>) {
  const list = [...new Set(ids)]
  if (!list.length) return new Map<string, string>()
  const t = targetSql(ctx, target)
  const rows = await ctx.env.DB.prepare(
    `SELECT t.id,${t.label} AS label FROM ${t.table} t WHERE t.id IN (SELECT value FROM json_each(?)) AND ${t.sql}`,
  )
    .bind(JSON.stringify(list), ...t.params)
    .all<{ id: string; label: string }>()
  return new Map(rows.results.map((r) => [r.id, r.label ?? '']))
}

export function defineField(ctx: Context, field: StoredField): FieldDef {
  const { options, currency, target, multiple } = field.config
  return {
    key: field.key,
    name: field.name,
    type: field.type,
    help: field.help,
    required: field.required,
    ...(options ? { options } : {}),
    ...(currency ? { currency } : {}),
    ...(target ? { target, multiple: multiple !== false } : {}),
    editable: fieldAccess(ctx, field) === 'write',
    archived: field.archived,
    ...(ctx.admin ? { access: field.access } : {}),
  }
}
export function defineObject(ctx: Context, object: StoredObject, archived = false): ObjectDef {
  return {
    key: object.key,
    name: object.name,
    plural: object.plural,
    description: object.description,
    icon: object.icon,
    nameLabel: object.nameLabel,
    revision: object.revision,
    archived: object.archived,
    fields: object.fields
      .filter((f) => (archived && ctx.admin && f.archived) || fieldAccess(ctx, f) !== 'none')
      .map((f) => defineField(ctx, f)),
    can: { ...rowAccess(ctx, object), manage: ctx.admin },
    ...(ctx.admin ? { access: object.access } : {}),
  }
}

export const written = 'EXISTS(SELECT 1 FROM collection_writes WHERE id=?)'
/**
 * Runs statements as one transaction, only when every condition still holds. D1 has no
 * interactive transactions, so a marker row carries the decision to the later statements.
 */
export async function commit(
  ctx: Context,
  object: StoredObject | null,
  conditions: Guard[],
  statements: (writeId: string) => D1PreparedStatement[],
) {
  const { env, member, auth } = ctx
  const id = crypto.randomUUID()
  const all: Guard[] = [
    {
      sql: `EXISTS(SELECT 1 FROM workspace_state w,json_each(w.document,'$.members') m WHERE w.id=1
        AND json_extract(m.value,'$.id')=? AND json_extract(m.value,'$.active')=1
        AND json_extract(m.value,'$.role')=? AND coalesce(json_extract(m.value,'$.customRoleId'),'')=?
        AND (json_extract(m.value,'$.role')='admin'
          OR EXISTS(SELECT 1 FROM json_each(m.value,'$.access') a WHERE a.value='Contacts')))`,
      params: [member.id, member.role, member.customRoleId ?? ''],
    },
    ...conditions,
  ]
  if (auth.sessionHash)
    all.push({
      sql: 'EXISTS(SELECT 1 FROM member_sessions WHERE token_hash=? AND revoked_at IS NULL AND expires_at>?)',
      params: [auth.sessionHash, new Date().toISOString()],
    })
  if (object)
    all.push({
      sql: 'EXISTS(SELECT 1 FROM collection_objects WHERE key=? AND revision=?)',
      params: [object.key, object.revision],
    })
  if (ctx.guard) all.push(ctx.guard)
  const result = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO collection_writes(id) SELECT ? WHERE ${all.map((c) => '(' + c.sql + ')').join(' AND ')} RETURNING id`,
    ).bind(id, ...all.flatMap((c) => c.params)),
    ...statements(id),
    env.DB.prepare('DELETE FROM collection_writes WHERE id=?').bind(id),
  ])
  return result[0].results.length === 1
}

/** Splits rows into JSON arrays below D1's 2 MB value limit. */
export function chunks(rows: unknown[], limit = 900_000) {
  const out: string[] = []
  let part: string[] = []
  let size = 0
  for (const row of rows) {
    const text = JSON.stringify(row)
    const bytes = new TextEncoder().encode(text).length + 1
    if (part.length && size + bytes > limit) {
      out.push('[' + part.join(',') + ']')
      part = []
      size = 0
    }
    part.push(text)
    size += bytes
  }
  if (part.length) out.push('[' + part.join(',') + ']')
  return out
}

export const idPattern = /^[\w.-]{1,100}$/
export function only(body: Record<string, unknown>, keys: string[]) {
  const extra = Object.keys(body).find((k) => !keys.includes(k))
  if (extra !== undefined) throw new HttpError(400, `Unknown property "${extra.slice(0, 60)}".`)
}
export function whole(value: unknown, name: string, fallback: number | null, min: number, max: number) {
  if (value === undefined && fallback !== null) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max)
    throw new HttpError(400, `Enter a valid ${name}.`)
  return value
}
export const revisionOf = (value: unknown) => whole(value, 'revision', null, 1, Number.MAX_SAFE_INTEGER)
/** Reads an integer query parameter, treating a missing one as undefined. */
export const numberParam = (params: URLSearchParams, name: string) =>
  params.has(name) ? Number(params.get(name) || NaN) : undefined
export const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
