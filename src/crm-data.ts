import type { Contact, Deal, Message, PageProps, Payment, Stage, Workspace } from './model'

// Optional fields the server adds for v0.4. Declared here as intersections so this file keeps compiling
// whether or not model.ts already carries them.
export type CrmContact = Contact & { tags?: string; customFields?: Record<string, string> }
export type DealTotals = Record<string, { count: number; value: number }>
export type CrmProps = PageProps & { contactCount?: number; dealTotals?: DealTotals }

export interface ActivityEvent {
  at: string
  kind: string
  text: string
}
export interface ContactDetail {
  contact: CrmContact
  deals: Deal[]
  payments: Payment[]
  messages: Message[]
  activity: ActivityEvent[]
}
export interface ContactPage {
  contacts: CrmContact[]
  total: number
}
export interface DealPage {
  deals: Deal[]
  contacts: CrmContact[]
  total: number
  value: number
}

export const PAGE_SIZE = 50

export function contactsUrl(q: string, offset = 0, limit = PAGE_SIZE) {
  return 'contacts?q=' + encodeURIComponent(q) + '&offset=' + offset + '&limit=' + limit
}
export function dealsUrl(stageId: string, q: string, offset = 0, limit = PAGE_SIZE) {
  return (
    'deals?stageId=' +
    encodeURIComponent(stageId) +
    '&q=' +
    encodeURIComponent(q) +
    '&offset=' +
    offset +
    '&limit=' +
    limit
  )
}

/** Keeps the first row seen for each id, so earlier lists win over later ones. */
export function mergeById<T extends { id: string }>(...lists: T[][]): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const list of lists)
    for (const row of list) {
      if (seen.has(row.id)) continue
      seen.add(row.id)
      out.push(row)
    }
  return out
}
export function upsertById<T extends { id: string }>(rows: T[], row: T) {
  return rows.some((r) => r.id === row.id) ? rows.map((r) => (r.id === row.id ? row : r)) : [...rows, row]
}

export function tagList(tags?: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of (tags ?? '').split(/[,;\n]/)) {
    const tag = part.trim().replace(/\s+/g, ' ')
    if (tag && !seen.has(tag.toLowerCase())) {
      seen.add(tag.toLowerCase())
      out.push(tag)
    }
  }
  return out
}
export const normalizeTags = (tags?: string) => tagList(tags).join(', ')

export interface FieldRow {
  key: string
  value: string
}
export const fieldRows = (fields?: Record<string, string>): FieldRow[] =>
  Object.entries(fields ?? {}).map(([key, value]) => ({ key, value: String(value ?? '') }))
/** Blank names are dropped; a later duplicate name wins. */
export function fieldsFromRows(rows: FieldRow[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const row of rows) {
    const key = row.key.trim()
    if (key) out[key] = row.value
  }
  return out
}

/** Applies the normalized tag and custom field edits without inventing fields the contact never had. */
export function finishContact(
  form: CrmContact,
  rows: FieldRow[],
  original?: CrmContact,
): CrmContact {
  const next: CrmContact = { ...form, name: form.name.trim() }
  const tags = normalizeTags(form.tags)
  if (tags) next.tags = tags
  else if (original?.tags) next.tags = ''
  else delete next.tags
  const fields = fieldsFromRows(rows)
  if (Object.keys(fields).length) next.customFields = fields
  else if (original?.customFields && Object.keys(original.customFields).length) next.customFields = {}
  else delete next.customFields
  return next
}

const digits = (value: string) => value.replace(/\D/g, '')
export function contactMatches(c: CrmContact, query: string) {
  const q = query.trim().toLowerCase()
  if (!q) return true
  const text = [c.name, c.company, c.email, c.phone, c.tags ?? ''].join(' ').toLowerCase()
  if (text.includes(q)) return true
  const wanted = digits(q)
  return wanted.length >= 3 && digits(c.phone).includes(wanted)
}
export function dealMatches(d: Deal, query: string, contact?: Contact) {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return [d.title, d.notes, contact?.name ?? '', contact?.company ?? ''].join(' ').toLowerCase().includes(q)
}

