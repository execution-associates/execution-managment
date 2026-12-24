import { HttpError, json } from './http'
import type { AuthContext, Env } from './platform'

type Entity = 'contacts' | 'deals'
type Action = 'created' | 'updated' | 'deleted'
const fields = {
  contacts: [
    'name',
    'company',
    'email',
    'phone',
    'smsConsent',
    'emailConsent',
    'notes',
    'tags',
    'customFields',
  ],
  deals: ['title', 'contactId', 'stageId', 'value', 'ownerId', 'notes'],
} as const
const days = 90
const maxEntries = 100_000
const pageSize = 50
const cutoff = (now: string) => new Date(Date.parse(now) - days * 86_400_000).toISOString()
const recordAuditGuard = 'EXISTS (SELECT 1 FROM workspace_state WHERE id=1 AND last_write=?)'

export type RecordAgent =
  { id: string; source: 'key' | 'oauth' | 'playbook' } | { id: null; source: 'shared' }
export function recordAuditWrite(
  env: Env,
  entity: Entity,
  action: Action,
  rows: readonly unknown[],
  now: string,
  writeId: string,
  sessionHash?: string,
  embeddedBefore?: readonly unknown[],
  agent?: RecordAgent,
) {
  const rowId = action === 'deleted' ? 'incoming.value' : "json_extract(incoming.value, '$.id')"
  const oldRows = embeddedBefore
    ? "(SELECT json_extract(value, '$.id') AS id, value AS data FROM json_each(?))"
    : 'crm_' + entity
  // Compare only known fields. Sort custom field keys so object order alone is immaterial.
  const normalized = (record: string) =>
    `(SELECT json_group_object(key, value ORDER BY key)
      FROM json_each(${record}, '$.customFields'))`
  const changed =
    action === 'updated'
      ? `(SELECT json_group_array(f.value ORDER BY f.key)
        FROM json_each(?) f
        WHERE CASE WHEN f.value = 'customFields'
          THEN ${normalized('old.data')} IS NOT ${normalized('incoming.value')}
          ELSE json_type(old.data, '$.' || f.value) IS NOT json_type(incoming.value, '$.' || f.value)
            OR json_extract(old.data, '$.' || f.value) IS NOT json_extract(incoming.value, '$.' || f.value)
        END)`
      : "'[]'"
  const join = action === 'created' ? '' : `JOIN ${oldRows} old ON old.id = ${rowId}`
  return env.DB.prepare(
    `INSERT INTO record_audit (at, entity, record_id, actor_id, agent, action, fields)
     SELECT ?, ?, record_id, COALESCE((SELECT member_id FROM member_sessions WHERE token_hash = ?),?), ?, ?, changed
     FROM (SELECT ${rowId} AS record_id, ${changed} AS changed
           FROM json_each(?) incoming ${join}
           WHERE ${recordAuditGuard})
     WHERE ? != 'updated' OR changed != '[]'`,
  ).bind(
    now,
    entity,
    sessionHash ?? null,
    agent?.id ?? null,
    agent?.source ?? null,
    action,
    ...(action === 'updated' ? [JSON.stringify(fields[entity])] : []),
    JSON.stringify(rows),
    ...(action !== 'created' && embeddedBefore ? [JSON.stringify(embeddedBefore)] : []),
    writeId,
    action,
  )
}

export function recordAuditPrune(env: Env, now: string, writeId?: string) {
  const guard = writeId === undefined ? '' : ' AND ' + recordAuditGuard
  return env.DB.prepare(
    `DELETE FROM record_audit
     WHERE (at < ? OR id <= (SELECT max(id) FROM record_audit) - ?)${guard}`,
  ).bind(cutoff(now), maxEntries, ...(writeId === undefined ? [] : [writeId]))
}

type Row = {
  id: number
  at: string
  entity: Entity
  recordId: string
  actorId: string | null
  action: Action
  fields: string
}

export async function recordAuditRoute(request: Request, env: Env, auth: AuthContext) {
  if (!auth.member.active || auth.member.role !== 'admin')
    throw new HttpError(403, 'Administrator access is required.')
  if (request.method !== 'GET') throw new HttpError(405, 'Use GET.')
  const params = new URL(request.url).searchParams
  const entity = params.get('entity')
  const recordId = params.get('recordId')?.trim()
  const actorId = params.get('actorId')?.trim()
  const before = params.get('before')
  if (
    (entity && entity !== 'contacts' && entity !== 'deals') ||
    (recordId && recordId.length > 256) ||
    (actorId && actorId.length > 256) ||
    (before !== null && (!/^[1-9]\d*$/.test(before) || !Number.isSafeInteger(Number(before))))
  )
    throw new HttpError(400, 'Invalid audit filter.')

  const where = ['at >= ?']
  const args: (string | number)[] = [cutoff(new Date().toISOString())]
  if (entity) {
    where.push('entity = ?')
    args.push(entity)
  }
  if (recordId) {
    where.push('record_id = ?')
    args.push(recordId)
  }
  if (actorId) {
    where.push('actor_id = ?')
    args.push(actorId)
  }
  if (before) {
    where.push('id < ?')
    args.push(Number(before))
  }
  const { results } = await env.DB.prepare(
    `SELECT id, at, entity, record_id AS recordId, actor_id AS actorId, agent, action, fields
     FROM record_audit WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`,
  )
    .bind(...args, pageSize + 1)
    .all<Row>()
  const entries = results.slice(0, pageSize).map((row) => ({
    ...row,
    fields: JSON.parse(row.fields) as string[],
  }))
  return json({ entries, nextBefore: results.length > pageSize ? entries.at(-1)!.id : null })
}
