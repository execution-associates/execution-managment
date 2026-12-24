import type { Contact } from '../src/model'
import {
  matchKinds,
  maxMerge,
  mergeFields,
  undoDays,
  type BulkChanges,
  type BulkPreview,
  type Candidate,
  type CleanupRecord,
  type DuplicateGroup,
  type MatchKind,
  type MergeField,
  type MergeImpact,
  type MergePreview,
  type UndoResult,
} from '../src/contact-cleanup'
import { validateWorkspace } from './access'
import {
  bulkChanges,
  bulkTitle,
  currentValues,
  editedFields,
  editedValues,
  patchedData,
  reversible,
} from './contact-cleanup-bulk'
import {
  addressHashes,
  mergeContacts,
  restoreConsent,
  restoreKept,
  type OptOuts,
} from './contact-cleanup-merge'
import { criteria, filterSql } from './contact-lists'
import { financeRole } from './finance'
import { HttpError, isObject, json, readJsonObject, requiredText } from './http'
import { requireWorkspace, writeWorkspace, type AuthContext, type Env, type WorkspaceState } from './platform'
import { recordAuditPrune, recordAuditWrite } from './record-audit'
import { insertRows, written } from './records'

const day = 86_400_000
const previewLife = 3_600_000
// A Checkout link lasts 24 hours and Stripe retries its result for up to three days.
const checkoutSettles = 5 * day

type Op = {
  id: string
  kind: 'merge' | 'bulk'
  status: 'ready' | 'applied' | 'undone'
  actor_id: string
  actor: string
  undone_by: string | null
  created: number
  applied: number | null
  plan: string
  summary: string
}
type Item = { contact_id: string; before: string; after: string | null }
type Condition = { sql: string; params: (string | number)[] }
const invalid = () => new HttpError(400, 'Check the selection and try again.')
const changed = () =>
  new HttpError(
    409,
    'These contacts, their messages or their opt-outs changed. Preview again before applying.',
  )
const read = (data: string): Contact => ({
  ...{ name: '', company: '', email: '', phone: '', notes: '', emailConsent: false, smsConsent: false },
  ...(JSON.parse(data) as Contact),
})

export async function contactCleanupRoute(request: Request, env: Env, auth: AuthContext) {
  if (!auth.member.active || auth.member.role !== 'admin')
    throw new HttpError(403, 'Only administrators can clean up contacts.')
  if (new URL(request.url).pathname !== '/api/contact-cleanup')
    throw new HttpError(404, 'Endpoint not found.')
  if (request.method === 'GET') return json({ history: await history(env) })
  if (request.method !== 'POST') throw new HttpError(405, 'Use GET or POST.')
  const body = await readJsonObject(request, 256_000)
  switch (body.action) {
    case 'duplicates':
      return json(await duplicates(env, body))
    case 'keep-separate':
      return json(await keepSeparate(env, body))
    case 'preview-merge':
      return json(await previewMerge(env, auth, body))
    case 'preview-bulk':
      return json(await previewBulk(env, auth, body))
    case 'apply':
      return json(await apply(env, auth, requiredText(body.id, 'preview', 60)))
    case 'undo':
      return json(await undo(env, auth, requiredText(body.id, 'change', 60)))
    default:
      throw invalid()
  }
}

/** Stored contact values do not outlive the undo window. Safe to run on a schedule. */
export async function pruneContactCleanup(env: Pick<Env, 'DB'>, now = Date.now()) {
  await env.DB.prepare(
    "DELETE FROM crm_cleanup_ops WHERE (status='ready' AND created<?) OR (status<>'ready' AND created<?)",
  )
    .bind(now - previewLife, now - undoDays * day)
    .run()
}

async function history(env: Env): Promise<CleanupRecord[]> {
  const { results } = await env.DB.prepare(
    "SELECT * FROM crm_cleanup_ops WHERE status IN ('applied','undone') AND created>=? ORDER BY applied DESC,id LIMIT 30",
  )
    .bind(Date.now() - undoDays * day)
    .all<Op>()
  return results.map((op) => ({
    id: op.id,
    kind: op.kind,
    status: op.status as CleanupRecord['status'],
    actor: op.actor,
    applied: op.applied!,
    undoneBy: op.undone_by ?? undefined,
    title: JSON.parse(op.summary).title,
    undoable: op.status === 'applied' && JSON.parse(op.summary).undoable,
  }))
}

