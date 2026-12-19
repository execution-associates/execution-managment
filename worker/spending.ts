import { scopeWorkspace } from './access'
import {
  digest,
  HttpError,
  isObject,
  json,
  readBody,
  readJsonObject,
  requiredText,
  requireSameOrigin,
  toHex,
} from './http'
import { posting } from './ledger'
import { usedBytes } from './storage-quota'
import type { AuthContext, Env } from './platform'

const invalid = (message: string) => new HttpError(400, message)
const stale = () =>
  new HttpError(409, 'This record changed or is already matched. Refresh and check the transaction.')
const maxReceipt = 5 * 1024 ** 2
function date(value: unknown) {
  if (
    typeof value !== 'string' ||
    !/^[1-9]\d{3}-\d\d-\d\d$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw invalid('Check the transaction date.')
  return value
}
function amount(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || !value || Math.abs(value) > 99999999999)
    throw invalid('Enter a nonzero amount in whole cents.')
  return value
}
function text(value: unknown, label: string, max: number) {
  if (typeof value === 'string' && /[\x00-\x1f]/.test(value)) throw invalid('Check the ' + label + '.')
  return requiredText(value, label, max)
}
const optional = (v: unknown, max: number) => (v == null || v === '' ? '' : text(v, 'text', max))
const offset = (url: URL) => {
  const n = Number(url.searchParams.get('offset') ?? 0)
  if (!Number.isSafeInteger(n) || n < 0) throw invalid('Check the page number.')
  return n
}

export async function spendingSummary(env: Env) {
  const totals = await env.DB.prepare(
    'SELECT (SELECT count(*) FROM finance_expenses e LEFT JOIN finance_expense_voids v ON v.expense_id=e.id WHERE v.id IS NULL) AS expenseCount, count(*)-count(entry_id) AS unmatchedCount,count(entry_id) AS matchedCount,coalesce(sum(CASE WHEN entry_id IS NULL THEN cents ELSE 0 END),0) AS unmatchedCents FROM finance_bank',
  ).first<{ expenseCount: number; unmatchedCount: number; matchedCount: number; unmatchedCents: number }>()
  return totals!
}

async function readExpense(request: Request) {
  const type = request.headers.get('content-type') ?? ''
  if (!type.toLowerCase().startsWith('multipart/form-data;'))
    return { body: await readJsonObject(request), receipt: undefined }
  const payload = await readBody(request, maxReceipt + 16384)
  try {
    const form = await new Response(payload, { headers: { 'content-type': type } }).formData()
    const body: unknown = JSON.parse(String(form.get('expense')))
    const file = form.get('receipt')
    if (!isObject(body) || !file || typeof file === 'string' || file.size > maxReceipt) throw new Error()
    const bytes = await file.arrayBuffer()
    const head = toHex(bytes.slice(0, 8))
    const ext = head.startsWith('255044462d')
      ? 'pdf'
      : head.startsWith('ffd8ff')
        ? 'jpg'
        : head === '89504e470d0a1a0a'
          ? 'png'
          : null
    if (!ext) throw new Error()
    const hash = toHex(await crypto.subtle.digest('SHA-256', bytes))
    return { body, receipt: { bytes, ext, hash } }
  } catch {
    throw invalid('Attach a PDF, JPEG or PNG receipt up to 5 MiB.')
  }
}