/** Lane totals: server totals when the snapshot is partial, otherwise what is on screen. */
export function stageTotals(stageId: string, local: Deal[], totals?: DealTotals) {
  const known = totals?.[stageId]
  if (known && Number.isFinite(known.count)) return { count: known.count, value: Number(known.value) || 0 }
  return { count: local.length, value: local.reduce((n, d) => n + d.value, 0) }
}
/** True when the server holds more deals for this stage than the snapshot carries. */
export function stageIsPartial(stage: Stage, local: Deal[], totals?: DealTotals) {
  const known = totals?.[stage.id]
  return Boolean(known && known.count > local.length)
}

export type TimelineKind = 'deal' | 'payment' | 'email' | 'sms' | 'booking' | 'call' | 'other'
export interface TimelineItem {
  id: string
  at: string
  kind: TimelineKind
  title: string
  detail?: string
  amount?: number
  dealId?: string
}
function kindOf(kind: string): TimelineKind {
  const k = kind.toLowerCase()
  if (/book|appoint|meeting|event|calendar/.test(k)) return 'booking'
  if (/call|voice|voicemail/.test(k)) return 'call'
  if (/sms|text/.test(k)) return 'sms'
  if (/mail/.test(k)) return 'email'
  if (/pay|invoice/.test(k)) return 'payment'
  if (/deal|stage/.test(k)) return 'deal'
  return 'other'
}
const time = (at: string) => {
  const t = Date.parse(at)
  return Number.isFinite(t) ? t : 0
}
const snippet = (text: string, max = 140) => {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean
}

/** One newest-first activity feed from everything the server (or the local sample) knows about a contact. */
export function buildTimeline(
  detail: Pick<ContactDetail, 'deals' | 'payments' | 'messages' | 'activity'>,
  stages: Stage[] = [],
): TimelineItem[] {
  const stage = (id: string) => stages.find((s) => s.id === id)?.name
  const dealTitle = (id: string) => detail.deals.find((d) => d.id === id)?.title
  const items: TimelineItem[] = []
  for (const d of detail.deals)
    items.push({
      id: 'deal:' + d.id,
      at: d.updatedAt,
      kind: 'deal',
      title: d.title,
      detail: stage(d.stageId),
      amount: d.value,
      dealId: d.id,
    })
  for (const p of detail.payments)
    items.push({
      id: 'payment:' + p.id,
      at: p.createdAt,
      kind: 'payment',
      title: 'Payment ' + p.status,
      detail: dealTitle(p.dealId),
      amount: p.amount,
      dealId: p.dealId || undefined,
    })
  for (const m of detail.messages)
    items.push({
      id: 'message:' + m.id,
      at: m.createdAt,
      kind: m.channel === 'sms' ? 'sms' : 'email',
      title: (m.direction === 'sent' ? 'Sent: ' : 'Received: ') + (m.subject || snippet(m.body, 60) || 'Message'),
      detail: m.subject ? snippet(m.body) : undefined,
    })
  detail.activity.forEach((a, i) =>
    items.push({
      id: 'activity:' + i + ':' + a.at + ':' + a.kind,
      at: a.at,
      kind: kindOf(a.kind),
      title: a.text,
    }),
  )
  // Server events may repeat what the records above already say; drop exact duplicates.
  const seen = new Set<string>()
  return items
    .filter((item) => {
      const key = item.kind + '|' + item.at + '|' + item.title
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .sort((a, b) => time(b.at) - time(a.at))
}

/** The same shape the server returns, derived from the data already in a local or sample workspace. */
export function localDetail(data: Workspace, contact: CrmContact): ContactDetail {
  const deals = data.deals.filter((d) => d.contactId === contact.id)
  const ids = new Set(deals.map((d) => d.id))
  const email = contact.email.trim().toLowerCase()
  const phone = digits(contact.phone)
  const says = (value: string) => {
    const v = value.toLowerCase()
    return (email && v.includes(email)) || (phone.length >= 7 && digits(value).endsWith(phone.slice(-10)))
  }
  return {
    contact,
    deals,
    payments: data.payments.filter((p) => p.contactId === contact.id || ids.has(p.dealId)),
    messages: data.messages.filter((m) => says(m.from) || says(m.to)),
    activity: [],
  }
}