// Duplicate detection. Grouping runs in SQL over the whole directory; only one page of groups is returned.
const matching: Record<MatchKind, { key: string; where: string }> = {
  email: { key: 'c.email', where: "c.email<>''" },
  phone: {
    key: "CASE WHEN length(c.phone)=11 AND substr(c.phone,1,1)='1' THEN substr(c.phone,2) ELSE c.phone END",
    where: "length(c.phone)>=7 AND c.phone NOT GLOB '*[^0-9]*'",
  },
  name: {
    key: 'lower(trim(c.name))||char(10)||lower(trim(c.company))',
    where: "trim(c.name)<>'' AND trim(c.company)<>''",
  },
}
function matchKind(value: unknown): MatchKind {
  if (typeof value !== 'string' || !Object.hasOwn(matchKinds, value)) throw invalid()
  return value as MatchKind
}
async function duplicates(env: Env, body: Record<string, unknown>) {
  const kind = matchKind(body.kind)
  const offset = Number(body.offset ?? 0)
  if (!Number.isSafeInteger(offset) || offset < 0) throw invalid()
  const { key, where } = matching[kind]
  const { results } = await env.DB.prepare(
    `WITH g AS (SELECT ${key} AS match_key,count(*) AS n,count(*)||':'||min(c.id)||':'||max(c.id) AS signature
      FROM crm_contacts c WHERE ${where} GROUP BY 1 HAVING count(*)>1)
    SELECT match_key,n,signature,count(*) OVER () AS total FROM g
    WHERE NOT EXISTS(SELECT 1 FROM crm_cleanup_kept k WHERE k.kind=? AND k.match_key=g.match_key AND k.signature=g.signature)
    ORDER BY n DESC,match_key LIMIT 20 OFFSET ?`,
  )
    .bind(kind, offset)
    .all<{ match_key: string; n: number; signature: string; total: number }>()
  if (!results.length) return { groups: [], total: 0 }
  const members = await env.DB.prepare(
    `SELECT x.*,(SELECT count(*) FROM crm_deals d WHERE d.contact_id=x.id) AS deals FROM (
      SELECT c.id,c.name,c.company,json_extract(c.data,'$.email') AS email,json_extract(c.data,'$.phone') AS phone,
       json_extract(c.data,'$.tags') AS tags,json_extract(c.data,'$.emailConsent') AS emailConsent,
       json_extract(c.data,'$.smsConsent') AS smsConsent,${key} AS match_key,
       row_number() OVER (PARTITION BY ${key} ORDER BY c.rowid) AS place
      FROM crm_contacts c WHERE ${where} AND ${key} IN (SELECT value FROM json_each(?))) x
    WHERE x.place<=? ORDER BY x.place`,
  )
    .bind(JSON.stringify(results.map((g) => g.match_key)), maxMerge)
    .all<Candidate & { match_key: string; place: number }>()
  const groups: DuplicateGroup[] = results.map((g) => ({
    key: g.match_key,
    signature: g.signature,
    count: g.n,
    contacts: members.results
      .filter((c) => c.match_key === g.match_key)
      .map(({ match_key: _key, place: _place, ...c }) => ({
        ...c,
        tags: c.tags ?? '',
        emailConsent: !!c.emailConsent,
        smsConsent: !!c.smsConsent,
      })),
  }))
  return { groups, total: results[0].total }
}
async function keepSeparate(env: Env, body: Record<string, unknown>) {
  const kind = matchKind(body.kind)
  await env.DB.prepare('INSERT OR REPLACE INTO crm_cleanup_kept(kind,match_key,signature) VALUES(?,?,?)')
    .bind(kind, requiredText(body.key, 'group', 100_000), requiredText(body.signature, 'group', 300))
    .run()
  return { ok: true }
}

async function optOutsFor(env: Env, contacts: Contact[]): Promise<OptOuts> {
  const [email, sms] = await Promise.all([addressHashes(contacts, 'email'), addressHashes(contacts, 'sms')])
  const { results } = await env.DB.prepare(
    `SELECT channel,recipient_hash FROM automation_opt_out WHERE (channel='email' AND recipient_hash IN (SELECT value FROM json_each(?)))
     OR (channel='sms' AND recipient_hash IN (SELECT value FROM json_each(?)))`,
  )
    .bind(JSON.stringify(email), JSON.stringify(sms))
    .all<{ channel: 'email' | 'sms'; recipient_hash: string }>()
  const found: OptOuts = { email: new Set(), sms: new Set() }
  for (const row of results) found[row.channel].add(row.recipient_hash)
  return found
}
/** Fails the write if an opt-out arrived for an address whose consent would be kept. */
async function noOptOut(email: Contact[], sms: Contact[]): Promise<Condition> {
  return {
    sql: `NOT EXISTS(SELECT 1 FROM automation_opt_out WHERE (channel='email' AND recipient_hash IN (SELECT value FROM json_each(?)))
     OR (channel='sms' AND recipient_hash IN (SELECT value FROM json_each(?))))`,
    params: [
      JSON.stringify(await addressHashes(email, 'email')),
      JSON.stringify(await addressHashes(sms, 'sms')),
    ],
  }
}
const all = (...conditions: Condition[]): Condition => ({
  sql: conditions.map((c) => '(' + c.sql + ')').join(' AND '),
  params: conditions.flatMap((c) => c.params),
})

// Every place a contact ID is stored in its own row. Lists, activity and payments need extra care and
// are handled separately. Links from custom records block a merge instead: moving one would change a
// record without its revision or history.
const inside = '(SELECT value FROM json_each(?))'
type Reference = { kind: string; label: string; table: string; column: string; ref: string; where?: string }
const references: Reference[] = [
  { kind: 'deal', label: 'Deals', table: 'crm_deals', column: 'contact_id', ref: 'id' },
  { kind: 'invoice', label: 'Invoices', table: 'finance_invoices', column: 'contact_id', ref: 'id' },
  { kind: 'site', label: 'Website inquiries', table: 'website_submissions', column: 'contact_id', ref: 'id' },
  {
    kind: 'message',
    label: 'Workflow messages',
    table: 'automation_outbox',
    column: 'contact_id',
    ref: 'id',
  },
  { kind: 'run', label: 'Playbook runs', table: 'workflow_runs', column: 'contact_id', ref: 'id' },
  {
    kind: 'import',
    label: 'Import source links',
    table: 'crm_import_links',
    column: 'record_id',
    ref: 'json_array(source,external_id)',
    where: "entity='contacts'",
  },
]
const activityRef = 'json_array(at,kind,text)'
const assign = (r: Reference, value: string) =>
  r.kind === 'deal' ? `data=json_set(data,'$.contactId',${value})` : `${r.column}=${value}`