async function expense(request: Request, env: Env, auth: AuthContext) {
  const { body, receipt } = await readExpense(request)
  const id = text(body.id, 'expense ID', 36)
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) throw invalid('Use a unique expense ID.')
  const vendor = text(body.vendor, 'vendor', 140),
    memo = optional(body.memo, 400),
    category = text(body.category, 'expense category', 8),
    project = optional(body.projectId, 128),
    cents = amount(body.cents),
    day = date(body.date)
  if (cents <= 0) throw invalid('Enter a positive expense.')
  const actor = auth.member.id,
    now = new Date().toISOString()
  const fingerprint = await digest(
    JSON.stringify([actor, vendor, memo, category, project, cents, day, receipt?.hash]),
  )
  const previous = async () =>
    env.DB.prepare('SELECT fingerprint,receipt FROM finance_expenses WHERE id=?')
      .bind(id)
      .first<{ fingerprint: string; receipt: string | null }>()
  const existing = await previous()
  if (existing) {
    if (existing.fingerprint !== fingerprint) throw stale()
    return json({ id, replayed: true })
  }
  if (project && !scopeWorkspace(auth.state.workspace, auth.member).projects.some((p) => p.id === project))
    throw invalid('Choose an accessible project.')
  if (
    !(await env.DB.prepare("SELECT 1 FROM ledger_accounts WHERE code=? AND type='expense'")
      .bind(category)
      .first())
  )
    throw invalid('Select an expense category.')
  const statements = posting(env, {
    id,
    date: day,
    memo: vendor + (memo ? ' · ' + memo : ''),
    source: 'expense',
    actor,
    lines: [
      { account: category, cents },
      { account: '1000', cents: -cents },
    ],
  })
  const blob = receipt ? crypto.randomUUID() : null
  if (receipt) {
    if ((await usedBytes(env, actor)) + receipt.bytes.byteLength > auth.member.quotaGB * 1024 ** 3)
      throw new HttpError(413, 'Receipt exceeds your storage quota.')
    statements.push(
      env.DB.prepare(
        'INSERT INTO workspace_files (id,owner_id,name,media_type,size,created_at) VALUES (?,?,?,?,?,?)',
      ).bind(
        blob,
        actor,
        'receipt.' + receipt.ext,
        'application/octet-stream',
        receipt.bytes.byteLength,
        now,
      ),
    )
  }
  statements.push(
    env.DB.prepare(
      'INSERT INTO finance_expenses (id,vendor,project_id,category,cents,memo,receipt,fingerprint) VALUES (?,?,?,?,?,?,?,?)',
    ).bind(id, vendor, project || null, category, cents, memo, blob, fingerprint),
  )
  if (receipt) await env.FILES.put('finance/' + blob, receipt.bytes)
  try {
    await env.DB.batch(statements)
  } catch (e) {
    // A lost response may follow a committed batch. Never delete the winning receipt.
    const result = await previous()
    if (blob && result?.receipt !== blob) await env.FILES.delete('finance/' + blob)
    if (result?.fingerprint === fingerprint) return json({ id, replayed: true })
    if (result) throw stale()
    throw e
  }
  return json({ id })
}

async function download(env: Env, id: string) {
  const file = await env.DB.prepare(
    'SELECT f.id,f.name FROM finance_expenses e JOIN workspace_files f ON e.receipt=f.id WHERE e.id=?',
  )
    .bind(id)
    .first<{ id: string; name: string }>()
  const result = file && (await env.FILES.get('finance/' + file.id))
  if (!file || !result) throw new HttpError(404, 'Receipt unavailable.')
  return new Response(result.body, {
    headers: {
      'cache-control': 'private, no-store',
      'content-type': 'application/octet-stream',
      'content-disposition': 'attachment; filename="' + file.name + '"',
      'content-security-policy': "default-src 'none'; sandbox",
      'x-content-type-options': 'nosniff',
    },
  })
}

async function reverse(env: Env, actor: string, body: Record<string, unknown>) {
  const original = text(body.id, 'expense ID', 36),
    day = date(body.date),
    reason = text(body.reason, 'reason', 300)
  const row = await env.DB.prepare(
    'SELECT e.category,e.cents,e.vendor,l.date FROM finance_expenses e JOIN ledger_entries l ON l.id=e.id LEFT JOIN finance_expense_voids v ON v.expense_id=e.id WHERE e.id=? AND v.id IS NULL',
  )
    .bind(original)
    .first<{ category: string; cents: number; vendor: string; date: string }>()
  if (!row) throw stale()
  if (day < row.date) throw invalid('Choose a reversal date on or after the purchase date.')
  const id = crypto.randomUUID()
  const statements = posting(env, {
    id,
    date: day,
    memo: 'Reversal · ' + row.vendor + ' · ' + reason,
    source: 'expense_void',
    actor,
    lines: [
      { account: row.category, cents: -row.cents },
      { account: '1000', cents: row.cents },
    ],
  })
  // The NOT NULL constraint rolls back both entries if the expense was matched concurrently.
  statements.push(
    env.DB.prepare(
      'INSERT INTO finance_expense_voids (id,expense_id,reason) VALUES (?,CASE WHEN NOT EXISTS (SELECT 1 FROM finance_bank WHERE entry_id=?) THEN ? END,?)',
    ).bind(id, original, original, reason),
  )
  try {
    await env.DB.batch(statements)
  } catch (e) {
    if (/constraint/i.test(String(e)))
      throw new HttpError(409, 'Already reversed or matched. Unmatch in Banking before reversing.')
    throw e
  }
  return json({ id })
}

