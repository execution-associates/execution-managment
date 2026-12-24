import { HttpError, isObject, json, readJsonObject } from './http'
import {
  collectionLimits as limits,
  defaultRowAccess,
  fieldTypes,
  type AccessMap,
  type AuditEntry,
  type FieldAccess,
  type FieldOption,
  type FieldType,
  type RowAccess,
} from '../src/collections-model'
import { cleanText } from './collections-values'
import {
  commit,
  defineObject,
  numberParam,
  only,
  openContext,
  revisionOf,
  same,
  stale,
  targetReadable,
  unavailable,
  whole,
  written,
  type Context,
  type Guard,
  type StoredField,
  type StoredObject,
} from './collections-store'

const keyPattern = /^[a-z][a-z0-9_]{0,39}$/
const reservedObjects = ['contacts', 'deals', 'members', 'related']
const reservedFields = ['id', 'name', 'revision', 'constructor']

function admin(ctx: Context) {
  if (!ctx.admin) throw new HttpError(403, 'Only administrators can change objects and fields.')
}
function chooseKey(
  input: unknown,
  label: string,
  fallback: string,
  taken: (key: string) => boolean,
  reserved: string[],
) {
  if (input !== undefined) {
    if (typeof input !== 'string' || !keyPattern.test(input) || reserved.includes(input))
      throw new HttpError(
        400,
        'Keys use lowercase letters, numbers and underscores, and start with a letter.',
      )
    if (taken(input))
      throw new HttpError(409, `The key "${input}" is already used, possibly by an archived item.`)
    return input
  }
  const slug = label
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^[_0-9]+|_+$/g, '')
    .slice(0, 34)
  const base = slug || fallback
  for (let n = 1; ; n++) {
    const key = n === 1 ? base : base + '_' + n
    if (!taken(key) && !reserved.includes(key)) return key
  }
}
function bool(value: unknown, name: string) {
  if (typeof value !== 'boolean') throw new HttpError(400, `${name} must be true or false.`)
  return value
}