const scope = (r: Reference) => (r.where ? ' AND ' + r.where : '')
const liveCampaign =
  "campaign_id IN (SELECT id FROM email_campaigns WHERE status IN ('draft','active','paused')) AND status='queued'"

async function ready(env: Env) {
  const state = await requireWorkspace(env)
  if (state.embedded)
    throw new HttpError(409, 'Open and save any contact first to finish upgrading this workspace.')
  return state
}
/** A step or message being handed off must settle against the contact it started with. */
async function checkInFlight(env: Env, ids: string[]) {
  const list = JSON.stringify(ids)
  const busy = await env.DB.prepare(`SELECT NOT (${idle}) AS busy`)
    .bind(list, list, list)
    .first<{ busy: number }>()
  if (busy?.busy)
    throw new HttpError(
      409,
      'A message or playbook step for one of these contacts is in progress. Try again in a few minutes.',
    )
}
const idle = `NOT EXISTS(SELECT 1 FROM automation_outbox WHERE status='sending' AND contact_id IN ${inside})
  AND NOT EXISTS(SELECT 1 FROM campaign_recipients WHERE status='sending' AND contact_id IN ${inside})
  AND NOT EXISTS(SELECT 1 FROM workflow_runs WHERE status='running' AND contact_id IN ${inside})`
const unlinked = `NOT EXISTS(SELECT 1 FROM collection_links WHERE contact_id IN ${inside})`
async function checkLinks(env: Env, others: string[]) {
  const { results } = await env.DB.prepare(
    `SELECT c.name AS contact,o.plural AS object,count(DISTINCT r.id) AS n,min(r.deleted_at IS NOT NULL) AS trashed
    FROM collection_links l JOIN collection_records r ON r.id=l.record_id JOIN collection_objects o ON o.key=r.object_key
    JOIN crm_contacts c ON c.id=l.contact_id WHERE l.contact_id IN ${inside} GROUP BY c.id,o.key ORDER BY c.name,o.plural`,
  )
    .bind(JSON.stringify(others))
    .all<{ contact: string; object: string; n: number; trashed: number }>()
  if (!results.length) return
  const where = results
    .slice(0, 3)
    .map((r) => `${r.contact || 'A contact'} (${r.object}: ${r.n}${r.trashed ? ', deleted' : ''})`)
    .join(', ')
  throw new HttpError(
    409,
    `Custom records link to a contact that would be removed: ${where}. ` +
      'Keep that contact instead, or change those links to the contact you are keeping, then try again.',
  )
}
function checkPayments(state: WorkspaceState, others: string[]) {
  const recent = Date.now() - checkoutSettles
  if (
    state.workspace.payments.some(
      (p) =>
        p.status === 'pending' &&
        p.contactId &&
        others.includes(p.contactId) &&
        !(Date.parse(p.createdAt) < recent),
    )
  )
    throw new HttpError(
      409,
      'A contact to be removed has an open payment link. Keep that contact, or merge after the link settles (five days).',
    )
}

