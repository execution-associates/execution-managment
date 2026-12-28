import { keyGuard, type PersonalGrant } from './member-mcp'
import type { Contact, Deal, Workspace } from '../src/model'
import { validateWorkspace } from './access'
import { digest, HttpError, isObject, json, readJsonObject } from './http'
import { writeWorkspace, type AuthContext, type Env } from './platform'
import { insertRows, phoneKey, written } from './records'
import { recordAuditWrite, recordAuditPrune } from './record-audit'

type Row = Record<string, unknown>
type Link = [string, string, string]
const value = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const key = (v: unknown) => value(v).toLowerCase()
const bad = (reason: string): never => {
  throw new HttpError(400, reason)
}
const id = () => crypto.randomUUID()
function names(workspace: Workspace) {
  function stageFor(pipeline: string, stage?: string) {
    if (pipeline.length > 200 || (stage?.length ?? 0) > 200)
      bad('Check your pipeline and stage names (200 characters maximum).')
    let p = workspace.pipelines.find((item) => key(item.name) === key(pipeline))
    if (!p) {
      if (workspace.pipelines.length >= 100)
        bad('Review the pipeline mapping. This workspace has reached 100 pipelines.')
      workspace.pipelines.push((p = { id: id(), name: pipeline }))
    }
    if (!stage) return p.id
    const s = workspace.stages.find((item) => item.pipelineId === p.id && key(item.name) === key(stage))
    if (s) return s.id
    if (workspace.stages.length >= 500)
      bad('Review the stage mapping. This workspace has reached 500 stages.')
    const stageId = id()
    workspace.stages.push({ id: stageId, name: stage, pipelineId: p.id, outcome: 'open', color: '#9162bf' })
    return stageId
  }
  return stageFor
}

// Match ambiguities are reported per row. Never choose the first of several owners.
function index() {
  const byKey = new Map<string, string>()
  return {
    get: (k: string) => (k ? byKey.get(k) : undefined),
    add: (k: string, v: string) => {
      if (k) byKey.set(k, byKey.has(k) && byKey.get(k) !== v ? '' : v)
    },
  }
}
async function matches(env: Env, source: string, rows: Row[], dealKeys: string[]) {
  const external = index(),
    emails = index(),
    phones = index(),
    deals = index()
  const ids = JSON.stringify(
    rows.map((r) => value(dealKeys.length ? r.contactExternalId : r.externalId)).filter(Boolean),
  )
  const linkSql =
    'SELECT external_id,record_id FROM crm_import_links WHERE source=? AND entity=? AND external_id IN (SELECT value FROM json_each(?))'
  const results = await env.DB.batch<Row>([
    env.DB.prepare(linkSql).bind(source, 'contacts', ids),
    env.DB.prepare('SELECT email,id FROM crm_contacts WHERE email IN (SELECT value FROM json_each(?))').bind(
      JSON.stringify(rows.map((r) => key(r.email)).filter(Boolean)),
    ),
    env.DB.prepare('SELECT phone,id FROM crm_contacts WHERE phone IN (SELECT value FROM json_each(?))').bind(
      JSON.stringify(rows.map((r) => !key(r.email) && phoneKey(value(r.phone))).filter(Boolean)),
    ),
    env.DB.prepare(linkSql).bind(source, 'deals', JSON.stringify(dealKeys)),
  ])
  for (const row of results[0].results) external.add(String(row.external_id), String(row.record_id))
  for (const row of results[1].results) emails.add(String(row.email), String(row.id))
  for (const row of results[2].results) phones.add(String(row.phone), String(row.id))
  for (const row of results[3].results) deals.add(String(row.external_id), String(row.record_id))
  return { external, emails, phones, deals }
}
export async function importRoute(request: Request, env: Env, auth: AuthContext) {
  if (auth.member.role !== 'admin' || !auth.member.active)
    throw new HttpError(403, 'Only administrators can import records.')
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST.')
  const input = await readJsonObject(request, 600000)
  return processImport(env, auth, input)
}