function roleEntries(ctx: Context, value: unknown, stored: AccessMap<unknown>) {
  if (!isObject(value)) throw new HttpError(400, 'Access must be listed by role.')
  const known = new Set([
    'member',
    'manager',
    ...(ctx.auth.state.workspace.customRoles ?? []).map((r) => r.id),
  ])
  return Object.entries(value).map(([role, rule]) => {
    // A deleted custom role may still be stored, and sending it back is harmless.
    if (!known.has(role) && !Object.hasOwn(stored, role))
      throw new HttpError(400, `Unknown role "${role.slice(0, 60)}".`)
    return [role, rule] as const
  })
}
function parseRowAccess(
  ctx: Context,
  value: unknown,
  stored: AccessMap<RowAccess> = {},
): AccessMap<RowAccess> {
  const rank = ['none', 'own', 'all']
  const rules = roleEntries(ctx, value, stored).map(([role, rule]) => {
    if (!isObject(rule)) throw new HttpError(400, 'Check the record access rules.')
    only(rule, ['read', 'create', 'update', 'delete'])
    const [read, update, remove] = [rule.read, rule.update, rule.delete].map((s) => rank.indexOf(s as string))
    if (read < 0 || update < 0 || remove < 0) throw new HttpError(400, 'Record access is none, own or all.')
    const create = bool(rule.create, 'create')
    if (update > read || remove > read || (create && !read))
      throw new HttpError(400, 'A role must be able to read the records it creates, updates or deletes.')
    return [
      role,
      { read: rank[read], create, update: rank[update], delete: rank[remove] } as RowAccess,
    ] as const
  })
  return { ...defaultRowAccess, ...Object.fromEntries(rules) }
}
function parseFieldAccess(ctx: Context, value: unknown, stored: AccessMap<FieldAccess> = {}) {
  return Object.fromEntries(
    roleEntries(ctx, value, stored).map(([role, rule]) => {
      if (rule !== 'none' && rule !== 'read' && rule !== 'write')
        throw new HttpError(400, 'Field access is none, read or write.')
      return [role, rule]
    }),
  ) as AccessMap<FieldAccess>
}
function parseOptions(value: unknown): FieldOption[] {
  if (!Array.isArray(value) || !value.length || value.length > limits.options)
    throw new HttpError(400, `Add 1 to ${limits.options} options.`)
  const values = new Set<string>()
  const labels = new Set<string>()
  return value.map((o) => {
    if (!isObject(o)) throw new HttpError(400, 'Each option needs a value and a label.')
    only(o, ['value', 'label', 'color'])
    const option: FieldOption = {
      value: cleanText(o.value, 'an option value', 100, true),
      label: cleanText(o.label, 'an option label', 100, true),
    }
    if (o.color !== undefined && o.color !== '') {
      if (typeof o.color !== 'string' || !/^(#[0-9a-f]{6}|[a-z]{1,20})$/i.test(o.color))
        throw new HttpError(400, 'Use a color name or a hex color such as #2255aa.')
      option.color = o.color
    }
    if (values.has(option.value) || labels.has(option.label.toLowerCase()))
      throw new HttpError(400, 'Option values and labels must be unique.')
    values.add(option.value)
    labels.add(option.label.toLowerCase())
    return option
  })
}
function parseCurrency(value: unknown) {
  if (typeof value !== 'string' || !/^[A-Z]{3}$/.test(value))
    throw new HttpError(400, 'Use a three-letter currency code such as USD.')
  return value
}
function parseField(ctx: Context, objectKey: string, siblings: StoredField[], input: unknown): StoredField {
  if (!isObject(input)) throw new HttpError(400, 'Check the field definition.')
  only(input, [
    'key',
    'name',
    'type',
    'help',
    'required',
    'options',
    'currency',
    'target',
    'multiple',
    'access',
  ])
  const type = input.type as FieldType
  if (!fieldTypes.includes(type)) throw new HttpError(400, 'Choose a field type.')
  const name = cleanText(input.name, 'a field name', 80, true)
  checkName(siblings, name)
  const choice = type === 'select' || type === 'multiSelect'
  if (
    (input.options !== undefined && !choice) ||
    (input.currency !== undefined && type !== 'currency') ||
    ((input.target !== undefined || input.multiple !== undefined) && type !== 'link')
  )
    throw new HttpError(400, `${name}: a setting does not apply to this field type.`)
  const config: StoredField['config'] = {}
  if (choice) config.options = parseOptions(input.options)
  if (type === 'currency') config.currency = parseCurrency(input.currency ?? 'USD')
  if (type === 'link') {
    const target = input.target
    if (
      typeof target !== 'string' ||
      (target !== objectKey && (!targetReadable(ctx, target) || (ctx.objects.get(target)?.archived ?? false)))
    )
      throw new HttpError(400, `${name}: link to contacts, deals or an existing object.`)
    config.target = target
    config.multiple = input.multiple === undefined ? true : bool(input.multiple, 'multiple')
    if (siblings.filter((f) => f.type === 'link').length >= limits.linkFields)
      throw new HttpError(400, `An object can have up to ${limits.linkFields} link fields.`)
  }
  if (siblings.length >= limits.fields)
    throw new HttpError(400, `An object can have up to ${limits.fields} fields, including archived ones.`)
  return {
    key: chooseKey(input.key, name, 'field', (k) => siblings.some((f) => f.key === k), reservedFields),
    name,
    type,
    help: input.help === undefined ? '' : cleanText(input.help, 'Help', 500),
    required: input.required === undefined ? false : bool(input.required, 'required'),
    config,
    access: input.access === undefined ? {} : parseFieldAccess(ctx, input.access),
    position: Math.max(-1, ...siblings.map((f) => f.position)) + 1,
    archived: false,
  }
}
function checkName(siblings: StoredField[], name: string, self?: StoredField) {
  if (siblings.some((f) => f !== self && !f.archived && f.name.toLowerCase() === name.toLowerCase()))
    throw new HttpError(409, `A field named "${name}" already exists.`)
}

const insertFields = (ctx: Context, objectKey: string, fields: StoredField[], writeId: string) =>
  ctx.env.DB.prepare(
    `INSERT INTO collection_fields(object_key,key,name,type,help,required,config,access,position)
    SELECT ?,json_extract(value,'$.key'),json_extract(value,'$.name'),json_extract(value,'$.type'),
    json_extract(value,'$.help'),json_extract(value,'$.required'),json_extract(value,'$.config'),
    json_extract(value,'$.access'),json_extract(value,'$.position') FROM json_each(?) WHERE ${written}`,
  ).bind(objectKey, JSON.stringify(fields), writeId)

type Changes = AuditEntry['changes']
export const auditEntry = (
  ctx: Context,
  objectKey: string,
  action: AuditEntry['action'],
  subject: string | null,
  changes: Changes,
  writeId: string,
) =>
  ctx.env.DB.prepare(
    `INSERT INTO collection_audit(object_key,at,actor,action,subject,changes) SELECT ?,?,?,?,?,? WHERE ${written}`,
  ).bind(
    objectKey,
    new Date().toISOString(),
    ctx.member.id,
    action,
    subject,
    JSON.stringify(changes),
    writeId,
  )

function difference(before: object, after: object): Changes {
  const old = before as Record<string, unknown>
  return Object.fromEntries(
    Object.entries(after)
      .filter(([key, value]) => !same(old[key], value))
      .map(([key, value]) => [key, [old[key] ?? null, value ?? null]]),
  )
}

async function saved(ctx: Context, key: string, status = 200) {
  const next = await openContext(ctx.env, ctx.auth, ctx.guard, ctx.builtins)
  const object = next.objects.get(key)
  if (!object) throw stale()
  return json({ object: defineObject(next, object) }, status)
}

export async function createObject(request: Request, ctx: Context) {
  admin(ctx)
  const body = await readJsonObject(request, 500_000)
  only(body, ['key', 'name', 'plural', 'description', 'icon', 'nameLabel', 'access', 'fields'])
  if (ctx.objects.size >= limits.objects)
    throw new HttpError(400, `A workspace can have up to ${limits.objects} objects, including archived ones.`)
  const name = cleanText(body.name, 'an object name', 80, true)
  const plural = body.plural === undefined ? name + 's' : cleanText(body.plural, 'a plural name', 80, true)
  const key = chooseKey(body.key, plural, 'object', (k) => ctx.objects.has(k), reservedObjects)
  const access = body.access === undefined ? defaultRowAccess : parseRowAccess(ctx, body.access)
  if (body.fields !== undefined && !Array.isArray(body.fields))
    throw new HttpError(400, 'Fields must be a list.')
  const fields: StoredField[] = []
  for (const input of (body.fields as unknown[] | undefined) ?? [])
    fields.push(parseField(ctx, key, fields, input))
  const description = body.description === undefined ? '' : cleanText(body.description, 'Description', 1_000)
  const icon = body.icon === undefined ? '' : cleanText(body.icon, 'Icon', 40)
  const label = body.nameLabel === undefined ? 'Name' : cleanText(body.nameLabel, 'a name label', 80, true)
  const now = new Date().toISOString()
  const done = await commit(
    ctx,
    null,
    [{ sql: 'NOT EXISTS(SELECT 1 FROM collection_objects WHERE key=?)', params: [key] }],
    (writeId) => [
      ctx.env.DB.prepare(
        `INSERT INTO collection_objects(key,name,plural,description,icon,name_label,access,created_at)
        SELECT ?,?,?,?,?,?,?,? WHERE ${written}`,
      ).bind(key, name, plural, description, icon, label, JSON.stringify(access), now, writeId),
      insertFields(ctx, key, fields, writeId),
      auditEntry(
        ctx,
        key,
        'object.create',
        null,
        difference({}, { name, plural, access, fields: fields.map((f) => f.key) }),
        writeId,
      ),
    ],
  )
  if (!done) throw stale()
  return saved(ctx, key, 201)
}

export async function changeObject(request: Request, ctx: Context, object: StoredObject) {
  admin(ctx)
  const url = new URL(request.url)
  const body: Record<string, unknown> =
    request.method === 'DELETE'
      ? { revision: numberParam(url.searchParams, 'revision'), archived: true }
      : await readJsonObject(request, 200_000)
  only(body, [
    'revision',
    'name',
    'plural',
    'description',
    'icon',
    'nameLabel',
    'access',
    'fieldOrder',
    'archived',
  ])
  if (revisionOf(body.revision) !== object.revision) throw stale()
  if (request.method === 'PATCH' && body.archived !== undefined && body.archived !== false)
    throw new HttpError(400, 'Use DELETE to archive an object.')
  const before = {
    name: object.name,
    plural: object.plural,
    description: object.description,
    icon: object.icon,
    nameLabel: object.nameLabel,
    access: object.access,
    archived: object.archived,
  }
  const after = {
    name: body.name === undefined ? before.name : cleanText(body.name, 'an object name', 80, true),
    plural: body.plural === undefined ? before.plural : cleanText(body.plural, 'a plural name', 80, true),
    description:
      body.description === undefined ? before.description : cleanText(body.description, 'Description', 1_000),
    icon: body.icon === undefined ? before.icon : cleanText(body.icon, 'Icon', 40),
    nameLabel:
      body.nameLabel === undefined ? before.nameLabel : cleanText(body.nameLabel, 'a name label', 80, true),
    access: body.access === undefined ? before.access : parseRowAccess(ctx, body.access, before.access),
    archived: body.archived === undefined ? before.archived : body.archived === true,
  }
  const changes = difference(before, after)
  let order: string[] | undefined
  if (body.fieldOrder !== undefined) {
    const active = object.fields.filter((f) => !f.archived).map((f) => f.key)
    const list = body.fieldOrder
    if (!Array.isArray(list) || list.length !== active.length || !active.every((k) => list.includes(k)))
      throw new HttpError(400, 'List every current field once to change the order.')
    if (!same(active, list)) {
      order = list as string[]
      changes.fieldOrder = [active, order]
    }
  }
  if (!Object.keys(changes).length) return saved(ctx, object.key)
  const action = !changes.archived ? 'object.update' : after.archived ? 'object.archive' : 'object.restore'
  const done = await commit(ctx, object, [], (writeId) => [
    ctx.env.DB.prepare(
      `UPDATE collection_objects SET name=?,plural=?,description=?,icon=?,name_label=?,access=?,archived_at=?,
      revision=revision+1 WHERE key=? AND ${written}`,
    ).bind(
      after.name,
      after.plural,
      after.description,
      after.icon,
      after.nameLabel,
      JSON.stringify(after.access),
      after.archived ? new Date().toISOString() : null,
      object.key,
      writeId,
    ),
    ...(order
      ? [
          ctx.env.DB.prepare(
            `UPDATE collection_fields SET position=o.key FROM json_each(?) o
            WHERE collection_fields.object_key=? AND collection_fields.key=o.value AND ${written}`,
          ).bind(JSON.stringify(order), object.key, writeId),
        ]
      : []),
    auditEntry(ctx, object.key, action, null, changes, writeId),
  ])
  if (!done) throw stale()
  return saved(ctx, object.key)
}

const bump = (ctx: Context, object: StoredObject, writeId: string) =>
  ctx.env.DB.prepare(`UPDATE collection_objects SET revision=revision+1 WHERE key=? AND ${written}`).bind(
    object.key,
    writeId,
  )

export async function createField(request: Request, ctx: Context, object: StoredObject) {
  admin(ctx)
  const { revision, ...input } = await readJsonObject(request, 100_000)
  if (revisionOf(revision) !== object.revision || object.archived) throw stale()
  const field = parseField(ctx, object.key, object.fields, input)
  const { name, type, config, access, required } = field
  const done = await commit(ctx, object, [], (writeId) => [
    insertFields(ctx, object.key, [field], writeId),
    bump(ctx, object, writeId),
    auditEntry(
      ctx,
      object.key,
      'field.create',
      field.key,
      difference({}, { name, type, required, access, ...config }),
      writeId,
    ),
  ])
  if (!done) throw stale()
  return saved(ctx, object.key, 201)
}

export async function changeField(request: Request, ctx: Context, object: StoredObject, key: string) {
  admin(ctx)
  const field = object.fields.find((f) => f.key === key)
  if (!field) throw unavailable()
  const body: Record<string, unknown> =
    request.method === 'DELETE'
      ? { revision: numberParam(new URL(request.url).searchParams, 'revision'), archived: true }
      : await readJsonObject(request, 100_000)
  only(body, ['revision', 'name', 'help', 'required', 'options', 'currency', 'access', 'archived'])
  if (revisionOf(body.revision) !== object.revision || object.archived) throw stale()
  if (request.method === 'PATCH' && body.archived !== undefined && body.archived !== false)
    throw new HttpError(400, 'Use DELETE to archive a field.')
  if (body.options !== undefined && !field.config.options)
    throw new HttpError(400, 'This field type has no options.')
  if (body.currency !== undefined && field.type !== 'currency')
    throw new HttpError(400, 'This field type has no currency.')
  const before = {
    name: field.name,
    help: field.help,
    required: field.required,
    access: field.access,
    archived: field.archived,
    config: field.config,
  }
  const after = {
    name: body.name === undefined ? before.name : cleanText(body.name, 'a field name', 80, true),
    help: body.help === undefined ? before.help : cleanText(body.help, 'Help', 500),
    required: body.required === undefined ? before.required : bool(body.required, 'required'),
    access: body.access === undefined ? before.access : parseFieldAccess(ctx, body.access, before.access),
    archived: body.archived === undefined ? before.archived : body.archived === true,
    config: {
      ...before.config,
      ...(body.options === undefined ? {} : { options: parseOptions(body.options) }),
      ...(body.currency === undefined ? {} : { currency: parseCurrency(body.currency) }),
    },
  }
  if (!after.archived) checkName(object.fields, after.name, field)
  const changes = {
    ...difference({ ...before, config: undefined }, { ...after, config: undefined }),
    ...difference(before.config, after.config),
  }
  if (!Object.keys(changes).length) return saved(ctx, object.key)
  const conditions: Guard[] = []
  const removed = (before.config.options ?? [])
    .map((o) => o.value)
    .filter((v) => !after.config.options?.some((o) => o.value === v))
  if (removed.length) {
    // json_each reads a select value as one row and a multiSelect value as one row per option.
    const unused: Guard = {
      sql: `NOT EXISTS(SELECT 1 FROM collection_records r,json_each(r.data,?) v WHERE r.object_key=?
        AND v.value IN (SELECT value FROM json_each(?)))`,
      params: ['$.' + key, object.key, JSON.stringify(removed)],
    }
    const free = await ctx.env.DB.prepare('SELECT ' + unused.sql + ' AS free')
      .bind(...unused.params)
      .first<{ free: number }>()
    if (!free?.free)
      throw new HttpError(
        409,
        'Records still use an option you removed, including deleted records. Change them first.',
      )
    conditions.push(unused)
  }
  const action = !changes.archived ? 'field.update' : after.archived ? 'field.archive' : 'field.restore'
  const done = await commit(ctx, object, conditions, (writeId) => [
    ctx.env.DB.prepare(
      `UPDATE collection_fields SET name=?,help=?,required=?,access=?,config=?,archived_at=?
      WHERE object_key=? AND key=? AND ${written}`,
    ).bind(
      after.name,
      after.help,
      Number(after.required),
      JSON.stringify(after.access),
      JSON.stringify(after.config),
      after.archived ? new Date().toISOString() : null,
      object.key,
      key,
      writeId,
    ),
    bump(ctx, object, writeId),
    auditEntry(ctx, object.key, action, key, changes, writeId),
  ])
  if (!done) throw stale()
  return saved(ctx, object.key)
}

export async function auditPage(request: Request, ctx: Context, object: StoredObject) {
  admin(ctx)
  const params = new URL(request.url).searchParams
  const limit = whole(numberParam(params, 'limit'), 'limit', 50, 1, 100)
  const before = whole(
    numberParam(params, 'before'),
    'position',
    Number.MAX_SAFE_INTEGER,
    1,
    Number.MAX_SAFE_INTEGER,
  )
  const rows = await ctx.env.DB.prepare(
    'SELECT id,at,actor,action,subject,changes FROM collection_audit WHERE object_key=? AND id<? ORDER BY id DESC LIMIT ?',
  )
    .bind(object.key, before, limit + 1)
    .all<{
      id: number
      at: string
      actor: string
      action: AuditEntry['action']
      subject: string | null
      changes: string
    }>()
  const page = rows.results.slice(0, limit)
  return json({
    entries: page.map(({ actor, changes, ...row }) => ({ ...row, by: actor, changes: JSON.parse(changes) })),
    next: rows.results.length > limit ? page[page.length - 1].id : null,
  })
}
