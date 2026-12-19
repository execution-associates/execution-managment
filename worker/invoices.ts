import { canAccess, scopeWorkspace } from './access'
import { HttpError, isObject, json, readJsonObject, requiredText } from './http'
import { posting } from './ledger'
import type { AuthContext, Env } from './platform'
import { addRecords } from './records'

const today = () => new Date().toISOString().slice(0, 10)
const conflict = () =>
  new HttpError(409, 'The invoice or payment changed. Reload and check its status before retrying.')
const bad = (message: string) => {
  throw new HttpError(400, message)
}
const asDate = (s: unknown) => {
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(s) ||
    !Number.isFinite(Date.parse(s)) ||
    new Date(s).toISOString().slice(0, 10) !== s ||
    s < '1900-01-01'
  )
    throw new HttpError(400, 'Choose a valid date.')
  return s
}
const cents = (n: unknown) => {
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n <= 0 || n > 9999999999999)
    throw new HttpError(400, 'Enter a positive amount within the invoice limit.')
  return n
}
const optional = (s: unknown, max: number) => (s == null || s === '' ? '' : requiredText(s, 'text', max))
type Row = {
  id: string
  number: number
  revision: number
  contact_id: string
  deal_id: string
  customer: string
  email: string
  issuer: string
  items: string
  terms: string
  issued: string | null
  due: string
  voided: string | null
  total: number
  paid: number
}
type Receipt = {
  id: string
  invoice_id: string
  cents: number
  received: string
  stripe: string | null
  reference: string
  reversed: string | null
}
const path = '/api/finance/invoices'
const open = 'issued IS NOT NULL AND voided IS NULL AND paid<total'
export async function invoiceSummary(env: Env) {
  const r = await env.DB.prepare(
    `WITH balances AS (
 SELECT total-paid AS owed, CAST(julianday(?)-julianday(due) AS INTEGER) AS days
 FROM finance_invoices WHERE ${open})
 SELECT coalesce(sum(owed),0) outstanding, count(*) openCount,
 count(*) FILTER (WHERE days>0) overdueCount,
 coalesce(sum(owed) FILTER (WHERE days>0),0) overdue,
 coalesce(sum(owed) FILTER (WHERE days BETWEEN -7 AND 0),0) dueSoon,
 coalesce(sum(owed) FILTER (WHERE days<=0),0) current,
 coalesce(sum(owed) FILTER (WHERE days BETWEEN 1 AND 30),0) days1to30,
 coalesce(sum(owed) FILTER (WHERE days BETWEEN 31 AND 60),0) days31to60,
 coalesce(sum(owed) FILTER (WHERE days BETWEEN 61 AND 90),0) days61to90,
 coalesce(sum(owed) FILTER (WHERE days>90),0) days91plus,
 (SELECT count(*) FROM finance_invoices WHERE issued IS NULL AND voided IS NULL) drafts
 FROM balances`,
  )
    .bind(today())
    .first<Record<string, number>>()
  const { current, days1to30, days31to60, days61to90, days91plus, ...summary } = r!
  return { ...summary, aging: { current, days1to30, days31to60, days61to90, days91plus } }
}
async function load(env: Env, id: string) {
  const row = await env.DB.prepare('SELECT * FROM finance_invoices WHERE id=?').bind(id).first<Row>()
  if (!row) throw new HttpError(404, 'Invoice unavailable.')
  return row
}

async function detail(env: Env, auth: AuthContext, row: Row) {
  const [receipts, history, links] = await env.DB.batch<{ stripe: string }>([
    env.DB.prepare('SELECT * FROM finance_receipts WHERE invoice_id=? ORDER BY rowid DESC').bind(row.id),
    env.DB.prepare(
      'SELECT revision,action,at,actor,reason,entry_id FROM finance_invoice_history WHERE invoice_id=? ORDER BY revision DESC LIMIT 100',
    ).bind(row.id),
    env.DB.prepare(
      'SELECT stripe FROM finance_receipts WHERE stripe IN (SELECT value FROM json_each(?)) AND reversed IS NULL',
    ).bind(JSON.stringify(auth.state.workspace.payments.map((p) => p.id))),
  ])
  const used = new Set(links.results.map((r) => r.stripe))
  const ws = auth.state.workspace
  const payments = scopeWorkspace(ws, auth.member)
    .payments.filter(
      (p) =>
        p.status === 'paid' &&
        p.contactId === row.contact_id &&
        (!row.deal_id || p.dealId === row.deal_id) &&
        !used.has(p.id) &&
        Math.round(p.amount * 100) <= row.total - row.paid,
    )
    .map((p) => ({ id: p.id, cents: Math.round(p.amount * 100), createdAt: p.createdAt }))
  return json({
    invoice: { ...row, items: JSON.parse(row.items) },
    receipts: receipts.results,
    history: history.results,
    payments,
  })
}

