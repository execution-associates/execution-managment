import type { Contact, Deal, Message } from '../src/model'
import { canAccess, mergeScopedWorkspace, scopeWorkspace, validateWorkspace } from './access'
import { HttpError, isObject, json, readJsonObject } from './http'
import { writeWorkspace, type AuthContext, type Env } from './platform'
import { addRecords, contactForEmail, contactPage, dealPage, lookup, phoneKey } from './records'

function requireItem<T>(row: T | undefined) {
  if (!row) throw new HttpError(404, 'Record unavailable.')
  return row
}
const invalid = () => new HttpError(400, 'Check the record and try again.')
const stale = () => new HttpError(409, 'This record changed. Reload before saving your edits.')
const owns = (auth: AuthContext, deal: Deal) =>
  auth.member.role !== 'member' || deal.ownerId === auth.member.id

async function timeline(env: Env, auth: AuthContext, contact: Contact) {
  const { member, state } = auth
  const can = (area: Parameters<typeof canAccess>[1]) => canAccess(member, area)
  const deals =
    can('Pipeline') || can('Payments') ? (await dealPage(env, member, '', '', 0, 100, contact.id)).deals : []
  const payments = can('Payments')
    ? state.workspace.payments.filter(
        (payment) =>
          (member.role !== 'member' && payment.contactId === contact.id) ||
          deals.some((d) => d.id === payment.dealId),
      )
    : []
  const messages: Message[] = []
  if (can('Inbox') && (contact.email || contact.phone)) {
    const phone = phoneKey(contact.phone),
      email = contact.email.toLowerCase().trim()
    const other = "CASE WHEN sent=1 THEN json_extract(message,'$.to') ELSE json_extract(message,'$.from') END"
    const list = await env.DB.prepare(
      "SELECT message,is_read FROM mailbox WHERE member_id=? AND folder<>'trash' AND ((?<>'' AND lower(" +
        other +
        ")=?) OR (?<>'' AND replace(" +
        other +
        ",'+','')=?)) ORDER BY position DESC LIMIT 50",
    )
      .bind(member.id, email, email, phone, phone)
      .all<{ message: string; is_read: number }>()
    for (const row of list.results) messages.push({ ...JSON.parse(row.message), read: !!row.is_read })
  }
  const activity: { at: string; kind: string; text: string }[] = []
  if (member.role === 'admin') {
    const events = await env.DB.prepare(
      "SELECT at,kind,text FROM crm_activity WHERE contact_id=? UNION ALL SELECT created_at,'website',substr(notes,1,1200) FROM website_submissions WHERE contact_id=? ORDER BY 1 DESC LIMIT 100",
    )
      .bind(contact.id, contact.id)
      .all<{ at: string; kind: string; text: string }>()
    activity.push(...events.results)
  }
  return { contact, deals: can('Pipeline') ? deals : [], payments, messages, activity }
}
export async function crmRoute(
  request: Request,
  env: Env,
  auth: AuthContext,
  kind: 'contacts' | 'deals',
  id?: string,
) {
  const { member, state } = auth
  const contacts = kind === 'contacts'
  if (!canAccess(member, contacts ? 'Contacts' : 'Pipeline'))
    throw new HttpError(403, 'Missing module access.')
  const ws = state.workspace
  if (request.method === 'GET') {
    if (id) {
      if (contacts) {
        await addRecords(env, ws, [id])
        return json(await timeline(env, auth, requireItem(ws.contacts.find((c) => c.id === id))))
      }
      await addRecords(env, ws, [], [id])
      const deal = requireItem(ws.deals.find((d) => d.id === id && owns(auth, d)))
      return json({
        deal,
        contact: canAccess(member, 'Contacts')
          ? (await lookup(env, 'contacts', [deal.contactId]))[0]
          : undefined,
      })
    }
    const params = new URL(request.url).searchParams
    const q = (params.get('q') || '').trim().slice(0, 200)
    const offset = Math.max(0, Math.min(10000000, Math.floor(Number(params.get('offset')) || 0)))
    const limit = Math.max(1, Math.min(100, Math.floor(Number(params.get('limit')) || 50)))
    if (contacts) return json(await contactPage(env, q, offset, limit))
    const page = await dealPage(
      env,
      member,
      params.get('stageId') || '',
      q,
      offset,
      limit,
      params.get('contactId') || '',
    )
    return json({
      ...page,
      contacts: canAccess(member, 'Contacts')
        ? await lookup(
            env,
            'contacts',
            page.deals.map((d) => d.contactId),
          )
        : [],
    })
  }
  if (request.method !== 'POST' || id) throw new HttpError(405, 'Use GET or POST.')
  const input = await readJsonObject(request, 300000)
  const row = contacts ? input.contact : input.deal
  if (!isObject(row) || typeof row.id !== 'string' || !/^[\w.-]{1,100}$/.test(row.id)) throw invalid()
  await addRecords(
    env,
    ws,
    contacts ? [row.id] : typeof row.contactId === 'string' ? [row.contactId] : [],
    contacts ? [] : [row.id],
  )
  const original = ws[kind].find((item) => item.id === row.id)
  if (original && !contacts && !owns(auth, original as Deal)) throw new HttpError(404, 'Record unavailable.')
  if (original ? !same(original, input.original) : input.original != null) throw stale()
  const visible = scopeWorkspace(ws, member)
  const incoming = validateWorkspace({
    ...visible,
    [kind]: [...visible[kind].filter((item) => item.id !== row.id), row],
  })
  if (contacts) {
    const c = row as unknown as Contact
    if (!c.name.trim()) throw invalid()
    if (
      c.email &&
      c.email.trim().toLowerCase() !== (original as Contact | undefined)?.email.trim().toLowerCase()
    ) {
      const existing = await contactForEmail(env, c.email)
      if (existing && existing.id !== c.id)
        throw new HttpError(409, 'A contact already uses this email. Open that contact to edit it.')
    }
  } else {
    const d = row as unknown as Deal
    if (!d.title.trim() || !ws.members.some((m) => m.id === d.ownerId && m.active)) throw invalid()
  }
  const next = mergeScopedWorkspace(ws, incoming, member)
  if (!(await writeWorkspace(env, state, next, { sessionHash: auth.sessionHash }))) throw stale()
  return json(contacts ? { contact: row } : { deal: row })
}
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!isObject(a) || !isObject(b)) return false
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every((k) => Object.hasOwn(b, k) && same(a[k], b[k]))
  )
}
