import { canAccess, type AuthContext, type Env } from './platform'
import { HttpError, isObject, json, readJsonObject, requiredText } from './http'
import { decode, phoneKey } from './records'
import type { Contact } from '../src/model'
import {
  fields,
  operators,
  usable,
  phoneText,
  takesValue,
  type Criteria,
  type Rule,
} from '../src/contact-filters'

const invalid = () => new HttpError(400, 'Check the list and filter conditions.')
export function criteria(v: unknown): Criteria {
  if (
    !isObject(v) ||
    typeof v.q !== 'string' ||
    v.q.length > 200 ||
    typeof v.list !== 'string' ||
    v.list.length > 256 ||
    (v.mode !== 'all' && v.mode !== 'any') ||
    !Array.isArray(v.rules) ||
    v.rules.length > 12
  )
    throw invalid()
  const rules = v.rules.map((r) => {
    if (
      !isObject(r) ||
      typeof r.field !== 'string' ||
      !Object.hasOwn(fields, r.field) ||
      typeof r.value !== 'string' ||
      r.value.length > 256
    )
      throw invalid()
    const rule = r as Rule
    if (!operators(rule.field).includes(rule.op) || !usable(rule)) throw invalid()
    return { field: rule.field, op: rule.op, value: takesValue(rule.op) ? rule.value.trim() : '' }
  })
  return { q: v.q.trim(), mode: v.mode === 'any' ? 'any' : 'all', list: v.list, rules }
}
type Saved = { id: string; name: string; created_by: string; criteria: string | null }
const missing = () => new HttpError(404, 'List no longer available. Refresh Contacts.')
async function find(env: Env, id: string) {
  const row = await env.DB.prepare('SELECT * FROM crm_contact_lists WHERE id=?').bind(id).first<Saved>()
  if (!row) throw missing()
  return row
}
// Quoting the full string first keeps quotes and backslashes in individual tag values intact.
const tags =
  "json_each('[' || replace(json_quote(replace(replace(coalesce(json_extract(c.data,'$.tags'),''),';',','),char(10),',')),',','\",\"') || ']')"
const cleaned = "trim(value,char(9)||char(13)||' ')"
const phone = "lower(trim(coalesce(c.phone,''),char(9)||char(10)||char(13)||' '))"
export async function filterSql(env: Env, query: Criteria) {
  const bindings: string[] = []
  const bind = (v: string) => {
    bindings.push(v)
    return '?'
  }
  function test({ field, op, value }: Rule) {
    const term = value.toLowerCase()
    if (field === 'tag') {
      const tag =
        op === 'blank' || op === 'present' ? cleaned + "<>''" : 'lower(' + cleaned + ')=' + bind(term)
      return (
        (op === 'not' || op === 'blank' ? 'NOT ' : '') +
        'EXISTS (SELECT 1 FROM ' +
        tags +
        ' WHERE ' +
        tag +
        ')'
      )
    }
    if (field === 'emailConsent' || field === 'smsConsent')
      return "coalesce(json_extract(c.data,'$." + field + "'),0)=" + (op === 'yes' ? 1 : 0)
    const col = field === 'notes' ? "json_extract(c.data,'$.notes')" : 'c.' + field
    const x =
      field === 'phone' ? phone : 'lower(trim(coalesce(' + col + ",''),char(9)||char(10)||char(13)||' '))"
    const v = field === 'phone' ? phoneText(term) : term
    if (op === 'present' || op === 'blank') return x + (op === 'present' ? "<>''" : "=''")
    if (op === 'starts') {
      const starts = 'instr(' + x + ',' + bind(v) + ')=1'
      if (field !== 'phone' || term.startsWith('+')) return starts
      return (
        '(' +
        starts +
        ' OR (' +
        x +
        " GLOB '1*' AND substr(" +
        x +
        ",1,11) NOT GLOB '*[^0-9]*' AND (length(" +
        x +
        ')=11 OR substr(' +
        x +
        ",12,1)='x') AND instr(substr(" +
        x +
        ',2),' +
        bind(v) +
        ')=1))'
      )
    }
    if (op === 'ends') return 'substr(' + x + ',-length(' + bind(v) + '))=' + bind(v)
    if (op === 'contains' || op === 'excludes')
      return 'instr(' + x + ',' + bind(v) + ')' + (op === 'contains' ? '>0' : '=0')
    return x + (op === 'equals' ? '=' : '<>') + bind(v)
  }
  async function where(f: Criteria, nested = false): Promise<string> {
    const all: string[] = []
    const q = f.q.toLowerCase()
    if (q) {
      bindings.push(q, q, q, phoneKey(q) || q, q)
      all.push(
        "(instr(lower(c.name),?) OR instr(lower(c.company),?) OR instr(c.email,?) OR instr(c.phone,?) OR instr(lower(json_extract(c.data,'$.tags')),?))",
      )
    }
    if (f.list.toLowerCase().startsWith('list:'))
      all.push(test({ field: 'tag', op: 'equals', value: f.list }))
    else if (f.list) {
      if (nested) throw invalid()
      const row = await find(env, f.list)
      if (row.criteria) all.push('(' + (await where(criteria(JSON.parse(row.criteria)), true)) + ')')
      else
        all.push(
          'c.id IN (SELECT contact_id FROM crm_contact_list_members WHERE list_id=' + bind(row.id) + ')',
        )
    }
    if (f.rules.length) all.push('(' + f.rules.map(test).join(f.mode === 'all' ? ' AND ' : ' OR ') + ')')
    return all.join(' AND ') || '1'
  }
  return { where: await where(query), bindings }
}