async function previewMerge(
  env: Env,
  auth: AuthContext,
  body: Record<string, unknown>,
): Promise<MergePreview> {
  const { ids, keepId } = body
  if (
    !Array.isArray(ids) ||
    ids.length < 2 ||
    ids.length > maxMerge ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => typeof id !== 'string' || !id || id.length > 100) ||
    typeof keepId !== 'string' ||
    !ids.includes(keepId)
  )
    throw new HttpError(400, `Choose 2 to ${maxMerge} contacts and the one to keep.`)
  const choices: Partial<Record<MergeField, string>> = {}
  if (isObject(body.choices))
    for (const field of mergeFields) {
      const choice = body.choices[field]
      if (choice === undefined) continue
      if (typeof choice !== 'string' || !ids.includes(choice)) throw invalid()
      choices[field] = choice
    }
  await pruneContactCleanup(env)
  const state = await ready(env)
  const { results: rows } = await env.DB.prepare(`SELECT id,data FROM crm_contacts WHERE id IN ${inside}`)
    .bind(JSON.stringify(ids))
    .all<{ id: string; data: string }>()
  if (rows.length !== ids.length)
    throw new HttpError(409, 'One of these contacts is no longer available. Refresh the list.')
  const others = ids.filter((id) => id !== keepId) as string[]
  checkPayments(state, others)
  await checkLinks(env, others)
  await checkInFlight(env, others)
  const contacts = (ids as string[]).map((id) => read(rows.find((r) => r.id === id)!.data))
  const { after, consent } = await mergeContacts(contacts, keepId, choices, await optOutsFor(env, contacts))
  validateWorkspace({ ...state.workspace, contacts: [after], deals: [] })

  const list = JSON.stringify(others)
  const count = (sql: string) => env.DB.prepare('SELECT count(*) AS n FROM ' + sql).bind(list)
  const counts = await env.DB.batch<{ n: number }>([
    ...references.map((r) => count(`${r.table} WHERE ${r.column} IN ${inside}${scope(r)}`)),
    count(`crm_activity WHERE contact_id IN ${inside}`),
    count(`crm_contact_list_members WHERE contact_id IN ${inside}`),
    count(`automation_outbox WHERE contact_id IN ${inside} AND status='queued' AND channel<>'chat'`),
    count(`campaign_recipients WHERE contact_id IN ${inside} AND ${liveCampaign}`),
  ])
  const labels = [...references.map((r) => r.label), 'Activity entries', 'List memberships']
  const books = await financeRole(env, auth.member)
  const impact = (entries: MergeImpact) => entries.filter((e) => e.count)
  const moves = impact([
    ...labels.map((label, i) => ({ label, count: counts[i].results[0].n })),
    {
      label: 'Payments',
      count: state.workspace.payments.filter((p) => p.contactId && others.includes(p.contactId)).length,
    },
  ]).filter((e) => e.label !== 'Invoices' || books)
  const stops = impact([
    { label: 'Queued workflow messages', count: counts[labels.length].results[0].n },
    { label: 'Queued campaign emails', count: counts[labels.length + 1].results[0].n },
  ])
  const id = crypto.randomUUID()
  const title = `Merged ${ids.length} contacts into ${after.name.trim() || after.email || 'one contact'}`
  await env.DB.batch([
    saveOp(env, auth, id, 'merge', { keepId, others }, { title, undoable: true }),
    env.DB.prepare(
      "INSERT INTO crm_cleanup_items(op_id,contact_id,before,after) SELECT ?,json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]') FROM json_each(?)",
    ).bind(
      id,
      JSON.stringify(rows.map((r) => [r.id, r.data, r.id === keepId ? JSON.stringify(after) : null])),
    ),
  ])
  return { id, after, removed: others.length, moves, stops, consent }
}
function saveOp(env: Env, auth: AuthContext, id: string, kind: Op['kind'], plan: unknown, summary: unknown) {
  return env.DB.prepare(
    "INSERT INTO crm_cleanup_ops(id,kind,status,actor_id,actor,created,plan,summary) VALUES(?,?,'ready',?,?,?,?,?)",
  ).bind(
    id,
    kind,
    auth.member.id,
    auth.member.name || auth.member.email,
    Date.now(),
    JSON.stringify(plan),
    JSON.stringify(summary),
  )
}

async function previewBulk(env: Env, auth: AuthContext, body: Record<string, unknown>): Promise<BulkPreview> {
  const changes = bulkChanges(body.changes)
  let selection: { where: string; bindings: string[] }
  if (body.ids !== undefined) {
    const { ids } = body
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      ids.length > 1000 ||
      ids.some((id) => typeof id !== 'string' || !id || id.length > 100)
    )
      throw new HttpError(400, 'Select up to 1,000 contacts, or use a filter for more.')
    selection = { where: 'c.id IN ' + inside, bindings: [JSON.stringify(ids)] }
  } else selection = await filterSql(env, criteria(body.filters))
  await pruneContactCleanup(env)
  await ready(env)
  const id = crypto.randomUUID()
  const before = currentValues(changes)
  const after = editedValues(changes)
  const { where, bindings } = selection
  const withdrawn = [
    changes.withdrawEmail && "json_extract(c.data,'$.emailConsent')=1",
    changes.withdrawSms && "json_extract(c.data,'$.smsConsent')=1",
  ].filter(Boolean)
  const drop = async () => {
    await env.DB.prepare('DELETE FROM crm_cleanup_ops WHERE id=?').bind(id).run()
  }
  // The preview stores the exact contacts and values, so apply never reruns the filter.
  const counted = 'FROM crm_cleanup_items i JOIN crm_contacts c ON c.id=i.contact_id WHERE i.op_id=?'
  const flag = (on: boolean, name: string) =>
    on ? `coalesce(sum(json_extract(c.data,'$.${name}')=1),0)` : '0'
  const [matched, , , totals] = await env.DB.batch<Record<string, number>>([
    env.DB.prepare('SELECT count(*) AS n FROM crm_contacts c WHERE ' + where).bind(...bindings),
    saveOp(env, auth, id, 'bulk', changes, {}),
    env.DB.prepare(
      `INSERT INTO crm_cleanup_items(op_id,contact_id,before,after)
      SELECT ?,id,b,a FROM (SELECT c.id,${before.sql} AS b,${after.sql} AS a,${withdrawn.length ? '(' + withdrawn.join(' OR ') + ')' : '0'} AS w
       FROM crm_contacts c WHERE (${where}) LIMIT -1) WHERE b<>a OR w`,
    ).bind(id, ...before.args, ...after.args, ...bindings),
    env.DB.prepare(
      `SELECT count(*) AS n,${flag(changes.withdrawEmail, 'emailConsent')} AS email,${flag(changes.withdrawSms, 'smsConsent')} AS sms,
       coalesce(max(length(json_extract(i.after,'$.tags'))),0) AS longest,
       coalesce(sum(i.before<>i.after),0) AS reversible,
       ${changes.field?.value ? "coalesce(max(CASE WHEN json_extract(i.before,'$.custom') IS NULL THEN (SELECT count(*) FROM json_each(c.data,'$.customFields')) ELSE 0 END),0)" : '0'} AS fields
       ${counted}`,
    ).bind(id),
  ])
  const total = totals.results[0]
  if (total.longest > 50_000 || total.fields >= 200) {
    await drop()
    throw new HttpError(
      409,
      total.fields >= 200
        ? 'A selected contact already has 200 custom fields. Remove one or narrow the selection.'
        : 'A selected contact has too many tags. Remove some or narrow the selection.',
    )
  }
  const result = {
    id,
    matched: matched.results[0].n,
    changed: total.n,
    emailWithdrawn: total.email,
    smsWithdrawn: total.sms,
  }
  if (!total.n) {
    await drop()
    return { ...result, id: '', sample: [] }
  }
  const [, sample] = await env.DB.batch<{ id: string; name: string; before: string; after: string }>([
    env.DB.prepare('UPDATE crm_cleanup_ops SET summary=? WHERE id=?').bind(
      JSON.stringify({ title: bulkTitle(changes, total.n), undoable: total.reversible > 0 }),
      id,
    ),
    env.DB.prepare(`SELECT c.id,c.name,i.before,i.after ${counted} ORDER BY i.contact_id LIMIT 10`).bind(id),
  ])
  return {
    ...result,
    sample: sample.results.map((r) => ({
      ...r,
      before: JSON.parse(r.before),
      after: JSON.parse(r.after),
    })),
  }
}

