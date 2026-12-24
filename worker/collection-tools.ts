import { collectionLimits, fieldTypes, filterOps } from '../src/collections-model'
import { eligible, type CollectionTool } from '../src/mcp-policy'
import { collectionsRoute, type CollectionGuard as Guard } from './collections'
import { HttpError, isObject, requiredText } from './http'
import type { PersonalGrant } from './member-mcp'
import type { Env } from './platform'

const text = { type: 'string' }
const integer = { type: 'integer', minimum: 1 }
const boolean = { type: 'boolean' }
const object = { type: 'object' }
const array = (items: object, maxItems: number) => ({ type: 'array', items, maxItems })
const options = (...values: string[]) => ({ type: 'string', enum: values })
const schema = (properties: Record<string, object>, ...required: string[]) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})
const target = { object: text, id: text }
const page = { before: integer, limit: { ...integer, maximum: collectionLimits.page } }
const edits = { ownerId: { type: ['string', 'null'] }, values: object, links: object }
const review = { mode: options('preview', 'apply'), receipt: text }
const field = {
  name: text,
  help: text,
  required: boolean,
  options: array(object, collectionLimits.options),
  currency: text,
  access: object,
}
const fieldCreate = { ...field, key: text, type: options(...fieldTypes), target: text, multiple: boolean }
const objectFields = {
  name: text,
  plural: text,
  description: text,
  icon: text,
  nameLabel: text,
  access: object,
}

export const collectionToolSchemas = {
  list_collections: schema({ object: text, archived: boolean }),
  query_collection: schema(
    {
      object: text,
      q: text,
      match: options('all', 'any'),
      filters: array(
        schema(
          {
            field: text,
            op: options(...new Set(Object.values(filterOps).flat())),
            value: { type: ['string', 'number', 'boolean', 'array'], items: text },
          },
          'field',
          'op',
        ),
        collectionLimits.filters,
      ),
      sort: schema({ field: text, dir: options('asc', 'desc') }, 'field'),
      offset: { ...integer, minimum: 0 },
      limit: page.limit,
      deleted: boolean,
    },
    'object',
  ),
  get_collection_record: schema(target, 'object', 'id'),
  collection_record_history: schema({ ...target, ...page }, 'object', 'id'),
  create_collection_record: schema({ ...target, ...edits, name: text }, 'object', 'name'),
  update_collection_record: schema(
    { ...target, ...edits, name: text, revision: integer },
    'object',
    'id',
    'revision',
  ),
  change_collection_record_state: schema(
    {
      ...target,
      revision: integer,
      action: options('delete', 'restore'),
    },
    'object',
    'id',
    'revision',
    'action',
  ),
  bulk_edit_collection_records: schema(
    {
      object: text,
      ...review,
      action: options('update', 'delete', 'restore'),
      records: {
        ...array(schema({ id: text, revision: integer }, 'id', 'revision'), collectionLimits.bulk),
        minItems: 1,
      },
      ...edits,
    },
    'object',
    'mode',
    'action',
    'records',
  ),
  revert_collection_record: schema(
    { ...target, ...review, revision: integer, to: integer },
    'object',
    'id',
    'mode',
    'revision',
    'to',
  ),
  manage_collection_schema: schema(
    {
      object: text,
      field: text,
      action: options(
        'create_object',
        'update_object',
        'archive_object',
        'create_field',
        'update_field',
        'archive_field',
      ),
      revision: integer,
      changes: object,
    },
    'action',
  ),
  collection_audit: schema({ object: text, ...page }, 'object'),
} satisfies Record<CollectionTool, ReturnType<typeof schema>>

type Arguments = Record<string, unknown>
type Operation = {
  path: string
  method?: 'POST' | 'PATCH' | 'DELETE'
  body?: Arguments
  query?: Arguments
}

const invalid = () => new HttpError(400, 'Check the custom object tool inputs.')
const unavailable = () => new HttpError(404, 'Tool unavailable.')

function segment(input: unknown, label: string) {
  const value = requiredText(input, label, 100)
  if (value === '.' || value === '..' || /[/%\\]/.test(value)) throw invalid()
  return encodeURIComponent(value)
}

function positive(input: unknown) {
  if (typeof input !== 'number' || !Number.isSafeInteger(input) || input < 1) throw invalid()
  return input
}

function pick(input: unknown, properties: object, required: string[] = []) {
  if (
    !isObject(input) ||
    Object.keys(input).some((key) => !Object.hasOwn(properties, key)) ||
    required.some((key) => !Object.hasOwn(input, key))
  )
    throw invalid()
  return input
}