async function expenses(env: Env, auth: AuthContext, url: URL) {
  const q = optional(url.searchParams.get('q'), 140)
  const result = await env.DB.prepare(
    "SELECT e.id,e.vendor,e.project_id AS projectId,e.memo,e.cents,a.name AS category,e.receipt IS NOT NULL AS receipt,l.date,l.actor,v.reason,r.date AS reversedOn,r.actor AS reversedBy FROM finance_expenses e JOIN ledger_accounts a ON e.category=a.code JOIN ledger_entries l ON e.id=l.id LEFT JOIN finance_expense_voids v ON v.expense_id=e.id LEFT JOIN ledger_entries r ON r.id=v.id WHERE instr(lower(e.vendor||' '||e.memo||' '||a.name),lower(?))>0 ORDER BY l.date DESC,l.created_at DESC,e.id LIMIT 51 OFFSET ?",
  )
    .bind(q, offset(url))
    .all<{ projectId: string | null }>()
  const visible = new Set(scopeWorkspace(auth.state.workspace, auth.member).projects.map((p) => p.id))
  return json({
    rows: result.results
      .slice(0, 50)
      .map((r) => ({ ...r, projectId: r.projectId && visible.has(r.projectId) ? r.projectId : null })),
    more: result.results.length > 50,
  })
}

type BankRow = { id: string; date: string; description: string; cents: number; reference: string }
async function importBank(env: Env, actor: string, input: Record<string, unknown>, preview: boolean) {
  const account = text(input.account, 'account nickname', 60).normalize('NFC')
  if (!Array.isArray(input.rows) || input.rows.length < 1 || input.rows.length > 2000)
    throw invalid('Import up to 2,000 rows at once.')
  const rows = await Promise.all(
    input.rows.map(async (raw) => {
      if (!isObject(raw)) throw invalid('Check statement rows.')
      const day = date(raw.date),
        description = text(raw.description, 'description', 320),
        reference = optional(raw.reference, 128),
        cents = amount(raw.cents)
      const id = await digest(JSON.stringify([account.toLowerCase(), reference || [day, description, cents]]))
      return { id, date: day, description, cents, reference }
    }),
  )
  const seen = new Map<string, BankRow>()
  const indexes: number[] = []
  for (const [i, row] of rows.entries()) {
    const other = seen.get(row.id)
    if (
      other &&
      (other.cents !== row.cents || other.date !== row.date || other.description !== row.description)
    )
      throw invalid('A transaction reference has conflicting details. Check row ' + (i + 2) + '.')
    if (!other) {
      seen.set(row.id, row)
      indexes.push(i)
    }
  }
  const unique = Array.from(seen.values())
  if (preview) {
    const found = await env.DB.prepare(
      'SELECT id,cents,date,description FROM finance_bank WHERE id IN (SELECT value FROM json_each(?))',
    )
      .bind(JSON.stringify([...seen.keys()]))
      .all<BankRow>()
    for (const row of found.results) {
      const proposed = seen.get(row.id)!
      if (
        row.cents !== proposed.cents ||
        row.date !== proposed.date ||
        row.description !== proposed.description
      )
        throw invalid('Reference already imported with different details. Check the statement.')
      seen.delete(row.id)
    }
    return json({ accepted: indexes.filter((i) => seen.has(rows[i].id)) })
  }
  const now = new Date().toISOString()
  const statements = []
  for (let i = 0; i < unique.length; i += 100) {
    // If a reference changes between preview and import, deliberately fail the cents check and roll back.
    statements.push(
      env.DB.prepare(
        "INSERT INTO finance_bank(id,account,date,description,reference,cents,actor,imported_at) SELECT value->>'id',?,value->>'date',value->>'description',value->>'reference',value->>'cents',?,? FROM json_each(?) WHERE 1 ON CONFLICT(id) DO UPDATE SET cents=0 WHERE finance_bank.cents<>excluded.cents OR finance_bank.date<>excluded.date OR finance_bank.description<>excluded.description",
      ).bind(account, actor, now, JSON.stringify(unique.slice(i, i + 100))),
    )
  }
  try {
    const result = await env.DB.batch(statements)
    const added = result.reduce((n, r) => n + r.meta.changes, 0)
    return json({ added, skipped: rows.length - added })
  } catch (e) {
    if (/constraint/i.test(String(e))) throw stale()
    throw e
  }
}

const eligible =
  "l.source<>'opening' AND l.reversal_of IS NULL AND (l.source<>'invoice' OR EXISTS (SELECT 1 FROM finance_receipts p WHERE p.id=l.id AND p.reversed IS NULL)) AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.reversal_of=l.id) AND NOT EXISTS (SELECT 1 FROM finance_expense_voids v WHERE v.expense_id=l.id OR v.id=l.id)"
