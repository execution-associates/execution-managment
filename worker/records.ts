import { Effect, Schema } from 'effect'
import * as Fx from './effects'
import { Contact, Deal, FileEntry, type Member, Workspace } from '../src/model'
import type { Env, WorkspaceState } from './platform'
import { HttpError } from './http'
import { parseStored } from './stored'

export const written = 'EXISTS(SELECT 1 FROM workspace_state WHERE id=1 AND last_write=?)'
type Collection = 'contacts' | 'deals'
type Row = { data: string }
const decodeContact = parseStored(Contact)
const decodeDeal = parseStored(Deal)
const decodeWorkspace = parseStored(Workspace)
const decodeFile = Schema.decodeUnknownSync(FileEntry)
const contactsFrom = (rows: Row[]) => rows.map((row) => decodeContact(row.data))
const dealsFrom = (rows: Row[]) => rows.map((row) => decodeDeal(row.data))
export const phoneKey = (value: string) => value.replace(/[ ()+.-]/g, '')

export function loadState(env: Env): Effect.Effect<WorkspaceState | null, Fx.RequestError> {
  return Effect.gen(function* () {
    // Read the core and all three preview pages at the same revision.
    const [base, contacts, deals, files] = yield* Fx.query(() =>
      env.DB.batch<Record<string, unknown>>([
        env.DB.prepare(
          'SELECT document,revision,(SELECT count(*) FROM crm_contacts) AS contacts,(SELECT count(*) FROM crm_deals) AS deals FROM workspace_state WHERE id=1',
        ),
        env.DB.prepare('SELECT data FROM crm_contacts ORDER BY rowid DESC LIMIT 100'),
        env.DB.prepare('SELECT data FROM crm_deals ORDER BY rowid DESC LIMIT 100'),
        env.DB.prepare(
          `SELECT id,name,owner_id AS ownerId,media_type AS type,size,created_at AS createdAt,drive_shared AS shared
           FROM workspace_files WHERE drive_shared IS NOT NULL ORDER BY created_at DESC,id DESC LIMIT 100`,
        ),
      ]),
    )
    const row = base.results[0] as
      { document: string; revision: number; contacts: number; deals: number } | undefined
    if (!row) return null
    const workspace = yield* Fx.validate(decodeWorkspace, row.document)
    if (!workspace.files.length) {
      workspace.files = yield* Fx.guard(() =>
        files.results.map((file) => decodeFile({ ...file, shared: Boolean(file.shared) })).reverse(),
      )
    }
    // Local and hosted samples can be seeded after migrations with the older format.
    const embedded = !!(workspace.contacts?.length || workspace.deals?.length)
    if (!embedded) {
      workspace.contacts = (yield* Fx.validate(contactsFrom, contacts.results as Row[])).reverse()
      workspace.deals = (yield* Fx.validate(dealsFrom, deals.results as Row[])).reverse()
      // Keep the shell bounded even when imported notes and custom fields are large.
      for (const list of [workspace.contacts, workspace.deals]) {
        let size = 0
        for (let i = list.length - 1; i >= 0; i--) {
          size += new TextEncoder().encode(JSON.stringify(list[i])).length
          if (size > 500000) {
            list.splice(0, i + 1)
            break
          }
        }
      }
      const related = [...(workspace.projects ?? []), ...(workspace.payments ?? [])].map((p) => p.dealId)
      yield* addRecords(
        env,
        workspace,
        workspace.deals.filter((d) => related.includes(d.id)).map((d) => d.contactId),
        related,
      )
    }
    return {
      workspace,
      revision: row.revision,
      contactCount: embedded ? workspace.contacts.length : row.contacts,
      dealCount: embedded ? workspace.deals.length : row.deals,
      embedded,
    }
  })
}