function schemaOperation(args: Arguments): Operation {
  const { action, changes } = args
  if (action === 'create_object') {
    if (args.object !== undefined || args.field !== undefined || args.revision !== undefined) throw invalid()
    const body = pick(changes, { ...objectFields, key: text, fields: object }, ['name'])
    if (body.fields !== undefined) {
      if (!Array.isArray(body.fields)) throw invalid()
      for (const item of body.fields) pick(item, fieldCreate, ['name', 'type'])
    }
    return { path: '', method: 'POST', body }
  }
  const path = '/' + segment(args.object, 'object key')
  const revision = positive(args.revision)
  if (args.field !== undefined && action !== 'update_field' && action !== 'archive_field') throw invalid()
  switch (action) {
    case 'update_object':
      return {
        path,
        method: 'PATCH',
        body: { ...pick(changes, { ...objectFields, archived: boolean, fieldOrder: object }), revision },
      }
    case 'archive_object':
      if (changes !== undefined) throw invalid()
      return { path, method: 'DELETE', query: { revision } }
    case 'create_field':
      return {
        path: path + '/fields',
        method: 'POST',
        body: { ...pick(changes, fieldCreate, ['name', 'type']), revision },
      }
    case 'update_field':
      return {
        path: path + '/fields/' + segment(args.field, 'field key'),
        method: 'PATCH',
        body: { ...pick(changes, { ...field, archived: boolean }), revision },
      }
    case 'archive_field':
      if (changes !== undefined) throw invalid()
      return {
        path: path + '/fields/' + segment(args.field, 'field key'),
        method: 'DELETE',
        query: { revision },
      }
    default:
      throw invalid()
  }
}

function recordOperation(name: CollectionTool, args: Arguments): Operation {
  const { object, id, ...input } = args
  if (name === 'list_collections') {
    if (input.archived !== undefined && typeof input.archived !== 'boolean') throw invalid()
    return { path: object === undefined ? '' : '/' + segment(object, 'object key'), query: input }
  }
  const path = '/' + segment(object, 'object key')
  const records = path + '/records'
  const record = () => records + '/' + segment(id, 'record ID')
  switch (name) {
    case 'query_collection':
      return { path: path + '/query', method: 'POST', body: input }
    case 'get_collection_record':
      return { path: record() }
    case 'collection_record_history':
      return { path: record() + '/history', query: input }
    case 'collection_audit':
      return { path: path + '/audit', query: input }
    case 'create_collection_record':
      return { path: records, method: 'POST', body: { ...input, ...(id === undefined ? {} : { id }) } }
    case 'update_collection_record':
      return { path: record(), method: 'PATCH', body: { ...input, revision: positive(input.revision) } }
    case 'change_collection_record_state': {
      const revision = positive(input.revision)
      if (input.action === 'delete') return { path: record(), method: 'DELETE', query: { revision } }
      if (input.action === 'restore')
        return { path: record() + '/restore', method: 'POST', body: { revision } }
      throw invalid()
    }
    case 'bulk_edit_collection_records': {
      const { mode, receipt, ...body } = input
      if (body.action !== 'update' && body.action !== 'restore' && body.action !== 'delete') throw invalid()
      if (body.action !== 'update' && Object.keys(edits).some((key) => Object.hasOwn(body, key)))
        throw invalid()
      if (!Array.isArray(body.records) || !body.records.length || body.records.length > collectionLimits.bulk)
        throw invalid()
      for (const row of body.records) {
        const item = pick(row, { id: text, revision: integer }, ['id', 'revision'])
        requiredText(item.id, 'record ID', 100)
        positive(item.revision)
      }
      return { path: path + '/bulk', method: 'POST', body }
    }
    case 'revert_collection_record':
      return {
        path: record() + '/revert',
        method: 'POST',
        body: { revision: positive(input.revision), to: positive(input.to) },
      }
    default:
      throw unavailable()
  }
}

const encoder = new TextEncoder()
const reviewLifetime = 10 * 60_000
function receiptData(grant: PersonalGrant, operation: Operation, schemaRevision: number, expires: number) {
  return encoder.encode(
    JSON.stringify(
      [
        'collection-review-v1',
        grant.member.id,
        grant.oauthGrantId ?? grant.hash,
        grant.version,
        grant.state.revision,
        operation,
        schemaRevision,
        expires,
      ],
      (_key, value: unknown) =>
        isObject(value)
          ? Object.fromEntries(
              Object.keys(value)
                .sort()
                .map((key) => [key, value[key]]),
            )
          : value,
    ),
  )
}