const cash = "(SELECT sum(cents) FROM ledger_lines WHERE account='1000' AND entry_id=l.id)"
async function matches(env: Env, url: URL) {
  const id = text(url.searchParams.get('id'), 'transaction ID', 64)
  const result = await env.DB.prepare(
    'SELECT l.id,l.date,l.memo,l.source FROM ledger_entries l JOIN finance_bank b ON b.id=? WHERE b.entry_id IS NULL AND ' +
      eligible +
      ' AND ' +
      cash +
      '=b.cents AND NOT EXISTS(SELECT 1 FROM finance_bank WHERE entry_id=l.id) ORDER BY abs(julianday(l.date)-julianday(b.date)),l.id LIMIT 51 OFFSET ?',
  )
    .bind(id, offset(url))
    .all()
  return json({ rows: result.results.slice(0, 50), more: result.results.length > 50 })
}
async function reconcile(env: Env, actor: string, input: Record<string, unknown>, match: boolean) {
  const id = text(input.id, 'transaction ID', 64),
    entry = text(input.entryId, 'entry ID', 512),
    event = crypto.randomUUID()
  const update = match
    ? env.DB.prepare(
        'UPDATE finance_bank SET entry_id=?,last_event=? WHERE id=? AND entry_id IS NULL AND EXISTS(SELECT 1 FROM ledger_entries l WHERE l.id=? AND ' +
          eligible +
          ' AND ' +
          cash +
          '=finance_bank.cents) AND NOT EXISTS(SELECT 1 FROM finance_bank WHERE entry_id=?)',
      ).bind(entry, event, id, entry, entry)
    : env.DB.prepare(
        'UPDATE finance_bank SET entry_id=NULL,last_event=? WHERE id=? AND entry_id=? AND last_event=?',
      ).bind(event, id, entry, text(input.eventId, 'match event', 36))
  const log = env.DB.prepare(
    'INSERT INTO finance_reconciliations(id,bank_id,entry_id,action,actor,at) SELECT last_event,id,?,?,?,? FROM finance_bank WHERE id=? AND last_event=?',
  ).bind(entry, match ? 'match' : 'unmatch', actor, new Date().toISOString(), id, event)
  const [result] = await env.DB.batch([update, log])
  if (!result.meta.changes) throw stale()
  return json({ eventId: event })
}
async function banking(env: Env, url: URL) {
  const state = url.searchParams.get('state')
  const where =
    state === 'matched' ? 'b.entry_id IS NOT NULL' : state === 'unmatched' ? 'b.entry_id IS NULL' : '1'
  const q = optional(url.searchParams.get('q'), 140)
  const result = await env.DB.prepare(
    'SELECT b.id,b.account,b.date,b.description,b.reference,b.cents,b.entry_id AS entryId,b.last_event AS eventId,l.memo,l.date AS posted FROM finance_bank b LEFT JOIN ledger_entries l ON l.id=b.entry_id WHERE ' +
      where +
      " AND instr(lower(b.description||' '||b.account||' '||b.reference),lower(?))>0 ORDER BY b.date DESC,b.id LIMIT 51 OFFSET ?",
  )
    .bind(q, offset(url))
    .all()
  return json({ rows: result.results.slice(0, 50), more: result.results.length > 50 })
}

export async function spendingRoute(request: Request, env: Env, auth: AuthContext): Promise<Response> {
  requireSameOrigin(request)
  const url = new URL(request.url),
    path = url.pathname.slice('/api/finance/spending/'.length)
  if (request.method === 'GET') {
    if (path === 'summary') return json(await spendingSummary(env))
    if (path === 'expenses') return expenses(env, auth, url)
    if (path === 'banking') return banking(env, url)
    if (path === 'matches') return matches(env, url)
    if (/^receipt\/[a-f0-9-]{36}$/.test(path)) return download(env, path.slice(8))
  } else if (request.method === 'POST') {
    if (path === 'expenses') return expense(request, env, auth)
    const input = await readJsonObject(request, 600000)
    if (path === 'preview' || path === 'import')
      return importBank(env, auth.member.id, input, path === 'preview')
    if (path === 'void') return reverse(env, auth.member.id, input)
    if (path === 'match' || path === 'unmatch') return reconcile(env, auth.member.id, input, path === 'match')
  } else throw new HttpError(405, 'Use GET or POST.')
  throw new HttpError(404, 'Unknown Finance action.')
}
