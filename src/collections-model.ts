/**
 * Custom objects ("collections"): the contract shared by worker/collections.ts, the UI and MCP.
 *
 * An object ("Properties") has typed fields and records. Every record also has a built-in
 * `name` and an optional `ownerId`. Objects and fields are addressed by immutable lowercase
 * keys, records by id. Everything needs an active member with Contacts access. Errors are `{ error: string }`.
 *
 * SCHEMA (anyone reads what their role allows, only administrators write)
 *   GET    /api/collections                         -> { objects: ObjectDef[] }
 *          ?archived=true (admin) also returns archived objects and archived fields
 *   POST   /api/collections            ObjectCreate -> 201 { object }
 *   GET    /api/collections/:object                 -> { object }
 *   PATCH  /api/collections/:object    ObjectPatch  -> { object }   archived:false restores
 *   DELETE /api/collections/:object?revision=3      -> { object }   archives, keeps all data
 *   POST   /api/collections/:object/fields          FieldCreate -> 201 { object }
 *   PATCH  /api/collections/:object/fields/:field   FieldPatch  -> { object }
 *   DELETE /api/collections/:object/fields/:field?revision=4    -> { object }   archives
 *   GET    /api/collections/:object/audit?before=&limit=        -> AuditPage    (admin)
 *
 * RECORDS
 *   GET    /api/collections/:object/records?q=&offset=&limit=&sort=&dir=&deleted= -> RecordPage
 *   POST   /api/collections/:object/query           RecordQuery  -> RecordPage
 *   POST   /api/collections/:object/records         RecordCreate -> 201 { record }
 *   GET    /api/collections/:object/records/:id                  -> { record }
 *   PATCH  /api/collections/:object/records/:id     RecordPatch  -> { record }
 *   DELETE /api/collections/:object/records/:id?revision=2       -> { record }  recoverable
 *          &permanent=true (admin, already deleted records only) -> { ok: true }
 *   POST   /api/collections/:object/records/:id/restore { revision } -> { record }
 *   POST   /api/collections/:object/bulk            BulkEdit     -> BulkResult  all or nothing
 *   GET    /api/collections/:object/records/:id/history?before=&limit= -> HistoryPage
 *   POST   /api/collections/:object/records/:id/revert RevertRequest   -> RevertResult
 *   GET    /api/collections/related?type=contacts&id=c1          -> { groups: RelatedGroup[] }
 *          type is 'contacts', 'deals' or an object key. Lists records that link to that item.
 *
 * CONCURRENCY. Every change sends the `revision` last read: the object's for schema changes,
 * the record's for record changes. A stale revision is 409; reload and let the person retry.
 *
 * ACCESS. Objects the caller cannot read are absent (404). Fields they cannot read are absent
 * from definitions, records, search, history and errors. `object.can`, `record.can` and
 * `field.editable` say which controls to show; the server enforces them regardless.
 * Linked items the caller cannot open are left out, and link edits never disturb them.
 *
 * EXAMPLES
 *   POST /api/collections
 *   { "name": "Property", "plural": "Properties", "nameLabel": "Address",
 *     "fields": [
 *       { "name": "Price", "type": "currency", "currency": "USD" },
 *       { "name": "Status", "type": "select", "options": [
 *         { "value": "open", "label": "Open" }, { "value": "sold", "label": "Sold" } ] },
 *       { "name": "Buyers", "type": "link", "target": "contacts", "multiple": true },
 *       { "name": "Commission", "type": "number", "access": { "member": "none", "manager": "read" } } ],
 *     "access": { "member": { "read": "own", "create": true, "update": "own", "delete": "none" } } }
 *   -> object.key "properties", field keys "price", "status", "buyers", "commission"
 *
 *   POST /api/collections/properties/records
 *   { "name": "12 Elm St", "values": { "price": 450000, "status": "open" },
 *     "links": { "buyers": { "add": ["contact-1"] } } }
 *
 *   PATCH /api/collections/properties/records/:id
 *   { "revision": 1, "values": { "status": null }, "links": { "buyers": { "remove": ["contact-1"] } } }
 *
 *   POST /api/collections/properties/query
 *   { "q": "elm", "match": "all", "sort": { "field": "price", "dir": "desc" }, "limit": 50,
 *     "filters": [ { "field": "price", "op": "gte", "value": 100000 },
 *                  { "field": "ownerId", "op": "in", "value": ["administrator"] },
 *                  { "field": "buyers", "op": "contains", "value": "contact-1" } ] }
 *
 *   POST /api/collections/properties/bulk
 *   { "action": "update", "records": [{ "id": "a", "revision": 1 }], "values": { "status": "sold" } }
 */