export function lookup<T extends Collection>(
  env: Env,
  collection: T,
  ids: string[],
): Effect.Effect<Workspace[T], Fx.RequestError> {
  return Effect.gen(function* () {
    if (!ids.length) return [] as unknown as Workspace[T]
    const rows = yield* Fx.query(() =>
      env.DB.prepare('SELECT data FROM crm_' + collection + ' WHERE id IN(SELECT value FROM json_each(?))')
        .bind(JSON.stringify(ids))
        .all<Row>(),
    )
    return (
      collection === 'contacts'
        ? yield* Fx.validate(contactsFrom, rows.results)
        : yield* Fx.validate(dealsFrom, rows.results)
    ) as Workspace[T]
  })
}
export function addRecords(env: Env, ws: Workspace, contactIds: string[] = [], dealIds: string[] = []) {
  return Effect.gen(function* () {
    const missing = [...new Set(dealIds)].filter((id) => id && !ws.deals.some((d) => d.id === id))
    const deals = yield* lookup(env, 'deals', missing)
    const contacts = yield* lookup(
      env,
      'contacts',
      [...new Set([...contactIds, ...deals.map((d) => d.contactId)])].filter(
        (id) => id && !ws.contacts.some((c) => c.id === id),
      ),
    )
    ws.contacts.push(...contacts)
    ws.deals.push(...deals)
  })
}
export function contactForEmail(env: Env, email: string) {
  return Effect.gen(function* () {
    const row = yield* Fx.query(() =>
      env.DB.prepare('SELECT data FROM crm_contacts WHERE email=? ORDER BY rowid LIMIT 1')
        .bind(email.toLowerCase().trim())
        .first<Row>(),
    )
    return row ? yield* Fx.validate(decodeContact, row.data) : undefined
  })
}
export function totals(env: Env, member: Member) {
  return Effect.gen(function* () {
    const query = member.role === 'member' ? ' WHERE owner_id=?' : ''
    const q = env.DB.prepare(
      'SELECT stage_id,count(*) AS count,sum(amount) AS value FROM crm_deals' + query + ' GROUP BY stage_id',
    )
    const rows = yield* Fx.query(() =>
      (query ? q.bind(member.id) : q).all<{ stage_id: string; count: number; value: number }>(),
    )
    return Object.fromEntries(rows.results.map(({ stage_id, count, value }) => [stage_id, { count, value }]))
  })
}
export function scopedDeals(member?: Member) {
  return member?.role === 'member'
    ? { where: 'owner_id=?', args: [member.id] }
    : { where: '1', args: [] as string[] }
}
export function contactPage(env: Env, q: string, offset: number, limit: number) {
  return Effect.gen(function* () {
    const terms = q.trim().toLowerCase()
    const filters = terms
      ? " WHERE instr(lower(name),?) OR instr(lower(company),?) OR instr(email,?) OR instr(phone,?) OR instr(lower(json_extract(data,'$.tags')),?)"
      : ''
    const args = terms ? [terms, terms, terms, phoneKey(terms) || terms, terms] : []
    const [rows, n] = yield* Fx.query(() =>
      env.DB.batch<Row & { total: number; value: number }>([
        env.DB.prepare(
          'SELECT data FROM crm_contacts' + filters + ' ORDER BY rowid DESC LIMIT ? OFFSET ?',
        ).bind(...args, limit, offset),
        env.DB.prepare('SELECT count(*) AS total FROM crm_contacts' + filters).bind(...args),
      ]),
    )
    return {
      contacts: yield* Fx.validate(contactsFrom, rows.results as Row[]),
      total: Number(n.results[0].total),
    }
  })
}
export function dealPage(
  env: Env,
  member: Member | undefined,
  stageId: string,
  q: string,
  offset: number,
  limit: number,
  contactId = '',
) {
  return Effect.gen(function* () {
    const scope = scopedDeals(member)
    let filters = ' WHERE ' + scope.where
    if (stageId) {
      filters += ' AND stage_id=?'
      scope.args.push(stageId)
    }
    if (contactId) {
      filters += ' AND contact_id=?'
      scope.args.push(contactId)
    }
    if (q) {
      filters +=
        " AND (instr(lower(json_extract(data,'$.title')),?) OR instr(lower(json_extract(data,'$.notes')),?)"
      scope.args.push(q.toLowerCase(), q.toLowerCase())
      if (!member || member.role === 'admin' || member.access.includes('Contacts')) {
        filters +=
          ' OR contact_id IN (SELECT id FROM crm_contacts WHERE instr(lower(name),?) OR instr(lower(company),?))'
        scope.args.push(q.toLowerCase(), q.toLowerCase())
      }
      filters += ')'
    }
    const [rows, n] = yield* Fx.query(() =>
      env.DB.batch<Row & { total: number; value: number }>([
        env.DB.prepare('SELECT data FROM crm_deals' + filters + ' ORDER BY rowid DESC LIMIT ? OFFSET ?').bind(
          ...scope.args,
          limit,
          offset,
        ),
        env.DB.prepare(
          'SELECT count(*) AS total,coalesce(sum(amount),0) AS value FROM crm_deals' + filters,
        ).bind(...scope.args),
      ]),
    )
    return {
      deals: yield* Fx.validate(dealsFrom, rows.results as Row[]),
      total: Number(n.results[0].total),
      value: Number(n.results[0].value),
    }
  })
}
export function changedRows<T extends { id: string }>(before: T[], after: T[]) {
  const old = new Map(before.map((r) => [r.id, r]))
  const added: T[] = [],
    updated: T[] = []
  for (const row of after) {
    const was = old.get(row.id)
    if (!was) added.push(row)
    else if (was !== row && JSON.stringify(was) !== JSON.stringify(row)) updated.push(row)
    old.delete(row.id)
  }
  return { added, updated, removed: [...old.keys()] }
}