async function receiptKey(env: Env, grant: PersonalGrant) {
  // The server generates a private write nonce for each workspace revision.
  const nonce = await env.DB.prepare('SELECT last_write FROM workspace_state WHERE id=1 AND revision=?')
    .bind(grant.state.revision)
    .first<string>('last_write')
  if (!nonce || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(nonce))
    throw new HttpError(409, 'The workspace changed. Reload and preview again.')
  return crypto.subtle.importKey('raw', encoder.encode(nonce), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify',
  ])
}

export class CollectionToolConflict extends HttpError {
  constructor(
    message: string,
    readonly conflicts: string[],
  ) {
    super(409, message)
  }
}

export async function runCollectionTool(
  env: Env,
  grant: PersonalGrant,
  name: CollectionTool,
  args: Arguments,
  guard?: Guard,
) {
  if (!grant.grants.includes(name) || !eligible(grant.member, name)) throw unavailable()
  const { properties, required } = collectionToolSchemas[name]
  pick(args, properties, required)
  const operation = name === 'manage_collection_schema' ? schemaOperation(args) : recordOperation(name, args)
  const writes = operation.method !== undefined && name !== 'query_collection'
  // The route can serve browser writes without a guard. Never invoke those from MCP.
  if (writes && !guard?.sql) throw unavailable()
  const auth = { member: grant.member, state: grant.state, sessionHash: '' }
  const builtins = {
    contacts: grant.grants.includes('list_contacts') && eligible(grant.member, 'list_contacts'),
    deals: grant.grants.includes('list_deals') && eligible(grant.member, 'list_deals'),
  }
  const call = async ({ path, method, body, query }: Operation, condition?: Guard): Promise<Arguments> => {
    const url = new URL('https://mcp.invalid/api/collections' + path)
    for (const [key, value] of Object.entries(query ?? {})) {
      if ((typeof value !== 'boolean' && typeof value !== 'number') || !Number.isFinite(Number(value)))
        throw invalid()
      url.searchParams.set(key, String(value))
    }
    const response = await collectionsRoute(
      new Request(url, {
        method,
        headers: body && { 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
      }),
      env,
      auth,
      condition,
      builtins,
    )
    const result: unknown = await response.json()
    if (response.ok && isObject(result)) return result
    const message =
      isObject(result) && typeof result.error === 'string' ? result.error : 'Custom object tool failed.'
    if (response.status === 409 && isObject(result) && Array.isArray(result.conflicts)) {
      throw new CollectionToolConflict(
        message,
        result.conflicts.filter((id): id is string => typeof id === 'string'),
      )
    }
    throw new HttpError(response.status, message)
  }
  if (name !== 'bulk_edit_collection_records' && name !== 'revert_collection_record') {
    return call(operation, writes ? guard : undefined)
  }

  if (!guard) throw unavailable()
  const { mode, receipt } = args
  if (mode !== 'apply' && (mode !== 'preview' || receipt !== undefined)) throw invalid()
  const objectPath = '/' + segment(args.object, 'object key')
  const { object: definition } = await call({ path: objectPath })
  if (!isObject(definition)) throw unavailable()
  const schemaRevision = positive(definition.revision)
  const key = await receiptKey(env, grant)
  if (mode === 'preview') {
    // A route that ignores preview still cannot write through this call.
    const result = await call(
      { ...operation, body: { ...operation.body, preview: true } },
      { sql: '(' + guard.sql + ') AND 0', params: guard.params },
    )
    const expires = Date.now() + reviewLifetime
    const signature = await crypto.subtle.sign(
      'HMAC',
      key,
      receiptData(grant, operation, schemaRevision, expires),
    )
    return { ...result, receipt: expires + '.' + btoa(String.fromCharCode(...new Uint8Array(signature))) }
  }
  const match = typeof receipt === 'string' && /^(\d{13})\.([A-Za-z0-9+/]{43}=)$/.exec(receipt)
  const expires = match ? Number(match[1]) : 0
  if (
    !match ||
    expires <= Date.now() ||
    !(await crypto.subtle.verify(
      'HMAC',
      key,
      Uint8Array.from(atob(match[2]), (char) => char.charCodeAt(0)),
      receiptData(grant, operation, schemaRevision, expires),
    ))
  )
    throw new HttpError(409, 'Preview this exact change again before applying it.')
  return call(operation, {
    sql: '(' + guard.sql + ') AND EXISTS(SELECT 1 FROM collection_objects WHERE key=? AND revision=?)',
    params: [...guard.params, args.object, schemaRevision],
  })
}