export const fieldTypes = [
  'text',
  'longText',
  'number',
  'currency',
  'boolean',
  'date',
  'datetime',
  'select',
  'multiSelect',
  'email',
  'phone',
  'url',
  'member',
  'link',
] as const
export type FieldType = (typeof fieldTypes)[number]

export const collectionLimits = {
  objects: 100,
  /** Per object, archived fields included. */
  fields: 150,
  linkFields: 20,
  options: 200,
  filters: 12,
  page: 100,
  bulk: 200,
  /** Linked items per record and field. */
  links: 500,
  /** Ids in one `add` or `remove`. */
  linkChange: 100,
  /** Link additions plus removals, multiplied by the records of one bulk edit. */
  bulkLinks: 2000,
  /** Linked items returned per field in lists. `total` always counts all visible ones. */
  linkPreview: 20,
  /** UTF-8 bytes of one record's values. */
  recordBytes: 64_000,
} as const

/** Rows a role may act on. 'own' means record.ownerId is the caller. */
export type RowScope = 'none' | 'own' | 'all'
export interface RowAccess {
  read: RowScope
  create: boolean
  /** update and delete may not be wider than read. Reassigning owners needs update 'all'. */
  update: RowScope
  delete: RowScope
}
export type FieldAccess = 'none' | 'read' | 'write'
/**
 * Keyed by 'member', 'manager' or a custom role id (workspace.customRoles[].id).
 * A custom role without an entry uses the entry of its base role. Administrators are never limited.
 */
export type AccessMap<T> = Record<string, T>
export const defaultRowAccess: { member: RowAccess; manager: RowAccess } = {
  member: { read: 'own', create: true, update: 'own', delete: 'none' },
  manager: { read: 'all', create: true, update: 'all', delete: 'all' },
}

export interface FieldOption {
  /** Stored value. Immutable; an option still used by a record cannot be removed. */
  value: string
  label: string
  color?: string
}
/** 'contacts', 'deals' or another object's key (may be the same object). */
export type LinkTarget = string

export interface FieldDef {
  key: string
  name: string
  type: FieldType
  help: string
  /** Applies when creating, or changing this field, for anyone who may edit the field. */
  required: boolean
  /** select and multiSelect */
  options?: FieldOption[]
  /** currency: ISO 4217 code */
  currency?: string
  /** link */
  target?: LinkTarget
  /** link: false holds one item and `add` replaces it */
  multiple?: boolean
  /** Whether the caller's role can edit the field. Combine with record.can.update. */
  editable: boolean
  archived: boolean
  /** Administrators only. Roles not listed can edit the field. */
  access?: AccessMap<FieldAccess>
}
export interface ObjectDef {
  key: string
  name: string
  plural: string
  description: string
  icon: string
  /** Label of the built-in record name, such as "Address". */
  nameLabel: string
  revision: number
  archived: boolean
  /** In display order. */
  fields: FieldDef[]
  can: RowAccess & { manage: boolean }
  /** Administrators only. */
  access?: AccessMap<RowAccess>
}