export function insertRows(env: Env, collection: Collection, rows: unknown[], now: string, writeId: string) {
  return env.DB.prepare(
    'INSERT INTO crm_' +
      collection +
      "(id,data,updated) SELECT json_extract(value,'$.id'),value,? FROM json_each(?) WHERE " +
      written,
  ).bind(now, JSON.stringify(rows), writeId)
}
export function recordWrites(
  env: Env,
  current: WorkspaceState,
  next: Workspace,
  now: string,
  writeId: string,
) {
  return Effect.gen(function* () {
    const statements: D1PreparedStatement[] = []
    const before = current.workspace
    const removedStages = before.stages
      .filter((stage) => !next.stages.some((s) => s.id === stage.id))
      .map((s) => s.id)
    const changes = changedRows(before.deals, next.deals)
    const oldStages = new Map(before.deals.map((d) => [d.id, d.stageId]))
    const moved = changes.updated.filter((d) => oldStages.get(d.id) !== d.stageId)
    const visits = [...changes.added, ...moved].map((d) => [d.id, d.stageId])
    if (visits.length) {
      const time = Date.parse(now)
      const guard = ' AND EXISTS(SELECT 1 FROM crm_timing_settings WHERE id=1) AND ' + written
      if (moved.length)
        statements.push(
          env.DB.prepare(
            'UPDATE crm_stage_visits SET exited_at=? WHERE exited_at IS NULL AND deal_id IN (SELECT value FROM json_each(?))' +
              guard,
          ).bind(time, JSON.stringify(moved.map((d) => d.id)), writeId),
        )
      statements.push(
        env.DB.prepare(
          "INSERT INTO crm_stage_visits(deal_id,stage_id,entered_at) SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),? FROM json_each(?) WHERE 1=1" +
            guard,
        ).bind(time, JSON.stringify(visits), writeId),
      )
      statements.push(
        env.DB.prepare('DELETE FROM crm_stage_visits WHERE exited_at<? AND ' + written).bind(
          time - 90 * 86400000,
          writeId,
        ),
      )
    }
    if (changes.removed.length)
      statements.push(
        env.DB.prepare(
          'DELETE FROM crm_stage_visits WHERE deal_id IN (SELECT value FROM json_each(?)) AND ' + written,
        ).bind(JSON.stringify(changes.removed), writeId),
      )
    const excluded = JSON.stringify([...changes.removed, ...changes.updated.map((d) => d.id)])
    async function inUse(column: string, ids: string[], kind: string) {
      if (!ids.length) return
      if (
        await env.DB.prepare(
          'SELECT id FROM crm_deals WHERE ' +
            column +
            ' IN(SELECT value FROM json_each(?)) AND id NOT IN(SELECT value FROM json_each(?)) LIMIT 1',
        )
          .bind(JSON.stringify(ids), excluded)
          .first()
      )
        throw new HttpError(409, 'A deal still uses this ' + kind + '. Reassign it first.')
    }
    yield* Fx.wait(inUse('stage_id', removedStages, 'stage'))
    for (const key of ['contacts', 'deals'] as const) {
      const { added, updated, removed } =
        key === 'contacts' ? changedRows(before.contacts, next.contacts) : changes
      const table = 'crm_' + key
      if (key === 'contacts') yield* Fx.wait(inUse('contact_id', removed, 'contact'))
      if (current.embedded) {
        // First write of an older demo seed moves its complete arrays.
        if (next[key].length) statements.push(insertRows(env, key, next[key], now, writeId))
        continue
      }
      if (added.length) {
        if (
          yield* Fx.query(() =>
            env.DB.prepare('SELECT id FROM ' + table + ' WHERE id IN(SELECT value FROM json_each(?)) LIMIT 1')
              .bind(JSON.stringify(added.map((r) => r.id)))
              .first(),
          )
        )
          return yield* new HttpError(409, 'This record already exists. Reload before editing.')
        statements.push(insertRows(env, key, added, now, writeId))
      }
      if (updated.length)
        statements.push(
          env.DB.prepare(
            'UPDATE ' +
              table +
              ' SET data=rows.value,updated=? FROM json_each(?) rows WHERE ' +
              table +
              ".id=json_extract(rows.value,'$.id') AND " +
              written,
          ).bind(now, JSON.stringify(updated), writeId),
        )
      if (removed.length) {
        const ids = JSON.stringify(removed)
        statements.push(
          env.DB.prepare(
            'DELETE FROM ' + table + ' WHERE id IN (SELECT value FROM json_each(?)) AND ' + written,
          ).bind(ids, writeId),
        )
        statements.push(
          env.DB.prepare(
            'DELETE FROM crm_import_links WHERE entity=? AND record_id IN (SELECT value FROM json_each(?)) AND ' +
              written,
          ).bind(key, ids, writeId),
        )
        if (key === 'contacts')
          statements.push(
            env.DB.prepare(
              'DELETE FROM crm_activity WHERE contact_id IN (SELECT value FROM json_each(?)) AND ' + written,
            ).bind(ids, writeId),
          )
      }
      if (key === 'deals') {
        const actions = [...changes.added, ...changes.updated]
          .filter((d) => d.contactId)
          .map((d) => ({
            id: d.contactId,
            text: d.title + ' · ' + (next.stages.find((s) => s.id === d.stageId)?.name || 'Stage changed'),
          }))
        if (actions.length)
          statements.push(
            env.DB.prepare(
              "INSERT INTO crm_activity(contact_id,at,kind,text) SELECT json_extract(value,'$.id'),?,'deal',json_extract(value,'$.text') FROM json_each(?) WHERE " +
                written,
            ).bind(now, JSON.stringify(actions), writeId),
          )
      }
    }
    return statements
  })
}