async function findOp(env: Env, id: string) {
  const op = await env.DB.prepare('SELECT * FROM crm_cleanup_ops WHERE id=?').bind(id).first<Op>()
  if (!op) throw new HttpError(404, 'This change expired. Preview it again.')
  return op
}
type Write = {
  state: WorkspaceState
  payments?: WorkspaceState['workspace']['payments']
  condition: Condition
  writes: (writeId: string) => D1PreparedStatement[]
}
/** Retry only when unrelated work moved the revision. A failed condition is reported, never retried. */
async function commit(
  env: Env,
  auth: AuthContext,
  prepare: () => Promise<Write | null>,
  refused: () => HttpError,
) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const next = await prepare()
    if (!next) return false
    const { state, payments, condition, writes } = next
    const member = state.workspace.members.find((m) => m.id === auth.member.id)
    if (!member?.active || member.role !== 'admin')
      throw new HttpError(403, 'Only administrators can clean up contacts.')
    const saved = await writeWorkspace(
      env,
      state,
      payments ? { ...state.workspace, payments } : state.workspace,
      { sessionHash: auth.sessionHash, condition, writes },
    )
    if (saved) return true
    const holds = await env.DB.prepare(`SELECT (${condition.sql}) AS ok`)
      .bind(...condition.params)
      .first<{ ok: number }>()
    if (!holds?.ok) {
      if (!(await prepare())) return false
      throw refused()
    }
  }
  throw new HttpError(409, 'The workspace is busy. Try again.')
}

async function apply(env: Env, auth: AuthContext, id: string) {
  await commit(
    env,
    auth,
    async () => {
      const op = await findOp(env, id)
      // The person who reviewed the preview is the one who applies it.
      if (op.actor_id !== auth.member.id)
        throw new HttpError(403, 'Only the administrator who previewed this change can apply it.')
      if (op.status === 'applied') return null // A repeated request after a lost response.
      if (op.status !== 'ready') throw new HttpError(409, 'This change was already undone.')
      if (op.created < Date.now() - previewLife)
        throw new HttpError(409, 'This preview expired. Preview the change again.')
      const state = await ready(env)
      const open: Condition = {
        sql: "EXISTS(SELECT 1 FROM crm_cleanup_ops WHERE id=? AND status='ready')",
        params: [id],
      }
      return op.kind === 'merge'
        ? applyMerge(env, auth, op, state, open)
        : applyBulk(env, auth, op, state, open)
    },
    changed,
  )
  return { ok: true }
}
/** One audit entry per edited contact, naming the fields that change. Written before the edit itself. */
const auditBulk = (
  env: Env,
  auth: AuthContext,
  op: Op,
  fields: string,
  where: string,
  now: string,
  writeId: string,
) =>
  env.DB.prepare(
    `INSERT INTO record_audit(at,entity,record_id,actor_id,action,fields)
    SELECT ?,'contacts',c.id,(SELECT member_id FROM member_sessions WHERE token_hash=?),'updated',${fields}
    FROM crm_cleanup_items i JOIN crm_contacts c ON c.id=i.contact_id WHERE i.op_id=? AND ${where} AND ${written}`,
  ).bind(now, auth.sessionHash, op.id, writeId)
const auditDeals = (env: Env, auth: AuthContext, op: Op, now: string, writeId: string) =>
  env.DB.prepare(
    `INSERT INTO record_audit(at,entity,record_id,actor_id,action,fields)
    SELECT ?,'deals',d.id,(SELECT member_id FROM member_sessions WHERE token_hash=?),'updated','["contactId"]'
    FROM crm_cleanup_refs m JOIN crm_deals d ON d.id=m.ref
    WHERE m.op_id=? AND m.kind='deal' AND d.contact_id=? AND ${written}`,
  ).bind(now, auth.sessionHash, op.id, JSON.parse(op.plan).keepId, writeId)