export interface FieldCreate {
  /** Derived from name when omitted. ^[a-z][a-z0-9_]{0,39}$ */
  key?: string
  name: string
  type: FieldType
  help?: string
  required?: boolean
  options?: FieldOption[]
  currency?: string
  target?: LinkTarget
  /** Defaults to true for links. */
  multiple?: boolean
  access?: AccessMap<FieldAccess>
}
export interface ObjectCreate {
  /** Derived from plural when omitted. */
  key?: string
  name: string
  plural?: string
  description?: string
  icon?: string
  nameLabel?: string
  access?: AccessMap<RowAccess>
  fields?: FieldCreate[]
}
/** Omitted properties stay unchanged. access replaces the whole map. */
export interface ObjectPatch {
  revision: number
  name?: string
  plural?: string
  description?: string
  icon?: string
  nameLabel?: string
  access?: AccessMap<RowAccess>
  /** Every active field key, in the new order. */
  fieldOrder?: string[]
  archived?: false
}
/** POST .../fields takes the field plus the object's revision. */
export type FieldCreateRequest = FieldCreate & { revision: number }
/** key, type, target and multiple are permanent. revision is the object's. */
export interface FieldPatch {
  revision: number
  name?: string
  help?: string
  required?: boolean
  options?: FieldOption[]
  currency?: string
  access?: AccessMap<FieldAccess>
  archived?: false
}

/**
 * text, longText, email, phone, url, select, member: string. number, currency: number.
 * boolean: boolean. date: 'YYYY-MM-DD'. datetime: ISO timestamp, returned in UTC.
 * multiSelect: string[]. null, '' and [] clear a field. Links live in `links` instead.
 */
export type FieldValue = string | number | boolean | string[] | null
export type FieldValues = Record<string, FieldValue>
export interface LinkedItem {
  id: string
  label: string
}
export interface CollectionRecord {
  id: string
  name: string
  ownerId: string | null
  /** Blank fields are omitted. */
  values: FieldValues
  /** Has every readable link field. Lists hold at most linkPreview items per field. */
  links: Record<string, { items: LinkedItem[]; total: number }>
  revision: number
  createdAt: string
  createdBy: string
  updatedAt: string
  updatedBy: string
  deletedAt: string | null
  can: { update: boolean; delete: boolean }
}
export type LinkChanges = Record<string, { add?: string[]; remove?: string[] }>
export interface RecordCreate {
  /** Optional caller-generated id, which makes a retried create safe (409 when the id is taken). */
  id?: string
  name: string
  /** Defaults to the caller. null leaves the record unassigned (needs update 'all'). */
  ownerId?: string | null
  values?: FieldValues
  links?: LinkChanges
}
/** Omitted fields stay unchanged. A patch that changes nothing keeps the revision. */
export interface RecordPatch {
  revision: number
  name?: string
  ownerId?: string | null
  values?: FieldValues
  links?: LinkChanges
}

export type FilterOp =
  | 'eq'
  | 'neq'
  | 'contains'
  | 'not_contains'
  | 'starts'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'in'
  | 'empty'
  | 'not_empty'
const textOps: FilterOp[] = ['contains', 'not_contains', 'eq', 'neq', 'starts', 'empty', 'not_empty']
const orderedOps: FilterOp[] = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'empty', 'not_empty']
const choiceOps: FilterOp[] = ['eq', 'neq', 'in', 'empty', 'not_empty']
const listOps: FilterOp[] = ['contains', 'not_contains', 'empty', 'not_empty']
/** Valid operators by field type. Text matching ignores ASCII case. Negative operators match blanks. */
export const filterOps: Record<FieldType, FilterOp[]> = {
  text: textOps,
  longText: textOps,
  email: textOps,
  phone: textOps,
  url: textOps,
  number: orderedOps,
  currency: orderedOps,
  date: orderedOps,
  datetime: orderedOps,
  /** A blank boolean counts as false. */
  boolean: ['eq'],
  select: choiceOps,
  member: choiceOps,
  /** contains takes one option value (multiSelect) or one linked item id (link). */
  multiSelect: listOps,
  link: listOps,
}
/** Built-in columns usable as `field` in filters and sorting, with the type that sets operators. */
export const systemFields: Record<string, FieldType> = {
  name: 'text',
  ownerId: 'member',
  createdAt: 'datetime',
  updatedAt: 'datetime',
}
/** Every type except multiSelect and link can be sorted. select sorts by option order. */
export const sortable = (type: FieldType) => type !== 'multiSelect' && type !== 'link'