async function list(env: Env, url: URL) {
  const filter = url.searchParams.get('filter')
  const condition =
    filter === 'open'
      ? open
      : filter === 'overdue'
        ? open + " AND due<date('now')"
        : filter === 'draft'
          ? 'issued IS NULL AND voided IS NULL'
          : filter === 'paid'
            ? 'paid=total AND voided IS NULL'
            : filter === 'void'
              ? 'voided IS NOT NULL'
              : '1'
  const q = (url.searchParams.get('q') || '').trim().toLowerCase().slice(0, 100)
  const offset = Math.max(0, Math.floor(Number(url.searchParams.get('offset')) || 0))
  const where =
    condition +
    " AND (instr(lower(customer),?)>0 OR instr(lower(email),?)>0 OR instr(printf('inv-%05d',number),?)>0)"
  const [rows, count] = await env.DB.batch<{ n: number }>([
    env.DB.prepare(
      'SELECT id,number,customer,due,total,paid,voided,issued FROM finance_invoices WHERE ' +
        where +
        ' ORDER BY number DESC LIMIT 30 OFFSET ?',
    ).bind(q, q, q, Math.min(10000000, offset)),
    env.DB.prepare('SELECT count(*) n FROM finance_invoices WHERE ' + where).bind(q, q, q),
  ])
  return json({ invoices: rows.results, count: count.results[0].n, summary: await invoiceSummary(env) })
}