const mark = (env: Env, auth: AuthContext, id: string, status: 'applied' | 'undone', writeId: string) =>
  env.DB.prepare(
    `UPDATE crm_cleanup_ops SET status=?,${status}=?,undone_by=? WHERE id=? AND ${written}`,
  ).bind(status, Date.now(), status === 'undone' ? auth.member.name || auth.member.email : null, id, writeId)

function applyBulk(env: Env, auth: AuthContext, op: Op, state: WorkspaceState, open: Condition): Write {
  const changes: BulkChanges = JSON.parse(op.plan)
  const now = currentValues(changes)
  const data = patchedData(changes, 'after')
  const at = new Date().toISOString()
  return {
    state,
    condition: all(open, {
      sql: `NOT EXISTS(SELECT 1 FROM crm_cleanup_items i LEFT JOIN crm_contacts c ON c.id=i.contact_id
        WHERE i.op_id=? AND (c.id IS NULL OR ${now.sql}<>i.before))`,
      params: [op.id, ...now.args],
    }),
    writes: (writeId) => [
      mark(env, auth, op.id, 'applied', writeId),
      auditBulk(env, auth, op, editedFields(changes, true), '1', at, writeId),
      env.DB.prepare(
        `UPDATE crm_contacts AS c SET data=${data.sql},updated=? FROM crm_cleanup_items i
        WHERE i.op_id=? AND i.contact_id=c.id AND ${written}`,
      ).bind(...data.args, at, op.id, writeId),
      recordAuditPrune(env, at, writeId),
    ],
  }
}

async function items(env: Env, id: string) {
  const { results } = await env.DB.prepare(
    'SELECT contact_id,before,after FROM crm_cleanup_items WHERE op_id=?',
  )
    .bind(id)
    .all<Item>()
  return results
}
async function applyMerge(
  env: Env,
  auth: AuthContext,
  op: Op,
  state: WorkspaceState,
  open: Condition,
): Promise<Write> {
  const { keepId, others }: { keepId: string; others: string[] } = JSON.parse(op.plan)
  const rows = await items(env, op.id)
  const after = read(rows.find((r) => r.contact_id === keepId)!.after!)
  const contacts = rows.map((r) => read(r.before))
  checkPayments(state, others)
  await checkLinks(env, others)
  await checkInFlight(env, others)
  const moved = state.workspace.payments.filter((p) => p.contactId && others.includes(p.contactId))
  const list = JSON.stringify(others)
  return {
    state,
    payments: moved.length
      ? state.workspace.payments.map((p) => (moved.includes(p) ? { ...p, contactId: keepId } : p))
      : undefined,
    condition: all(
      open,
      {
        sql: `NOT EXISTS(SELECT 1 FROM crm_cleanup_items i LEFT JOIN crm_contacts c ON c.id=i.contact_id
          WHERE i.op_id=? AND (c.id IS NULL OR c.data<>i.before))`,
        params: [op.id],
      },
      { sql: idle, params: [list, list, list] },
      { sql: unlinked, params: [list] },
      await noOptOut(after.emailConsent ? contacts : [], after.smsConsent ? contacts : []),
    ),
    writes: (writeId) => {
      const run = (sql: string, ...params: (string | number | null)[]) =>
        env.DB.prepare(sql + ' AND ' + written).bind(...params, writeId)
      const record = (kind: string, select: string, ...params: string[]) =>
        run(
          `INSERT INTO crm_cleanup_refs(op_id,kind,ref,contact_id,n) SELECT ?,?,${select}`,
          op.id,
          kind,
          ...params,
        )
      const now = new Date().toISOString()
      return [
        mark(env, auth, op.id, 'applied', writeId),
        run(
          `UPDATE automation_outbox SET status='skipped',error='The contact was merged before delivery.',updated_at=?
          WHERE contact_id IN ${inside} AND status='queued' AND channel<>'chat'`,
          Date.now(),
          list,
        ),
        run(
          `UPDATE campaign_recipients SET status='skipped',address=NULL WHERE contact_id IN ${inside} AND ${liveCampaign}`,
          list,
        ),
        ...references.flatMap((r) => [
          record(
            r.kind,
            `${r.ref},${r.column},1 FROM ${r.table} WHERE ${r.column} IN ${inside}${scope(r)}`,
            list,
          ),
          run(
            `UPDATE ${r.table} SET ${assign(r, '?')} WHERE ${r.column} IN ${inside}${scope(r)}`,
            keepId,
            list,
          ),
        ]),
        env.DB.prepare(
          `INSERT INTO crm_cleanup_refs(op_id,kind,ref,contact_id,n) SELECT ?,'activity',${activityRef},contact_id,count(*)
          FROM crm_activity WHERE contact_id IN ${inside} AND ${written} GROUP BY 3,4`,
        ).bind(op.id, list, writeId),
        run(`UPDATE crm_activity SET contact_id=? WHERE contact_id IN ${inside}`, keepId, list),
        record(
          'list',
          `list_id,contact_id,1 FROM crm_contact_list_members WHERE contact_id IN ${inside}`,
          list,
        ),
        record(
          'list-added',
          `list_id,?,1 FROM (SELECT DISTINCT list_id FROM crm_contact_list_members WHERE contact_id IN ${inside}
            AND list_id NOT IN (SELECT list_id FROM crm_contact_list_members WHERE contact_id=?)) WHERE 1`,
          keepId,
          list,
          keepId,
        ),
        run(
          `INSERT INTO crm_contact_list_members(list_id,contact_id) SELECT ref,contact_id FROM crm_cleanup_refs WHERE op_id=? AND kind='list-added'`,
          op.id,
        ),
        record(
          'payment',
          `json_extract(value,'$[0]'),json_extract(value,'$[1]'),1 FROM json_each(?) WHERE 1`,
          JSON.stringify(moved.map((p) => [p.id, p.contactId])),
        ),
        // Deals now belong to the kept contact, so the ledger names exactly the ones that moved.
        auditDeals(env, auth, op, now, writeId),
        recordAuditWrite(env, 'contacts', 'updated', [after], now, writeId, auth.sessionHash),
        recordAuditWrite(env, 'contacts', 'deleted', others, now, writeId, auth.sessionHash),
        run(
          'UPDATE crm_contacts SET data=(SELECT after FROM crm_cleanup_items WHERE op_id=? AND contact_id=?),updated=? WHERE id=?',
          op.id,
          keepId,
          now,
          keepId,
        ),
        run(`DELETE FROM crm_contacts WHERE id IN ${inside}`, list),
        recordAuditPrune(env, now, writeId),
      ]
    },
  }
}