export interface RecordFilter {
  /** Field key or a systemFields name. */
  field: string
  op: FilterOp
  /** Omitted for empty and not_empty. string[] for in (up to 100). */
  value?: string | number | boolean | string[]
}
export interface RecordQuery {
  /** Searches the name and every readable text, email, phone and url field. */
  q?: string
  /** How filters combine. q always narrows. Default 'all'. */
  match?: 'all' | 'any'
  filters?: RecordFilter[]
  /** Default updatedAt desc. Blanks always sort last. */
  sort?: { field: string; dir?: 'asc' | 'desc' }
  offset?: number
  /** 1 to 100, default 50 */
  limit?: number
  /** Lists deleted records the caller may restore, instead of current ones. */
  deleted?: boolean
}
export interface RecordPage {
  records: CollectionRecord[]
  total: number
  offset: number
  limit: number
}

/** The same change for every record. Nothing is written unless every record can be. */
export type BulkEdit = {
  records: { id: string; revision: number }[]
  /** Runs every check and reports the result without writing. */
  preview?: boolean
} & (
  | { action: 'update'; ownerId?: string | null; values?: FieldValues; links?: LinkChanges }
  | { action: 'delete' | 'restore' }
)
/** On 409: { error, conflicts: string[] } with the ids that changed or are unavailable. */
export interface BulkResult {
  /** Revisions after the edit. A preview returns the current ones. */
  records: {
    id: string
    revision: number
    /** Preview only. What would change, limited to fields and items the caller can see. */
    changes?: HistoryChange[]
  }[]
  /** Records changed, or that a preview would change. Rows already holding the values keep their revision. */
  changed: number
}

export interface HistoryChange {
  /** Field key, 'name' or 'ownerId'. */
  field: string
  before?: FieldValue
  after?: FieldValue
  /** Link fields. Items the caller cannot open are left out. */
  added?: LinkedItem[]
  removed?: LinkedItem[]
}
export interface HistoryEntry {
  /** The record's revision after this entry. Pass it as `to` when reverting. */
  revision: number
  action: 'create' | 'update' | 'delete' | 'restore' | 'revert'
  at: string
  /** Member id. */
  by: string
  /** revert only */
  revertedTo?: number
  /** revert only. Fields the caller can see that differed from that revision but were not restored. */
  skipped?: string[]
  changes: HistoryChange[]
}
/** Newest first. Entries that only touched hidden fields are omitted, so a page can be short. */
export interface HistoryPage {
  entries: HistoryEntry[]
  /** Pass as `before` for the next page. null at the end. */
  next: number | null
}
export interface RevertRequest {
  /** Current revision. */
  revision: number
  /** Earlier revision to return to. */
  to: number
  /** Report what would happen without writing. */
  preview?: boolean
}
/**
 * Restores fields the caller can edit, as a new history entry. History is never rewritten.
 * Differences that cannot be restored are reported in `skipped` and left as they are.
 */
export interface RevertResult {
  /** The record after the revert, or unchanged for a preview. */
  record: CollectionRecord
  changes: HistoryChange[]
  skipped: { field: string; reason: string }[]
}

export interface RelatedGroup {
  object: { key: string; name: string; plural: string }
  field: { key: string; name: string }
  /** Up to 50. Use a query with a `contains` filter on the field for more. */
  records: LinkedItem[]
  total: number
}

export interface AuditEntry {
  id: number
  at: string
  by: string
  action:
    | 'object.create'
    | 'object.update'
    | 'object.archive'
    | 'object.restore'
    | 'field.create'
    | 'field.update'
    | 'field.archive'
    | 'field.restore'
    | 'record.purge'
  /** Field key or purged record id. */
  subject: string | null
  /** Changed properties, as [before, after]. */
  changes: Record<string, [unknown, unknown]>
}
export interface AuditPage {
  entries: AuditEntry[]
  next: number | null
}