export async function contactLists(request: Request, env: Env, auth: AuthContext) {
  const m = auth.member
  if (!canAccess(m, 'Contacts')) throw new HttpError(403, 'Missing Contacts access.')
  const editable = (row: Saved) => m.role === 'admin' || row.created_by === m.id
  if (request.method === 'GET') {
    const rows = await env.DB.prepare(
      'SELECT * FROM crm_contact_lists ORDER BY name COLLATE NOCASE',
    ).all<Saved>()
    const options = new URL(request.url).searchParams.has('listsOnly')
      ? undefined
      : await env.DB.prepare(
          'SELECT min(' +
            cleaned +
            ') AS label FROM crm_contacts c, ' +
            tags +
            ' WHERE ' +
            cleaned +
            "<>'' GROUP BY lower(" +
            cleaned +
            ') ORDER BY lower(' +
            cleaned +
            ')',
        ).all<{ label: string }>()
    return json({
      tags: options?.results.map((t) => t.label),
      lists: rows.results.map((r) => ({
        id: r.id,
        name: r.name,
        smart: r.criteria !== null,
        editable: editable(r),
      })),
    })
  }
  if (request.method !== 'POST') throw new HttpError(405, 'Use GET or POST.')
  const data = await readJsonObject(request, 128000)
  const action = data.action
  if (action === 'query') {
    const { where, bindings } = await filterSql(env, criteria(data.filters))
    const offset = Number(data.offset || 0)
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 10000000) throw invalid()
    const sql = ' FROM crm_contacts c WHERE ' + where
    const [rows, count] = await env.DB.batch<{ data: string; total: number }>([
      env.DB.prepare('SELECT c.data' + sql + ' ORDER BY c.rowid DESC LIMIT 50 OFFSET ?').bind(
        ...bindings,
        offset,
      ),
      env.DB.prepare('SELECT count(*) AS total' + sql).bind(...bindings),
    ])
    return json({ contacts: decode<Contact>(rows.results), total: count.results[0].total })
  }
  const selection = () => {
    if (
      !Array.isArray(data.ids) ||
      !data.ids.length ||
      data.ids.length > 1000 ||
      data.ids.some((x) => typeof x !== 'string' || !x || x.length > 100)
    )
      throw invalid()
    return JSON.stringify(data.ids)
  }
  const add = (id: string, ids: string) =>
    env.DB.prepare(
      'INSERT OR IGNORE INTO crm_contact_list_members (list_id,contact_id) SELECT ?,id FROM crm_contacts WHERE id IN (SELECT value FROM json_each(?))',
    ).bind(id, ids)
  if (action === 'create') {
    const name = requiredText(data.name, 'list name', 80).replace(/\s+/g, ' ')
    const kind = data.kind
    if (typeof kind !== 'string' || !['smart', 'empty', 'selected', 'snapshot'].includes(kind))
      throw invalid()
    const filter = criteria(data.filters)
    if (
      kind === 'smart' &&
      ((filter.list && !filter.list.toLowerCase().startsWith('list:')) ||
        (!filter.list && !filter.q && !filter.rules.length))
    )
      throw invalid()
    if (await env.DB.prepare('SELECT 1 FROM crm_contact_lists WHERE name=?').bind(name).first())
      throw new HttpError(409, 'A list with that name already exists.')
    const id = crypto.randomUUID()
    const writes = [
      env.DB.prepare('INSERT INTO crm_contact_lists (id,name,created_by,criteria) VALUES (?,?,?,?)').bind(
        id,
        name,
        m.id,
        kind === 'smart' ? JSON.stringify(filter) : null,
      ),
    ]
    if (kind === 'selected') writes.push(add(id, selection()))
    if (kind === 'snapshot') {
      const { where, bindings } = await filterSql(env, filter)
      writes.push(
        env.DB.prepare(
          'INSERT INTO crm_contact_list_members (list_id,contact_id) SELECT ?,c.id FROM crm_contacts c WHERE ' +
            where,
        ).bind(id, ...bindings),
      )
    }
    await env.DB.batch(writes)
    return json({ id })
  }
  const row = await find(env, requiredText(data.id, 'list', 100))
  if (!editable(row))
    throw new HttpError(403, 'Only the list creator or an administrator can change this list.')
  if (action === 'delete') {
    await env.DB.prepare('DELETE FROM crm_contact_lists WHERE id=?').bind(row.id).run()
    return json({ ok: true })
  }
  if (row.criteria !== null || !(action === 'add' || action === 'remove')) throw invalid()
  const ids = selection()
  const stmt =
    action === 'add'
      ? add(row.id, ids)
      : env.DB.prepare(
          'DELETE FROM crm_contact_list_members WHERE list_id=? AND contact_id IN (SELECT value FROM json_each(?))',
        ).bind(row.id, ids)
  const result = await stmt.run()
  return json({ changed: result.meta.changes })
}