export async function invoicesRoute(request: Request, env: Env, auth: AuthContext): Promise<Response> {
  if (!canAccess(auth.member, 'Contacts') || !canAccess(auth.member, 'Payments'))
    throw new HttpError(403, 'Invoices require Contacts and Payments access.')
  const url = new URL(request.url)
  if (request.method === 'GET' && url.pathname === path + '/summary') return json(await invoiceSummary(env))
  if (url.pathname !== path) throw new HttpError(404, 'Invoice page unavailable.')
  if (request.method === 'GET') {
    const id = url.searchParams.get('id')
    return id ? detail(env, auth, await load(env, id)) : list(env, url)
  }
  if (request.method !== 'POST') throw new HttpError(405, 'Use GET or POST.')
  const input = await readJsonObject(request, 40000)
  const id = requiredText(input.id, 'invoice ID', 100)
  if (id === 'new' || !/^[a-zA-Z0-9_-]+$/.test(id)) bad('Invalid invoice ID.')
  const action = requiredText(input.action, 'invoice action', 24)
  const change = crypto.randomUUID(),
    actor = auth.member.id,
    now = new Date().toISOString()
  const revision = input.revision
  const batch: D1PreparedStatement[] = []
  const ws = auth.state.workspace
  let entry: string | null = null,
    reason = ''
  const row = action === 'create' ? null : await load(env, id)
  if (row && (revision !== row.revision || row.voided)) throw conflict()
  const update = (fields: string, ...args: (string | number)[]) => {
    batch.push(
      env.DB.prepare(
        'UPDATE finance_invoices SET ' +
          fields +
          ',revision=revision+1,last_change=? WHERE id=? AND revision=?',
      ).bind(...args, change, id, revision),
    )
  }
  const book = (date: string, debit: string, credit: string, value: number, memo: string) => {
    entry = change
    batch.push(
      ...posting(env, {
        id: entry,
        actor,
        date,
        source: 'invoice',
        memo: memo + ' · INV-' + String(row!.number).padStart(5, '0'),
        lines: [
          { account: debit, cents: value },
          { account: credit, cents: -value },
        ],
      }),
    )
  }
  if (action === 'create' || action === 'edit') {
    if (row?.issued) throw conflict()
    const contactId = requiredText(input.contactId, 'contact', 100)
    const dealId = optional(input.dealId, 100)
    await addRecords(env, ws, [contactId], dealId ? [dealId] : [])
    const contact = ws.contacts.find((c) => c.id === contactId)
    if (!contact) throw new HttpError(400, 'Choose an existing contact.')
    const retainingDeal = row && row.deal_id === dealId && row.contact_id === contactId
    if (
      dealId &&
      !(retainingDeal ? ws : scopeWorkspace(ws, auth.member)).deals.some(
        (d) => d.id === dealId && d.contactId === contactId,
      )
    )
      bad('Choose a deal belonging to this contact.')
    if (!Array.isArray(input.items) || !input.items.length || input.items.length > 50)
      throw new HttpError(400, 'Add 1 to 50 invoice lines.')
    let total = 0
    const items = input.items.map((item) => {
      if (
        !isObject(item) ||
        typeof item.qty !== 'number' ||
        !Number.isSafeInteger(item.qty) ||
        item.qty < 1 ||
        item.qty > 1000000
      )
        throw new HttpError(400, 'Enter a whole quantity from 1 to 1,000,000.')
      const line = {
        description: requiredText(item.description, 'line description', 240),
        qty: item.qty,
        unit: cents(item.unit),
      }
      total = cents(total + line.qty * line.unit)
      return line
    })
    const args = [
      contactId,
      dealId,
      [contact.name, contact.company].filter(Boolean).join(' · '),
      contact.email,
      requiredText(input.issuer, 'business name', 200),
      JSON.stringify(items),
      optional(input.terms, 1500),
      asDate(input.due),
      total,
    ]
    if (row)
      update('contact_id=?,deal_id=?,customer=?,email=?,issuer=?,items=?,terms=?,due=?,total=?', ...args)
    else
      batch.push(
        env.DB.prepare(
          'INSERT INTO finance_invoices(id,revision,contact_id,deal_id,customer,email,issuer,items,terms,due,total,last_change) VALUES (?,1,?,?,?,?,?,?,?,?,?,?)',
        ).bind(id, ...args, change),
      )
  } else if (row) {
    const date = asDate(input.date)
    if (date > today() || (row.issued && date < row.issued))
      bad('Choose a date from issue through today (UTC).')
    if (action === 'issue') {
      if (row.issued) throw conflict()
      if (date > row.due) bad('Choose an issue date on or before the due date.')
      await addRecords(env, ws, [row.contact_id], row.deal_id ? [row.deal_id] : [])
      const c = ws.contacts.find((c) => c.id === row.contact_id)
      if (
        !c ||
        c.email !== row.email ||
        [c.name, c.company].filter(Boolean).join(' · ') !== row.customer ||
        (row.deal_id && !ws.deals.some((d) => d.id === row.deal_id && d.contactId === row.contact_id))
      )
        bad('The contact or linked deal changed. Edit the draft and confirm the billing details.')
      update('issued=?', date)
      book(date, '1100', '4000', row.total, 'Invoice issued')
    } else if (action === 'void') {
      if (row.paid) bad('Reverse any recorded payments first.')
      const latest = await env.DB.prepare('SELECT max(reversed) FROM finance_receipts WHERE invoice_id=?')
        .bind(id)
        .first<string>('max(reversed)')
      if (latest && latest > date) bad('Void on or after the last payment correction.')
      reason = requiredText(input.reason, 'reason', 300)
      update('voided=?', date)
      if (row.issued) book(date, '4000', '1100', row.total, 'Invoice voided')
    } else if (action === 'receive' && row.issued) {
      const stripe = optional(input.stripe, 256)
      const value = cents(input.cents)
      if (stripe) {
        const payment = scopeWorkspace(ws, auth.member).payments.find(
          (p) =>
            p.id === stripe &&
            p.status === 'paid' &&
            p.contactId === row.contact_id &&
            (!row.deal_id || p.dealId === row.deal_id),
        )
        if (!payment || Math.round(payment.amount * 100) !== value || date < payment.createdAt.slice(0, 10))
          bad('Choose a matching paid checkout and its actual payment date.')
      }
      if (value > row.total - row.paid) bad('Amount exceeds the open balance.')
      const reference = stripe ? 'Stripe' : requiredText(input.reference, 'payment method or reference', 140)
      update('paid=paid+?', value)
      batch.push(
        env.DB.prepare(
          'INSERT INTO finance_receipts(id,invoice_id,cents,received,stripe,reference) VALUES(?,?,?,?,?,?)',
        ).bind(change, id, value, date, stripe || null, reference),
      )
      book(date, '1000', '1100', value, stripe ? 'Stripe payment' : 'Payment received')
    } else if (action === 'reverse' && row.issued) {
      const receipt = await env.DB.prepare(
        'SELECT * FROM finance_receipts WHERE invoice_id=? AND id=? AND reversed IS NULL',
      )
        .bind(id, requiredText(input.receipt, 'receipt', 100))
        .first<Receipt>()
      if (!receipt || receipt.received > date)
        throw new HttpError(400, 'Choose an active payment on or before the correction date.')
      reason = requiredText(input.reason, 'reason', 300)
      update(
        'paid=CASE WHEN EXISTS (SELECT 1 FROM finance_bank WHERE entry_id=?) THEN NULL ELSE paid-? END',
        receipt.id,
        receipt.cents,
      )
      batch.push(env.DB.prepare('UPDATE finance_receipts SET reversed=? WHERE id=?').bind(date, receipt.id))
      book(date, '1100', '1000', receipt.cents, 'Payment correction')
    } else bad('Choose an available invoice action.')
  }
  // A missing optimistic write or changed CRM snapshot fails NOT NULL, rolling back the entire journal and receipt batch.
  batch.push(
    env.DB.prepare(
      `INSERT INTO finance_invoice_history(invoice_id,revision,actor,action,at,reason,entry_id)
 VALUES(?,(SELECT revision FROM finance_invoices WHERE id=? AND last_change=? AND EXISTS(SELECT 1 FROM workspace_state WHERE id=1 AND revision=?)),?,?,?,?,?)`,
    ).bind(id, id, change, auth.state.revision, actor, action, now, reason, entry),
  )
  try {
    await env.DB.batch(batch)
  } catch (e) {
    if (/constraint|unique/i.test(String(e))) throw conflict()
    throw e
  }
  return json({ id })
}