async function undo(env: Env, auth: AuthContext, id: string): Promise<UndoResult> {
  const op = await findOp(env, id)
  let result: UndoResult = { restored: 0, kept: 0, notes: [] }
  await commit(
    env,
    auth,
    async () => {
      const current = await findOp(env, id)
      if (current.status === 'undone') throw new HttpError(409, 'This change was already undone.')
      if (current.status !== 'applied') throw invalid()
      if (current.created < Date.now() - undoDays * day)
        throw new HttpError(409, `Changes can be undone for ${undoDays} days.`)
      const state = await ready(env)
      const open: Condition = {
        sql: "EXISTS(SELECT 1 FROM crm_cleanup_ops WHERE id=? AND status='applied')",
        params: [id],
      }
      if (op.kind === 'bulk') return undoBulk(env, auth, op, state, open)
      const { write, notes, restored } = await undoMerge(env, auth, op, state, open)
      result = { restored, kept: 0, notes }
      return write
    },
    () => new HttpError(409, 'These contacts changed while undoing. Try again.'),
  )
  if (op.kind === 'bulk') {
    const counts = await env.DB.prepare(
      'SELECT coalesce(sum(restored),0) AS restored,coalesce(sum(1-restored),0) AS kept FROM crm_cleanup_items WHERE op_id=? AND before<>after',
    )
      .bind(id)
      .first<{ restored: number; kept: number }>()
    const changes: BulkChanges = JSON.parse(op.plan)
    result = {
      ...counts!,
      notes: changes.withdrawEmail || changes.withdrawSms ? ['Withdrawn consent stays off.'] : [],
    }
  }
  // Nothing can use the stored values again.
  await env.DB.batch([
    env.DB.prepare('DELETE FROM crm_cleanup_items WHERE op_id=?').bind(id),
    env.DB.prepare('DELETE FROM crm_cleanup_refs WHERE op_id=?').bind(id),
  ])
  return result
}

function undoBulk(env: Env, auth: AuthContext, op: Op, state: WorkspaceState, open: Condition): Write {
  const changes: BulkChanges = JSON.parse(op.plan)
  if (!reversible(changes)) throw new HttpError(409, 'Withdrawn consent cannot be undone in bulk.')
  const now = currentValues(changes)
  const data = patchedData(changes, 'before')
  const at = new Date().toISOString()
  return {
    state,
    condition: open,
    writes: (writeId) => [
      mark(env, auth, op.id, 'undone', writeId),
      // Contacts edited, merged or removed since the bulk edit keep their newer values.
      env.DB.prepare(
        `UPDATE crm_cleanup_items AS i SET restored=1 WHERE i.op_id=? AND i.before<>i.after
        AND EXISTS(SELECT 1 FROM crm_contacts c WHERE c.id=i.contact_id AND ${now.sql}=i.after) AND ${written}`,
      ).bind(op.id, ...now.args, writeId),
      auditBulk(env, auth, op, editedFields(changes, false), 'i.restored=1', at, writeId),
      env.DB.prepare(
        `UPDATE crm_contacts AS c SET data=${data.sql},updated=? FROM crm_cleanup_items i
        WHERE i.op_id=? AND i.restored=1 AND i.contact_id=c.id AND ${written}`,
      ).bind(...data.args, at, op.id, writeId),
      recordAuditPrune(env, at, writeId),
    ],
  }
}

