import { HttpError, json, readJsonObject, requiredText } from './http'
import type { Env, AuthContext } from './platform'

function day(date: Date) {
  return date.toISOString().slice(0, 10)
}
export function nextMonth(start: string, anchor: number) {
  const d = new Date(start)
  d.setUTCMonth(d.getUTCMonth() + 2, 0)
  d.setUTCDate(Math.min(d.getUTCDate(), anchor))
  return day(d)
}
const validSource = 'i.issued IS NOT NULL AND i.voided IS NULL AND s.stopped IS NULL'
const enabled = 'EXISTS(SELECT 1 FROM finance_settings WHERE id=1 AND enabled=1)'
export async function recurringRoute(request: Request, env: Env, auth: AuthContext) {
  if (auth.member.role !== 'admin') throw new HttpError(403, 'Only admins manage recurring drafts.')
  if (request.method === 'GET') {
    const rows = await env.DB.prepare(
      'SELECT s.id,s.invoice_id,i.number,i.customer,i.total,s.next_date,s.remaining,s.terms FROM finance_series s JOIN finance_invoices i ON i.id=s.invoice_id WHERE ' +
        validSource +
        ' ORDER BY s.next_date,i.number',
    ).all()
    return json({ series: rows.results })
  }
  if (request.method !== 'POST') throw new HttpError(405, 'Use GET or POST.')
  const body = await readJsonObject(request, 2048)
  const id = requiredText(body.id, 'invoice or schedule ID', 100)
  const now = new Date()
  if (body.action === 'stop') {
    const change = await env.DB.prepare(
      'UPDATE finance_series SET stopped=?,stopped_by=? WHERE id=? AND stopped IS NULL',
    )
      .bind(now.toISOString(), auth.member.id, id)
      .run()
    if (change.meta.changes !== 1) throw new HttpError(409, 'This schedule is no longer active.')
    return json({ ok: true })
  }
  const { first, terms, count } = body
  if (
    body.action !== 'start' ||
    typeof first !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(first) ||
    !Number.isFinite(Date.parse(first)) ||
    day(new Date(first)) !== first ||
    first < day(now) ||
    first.slice(0, 4) > '9900' ||
    typeof terms !== 'number' ||
    !Number.isInteger(terms) ||
    terms < 0 ||
    terms > 120 ||
    typeof count !== 'number' ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 60
  )
    throw new HttpError(400, 'Check the first draft date, number of months and payment terms.')
  const saved = await env.DB.prepare(
    `INSERT INTO finance_series(id,invoice_id,next_date,anchor,terms,remaining,actor,created)
 SELECT ?,i.id,?,?,?,?,?,? FROM finance_invoices i WHERE i.id=? AND i.issued IS NOT NULL AND i.voided IS NULL
 AND NOT EXISTS(SELECT 1 FROM finance_invoice_history h WHERE h.invoice_id=i.id AND h.action='recurring')
 AND ${enabled} ON CONFLICT DO NOTHING`,
  )
    .bind(
      crypto.randomUUID(),
      first,
      Number(first.slice(8)),
      terms,
      count,
      auth.member.id,
      now.toISOString(),
      id,
    )
    .run()
  if (!saved.meta.changes)
    throw new HttpError(409, 'Choose an issued original invoice without an active schedule.')
  return json({ ok: true }, 201)
}

// One due draft per series per run. Advancing and copying share a transaction.
// Recheck the date, source and opt-in at the write, including concurrent cron runs.
export async function prepareMonthlyDrafts(env: Env, now = new Date()) {
  const rows = await env.DB.prepare(
    `SELECT s.id,s.actor,s.next_date,s.anchor,s.terms FROM finance_series s
 JOIN finance_invoices i ON i.id=s.invoice_id WHERE ${enabled} AND ${validSource} AND s.remaining>0 AND s.next_date<=? ORDER BY s.next_date LIMIT 10`,
  )
    .bind(day(now))
    .all<{ id: string; actor: string; next_date: string; anchor: number; terms: number }>()
  for (const row of rows.results) {
    const key = crypto.randomUUID(),
      due = new Date(row.next_date)
    due.setUTCDate(due.getUTCDate() + row.terms)
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE finance_series SET last_run=?,next_date=?,remaining=remaining-1, stopped=CASE WHEN remaining=1 THEN ? ELSE NULL END
    WHERE id=? AND stopped IS NULL AND remaining>0 AND next_date=? AND ${enabled}
    AND EXISTS(SELECT 1 FROM finance_invoices i WHERE i.id=finance_series.invoice_id AND i.issued IS NOT NULL AND i.voided IS NULL)`,
      ).bind(key, nextMonth(row.next_date, row.anchor), now.toISOString(), row.id, row.next_date),
      env.DB.prepare(
        `INSERT INTO finance_invoices(id,revision,contact_id,deal_id,customer,email,issuer,items,terms,due,total,last_change)
   SELECT ?,1,i.contact_id,i.deal_id,i.customer,i.email,i.issuer,i.items,i.terms,?,i.total,?
   FROM finance_series s JOIN finance_invoices i ON s.invoice_id=i.id WHERE s.id=? AND s.last_run=?`,
      ).bind(key, day(due), key, row.id, key),
      env.DB.prepare(
        `INSERT INTO finance_invoice_history(invoice_id,revision,actor,action,at,reason,entry_id)
   SELECT id,1,?,'recurring',?,?,NULL FROM finance_invoices WHERE id=? AND last_change=?`,
      ).bind(row.actor, now.toISOString(), 'Monthly draft ' + row.next_date + ' · ' + row.id, key, key),
    ])
  }
}