export async function processImport(env: Env, auth: AuthContext | PersonalGrant, input: Row) {
  const grant = 'grants' in auth ? auth : undefined
  if (
    !auth.member.active ||
    auth.member.role !== 'admin' ||
    (grant && (!grant.grants.includes('import_salesforce') || input.source !== 'salesforce'))
  )
    throw new HttpError(403, 'Import permission required.')
  const sessionHash = 'sessionHash' in auth ? auth.sessionHash : undefined
  const agent = grant
    ? { id: auth.member.id, source: grant.oauth ? ('oauth' as const) : ('key' as const) }
    : undefined
  const { entity, runId, batch } = input
  const source = key(input.source)
  if (
    (input.action !== 'batch' && !(input.action === 'preview' && entity === 'contacts')) ||
    (entity !== 'contacts' && entity !== 'deals') ||
    !source ||
    source.length > 80 ||
    typeof runId !== 'string' ||
    !/^[\w.-]{1,100}$/.test(runId) ||
    typeof batch !== 'number' ||
    !Number.isSafeInteger(batch) ||
    batch < 0 ||
    !Array.isArray(input.rows) ||
    input.rows.length > 200 ||
    !input.rows.every(isObject)
  )
    throw new HttpError(400, 'Use a named source and up to 200 mapped records per batch.')
  const rows = input.rows as Row[]
  const hash = await digest(JSON.stringify(input))
  const receipt =
    input.action === 'preview'
      ? null
      : await env.DB.prepare(
          'SELECT digest,result FROM crm_import_batches WHERE run=? AND entity=? AND batch=?',
        )
          .bind(runId, entity, batch)
          .first<{ digest: string; result: string }>()
  if (receipt) {
    if (receipt.digest !== hash)
      throw new HttpError(
        409,
        'This batch was imported with different data. Start a new import to change the mapping.',
      )
    return json({ ...JSON.parse(receipt.result), replayed: true })
  }
  const ws = auth.state.workspace
  const next = { ...ws, pipelines: [...ws.pipelines], stages: [...ws.stages] }
  const stageFor = names(next)
  if (input.holdDeals === true && input.pipelines !== undefined)
    throw new HttpError(400, 'Choose either Imported or the source stages.')
  if (input.pipelines !== undefined) {
    if (!Array.isArray(input.pipelines) || input.pipelines.length > 100)
      throw new HttpError(400, 'Invalid pipeline plan.')
    for (const p of input.pipelines) {
      if (!isObject(p) || !value(p.name) || !Array.isArray(p.stages))
        throw new HttpError(400, 'Check the pipeline names and stages.')
      stageFor(value(p.name))
      for (const s of p.stages) {
        if (!isObject(s) || !value(s.name)) throw new HttpError(400, 'Check stage names.')
        stageFor(value(p.name), value(s.name))
      }
    }
  }
  const now = new Date().toISOString()
  // Unnumbered deals keep a stable identity across changes to the stage or amount.
  const dealKeys =
    entity === 'deals'
      ? await Promise.all(
          rows.map(async (r) =>
            value(r.externalId)
              ? 'id:' + value(r.externalId)
              : 'row:' +
                (await digest(
                  JSON.stringify([key(r.pipeline), key(r.title), value(r.contactExternalId) || key(r.email)]),
                )),
          ),
        )
      : []
  const { external, emails, phones, deals } = await matches(env, source, rows, dealKeys)
  const links: Link[] = [],
    added: (Contact | Deal)[] = [],
    issues: { row: number; reason: string }[] = []
  let skipped = 0
  for (const [row, r] of rows.entries()) {
    const reject = (reason: string) => issues.push({ row, reason })
    const ext = value(entity === 'contacts' ? r.externalId : r.contactExternalId),
      email = key(r.email),
      phone = value(r.phone),
      digits = phoneKey(phone)
    const notes = value(r.notes),
      custom = r.customFields
    if (
      Object.entries(r).some(
        ([k, v]) => k !== 'customFields' && v != null && (typeof v !== 'string' || v.length > 50000),
      ) ||
      ext.length > 500 ||
      value(r.externalId).length > 500 ||
      email.length > 320 ||
      phone.length > 100 ||
      JSON.stringify(r).length > 100000
    ) {
      reject('Check the field types and lengths.')
      continue
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      reject('Invalid email address.')
      continue
    }
    const byId = external.get(ext),
      byAddress = email ? emails.get(email) : entity === 'contacts' ? phones.get(digits) : undefined
    if (byAddress === '' || (byId && byAddress && byId !== byAddress)) {
      reject('Ambiguous contact match. Review source ID and address.')
      continue
    }
    const contactId = byId || byAddress
    if (entity === 'contacts') {
      if (!email && !ext && !/^\d{6,18}$/.test(digits)) {
        reject('Map a source ID, email or phone number.')
        continue
      }
      if (
        custom !== undefined &&
        (!isObject(custom) ||
          Object.keys(custom).length > 200 ||
          Object.entries(custom).some(
            ([k, v]) =>
              !k.trim() ||
              k.length > 200 ||
              ['__proto__', 'prototype', 'constructor'].includes(k) ||
              typeof v !== 'string' ||
              v.length > 50000,
          ))
      ) {
        reject('Check custom field names and values.')
        continue
      }
      const recordId = contactId || id()
      if (ext && !byId) {
        external.add(ext, recordId)
        links.push([entity, ext, recordId])
      }
      if (contactId) {
        skipped++
        continue
      }
      added.push({
        id: recordId,
        name: value(r.name) || value(r.company) || email || phone || ext,
        company: value(r.company),
        email,
        phone,
        notes,
        tags: value(r.tags),
        customFields: (custom || {}) as Record<string, string>,
        smsConsent: false,
        emailConsent: false,
      })
      emails.add(email, recordId)
      phones.add(digits, recordId)
    } else {
      const title = value(r.title),
        amount = value(r.value) || '0',
        dealKey = dealKeys[row]
      if (deals.get(dealKey)) {
        skipped++
        continue
      }
      if ((ext || email) && !contactId) {
        reject('Linked contact missing. Import contacts first.')
        continue
      }
      if (!title || !/^\d+(?:\.\d+)?$/.test(amount) || Number(amount) > Number.MAX_SAFE_INTEGER) {
        reject('Check the deal title and amount.')
        continue
      }
      const p = next.pipelines.find((p) => key(p.name) === key(r.pipeline || 'Imported'))
      const matches = next.stages.filter(
        (s) => key(s.name) === key(r.stage) && (!r.pipeline || s.pipelineId === p?.id),
      )
      const stageId =
        input.holdDeals !== true && matches.length === 1 ? matches[0].id : stageFor('Imported', 'Imported')
      const recordId = id()
      added.push({
        id: recordId,
        title,
        value: Number(amount),
        stageId,
        contactId: contactId || '',
        ownerId: auth.member.id,
        updatedAt: now,
        notes,
      })
      deals.add(dealKey, recordId)
      links.push([entity, dealKey, recordId])
    }
  }
  validateWorkspace({ ...next, [entity]: added })
  const result = { imported: added.length, skipped, invalid: issues.length, issues, replayed: false }
  if (input.action === 'preview') return json({ ...result, preview: true })
  // Imported rows bypass event generation, even when an existing workspace has live rules.
  // The same optimistic write guards the records, source links, stages and receipt.
  const saved = await writeWorkspace(env, auth.state, next, {
    sessionHash,
    condition: grant && keyGuard(grant),
    writes: (writeId) => [
      insertRows(env, entity, added, now, writeId),
      ...(added.length
        ? [
            recordAuditWrite(env, entity, 'created', added, now, writeId, sessionHash, undefined, agent),
            recordAuditPrune(env, now, writeId),
          ]
        : []),
      env.DB.prepare(
        "INSERT INTO crm_import_links(source,entity,external_id,record_id) SELECT ?,json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]') FROM json_each(?) WHERE " +
          written,
      ).bind(source, JSON.stringify(links), writeId),
      env.DB.prepare(
        'INSERT INTO crm_import_batches(run,entity,batch,source,digest,result,created) SELECT ?,?,?,?,?,?,? WHERE ' +
          written,
      ).bind(runId, entity, batch, source, hash, JSON.stringify(result), now, writeId),
    ],
  })
  if (!saved) throw new HttpError(409, 'Workspace changed. Retry this batch to continue.')
  return json(result)
}