async function undoMerge(env: Env, auth: AuthContext, op: Op, state: WorkspaceState, open: Condition) {
  const { keepId, others }: { keepId: string; others: string[] } = JSON.parse(op.plan)
  const list = JSON.stringify(others)
  const live = await env.DB.prepare('SELECT data FROM crm_contacts WHERE id=?')
    .bind(keepId)
    .first<{ data: string }>()
  if (!live)
    throw new HttpError(
      409,
      'The kept contact was merged or removed later. Undo that change first, if you can.',
    )
  await checkInFlight(env, [keepId])
  const rows = await items(env, op.id)
  const row = rows.find((r) => r.contact_id === keepId)!
  const current = read(live.data)
  const removed = rows.filter((r) => r.contact_id !== keepId).map((r) => read(r.before))
  const optOuts = await optOutsFor(env, [current, ...rows.map((r) => read(r.before))])
  const { contact, kept } = await restoreKept(read(row.before), read(row.after!), current, optOuts)
  const back = await Promise.all(
    removed.map(async (c) => {
      const next = { ...c }
      await restoreConsent(next, c, current, optOuts)
      return next
    }),
  )
  const people = [contact, ...back]
  const originals = rows.map((r) => read(r.before))
  const { results: paid } = await env.DB.prepare(
    "SELECT ref,contact_id FROM crm_cleanup_refs WHERE op_id=? AND kind='payment'",
  )
    .bind(op.id)
    .all<{ ref: string; contact_id: string }>()
  const owner = new Map(paid.map((p) => [p.ref, p.contact_id]))
  const write: Write = {
    state,
    payments: paid.length
      ? state.workspace.payments.map((p) =>
          p.contactId === keepId && owner.has(p.id) ? { ...p, contactId: owner.get(p.id)! } : p,
        )
      : undefined,
    condition: all(
      open,
      { sql: 'EXISTS(SELECT 1 FROM crm_contacts WHERE id=? AND data=?)', params: [keepId, live.data] },
      { sql: `NOT EXISTS(SELECT 1 FROM crm_contacts WHERE id IN ${inside})`, params: [list] },
      { sql: idle, params: [JSON.stringify([keepId]), JSON.stringify([keepId]), JSON.stringify([keepId])] },
      await noOptOut(
        people.filter((c) => c.emailConsent),
        people.filter((c) => c.smsConsent),
      ),
    ),
    writes: (writeId) => {
      const run = (sql: string, ...params: (string | number)[]) =>
        env.DB.prepare(sql + ' AND ' + written).bind(...params, writeId)
      const now = new Date().toISOString()
      const refs = '(SELECT ref FROM crm_cleanup_refs WHERE op_id=? AND kind=?)'
      return [
        mark(env, auth, op.id, 'undone', writeId),
        auditDeals(env, auth, op, now, writeId),
        recordAuditWrite(env, 'contacts', 'created', back, now, writeId, auth.sessionHash),
        recordAuditWrite(env, 'contacts', 'updated', [contact], now, writeId, auth.sessionHash),
        recordAuditPrune(env, now, writeId),
        insertRows(env, 'contacts', back, now, writeId),
        run('UPDATE crm_contacts SET data=?,updated=? WHERE id=?', JSON.stringify(contact), now, keepId),
        // Only references that still point to the kept contact go back. New ones stay with it.
        ...references.map((r) =>
          run(
            `UPDATE ${r.table} SET ${assign(r, `(SELECT m.contact_id FROM crm_cleanup_refs m WHERE m.op_id=? AND m.kind=? AND m.ref=${r.ref})`)}
            WHERE ${r.column}=?${scope(r)} AND ${r.ref} IN ${refs}`,
            op.id,
            r.kind,
            keepId,
            op.id,
            r.kind,
          ),
        ),
        ...others.map((id) =>
          run(
            `UPDATE crm_activity SET contact_id=? WHERE rowid IN (SELECT a.row FROM (
              SELECT rowid AS row,${activityRef} AS ref,row_number() OVER (PARTITION BY at,kind,text ORDER BY rowid) AS place
              FROM crm_activity WHERE contact_id=?) a JOIN crm_cleanup_refs m
              ON m.op_id=? AND m.kind='activity' AND m.ref=a.ref AND m.contact_id=? WHERE a.place<=m.n)`,
            id,
            keepId,
            op.id,
            id,
          ),
        ),
        run(
          `INSERT OR IGNORE INTO crm_contact_list_members(list_id,contact_id) SELECT m.ref,m.contact_id FROM crm_cleanup_refs m
          WHERE m.op_id=? AND m.kind='list' AND EXISTS(SELECT 1 FROM crm_contact_list_members WHERE list_id=m.ref AND contact_id=?)`,
          op.id,
          keepId,
        ),
        run(
          `DELETE FROM crm_contact_list_members WHERE contact_id=? AND list_id IN ${refs}`,
          keepId,
          op.id,
          'list-added',
        ),
      ]
    },
  }
  const notes = [
    ...(kept.length ? ['Later edits to ' + kept.join(', ') + ' were kept.'] : []),
    ...(people.some((c) => {
      const was = originals.find((o) => o.id === c.id)!
      return (was.emailConsent && !c.emailConsent) || (was.smsConsent && !c.smsConsent)
    })
      ? ['Consent that is off now stays off. Review it on each contact.']
      : []),
  ]
  return { write, notes, restored: back.length + 1 }
}
