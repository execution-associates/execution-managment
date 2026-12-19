import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, beforeEach, afterEach } from 'vitest'
import { openDatabase, localFiles } from '../vm/storage.mjs'
import { spendingRoute, spendingSummary } from './spending'
import { bankCsv, usdCents } from '../src/finance/bank-csv'
import { emptyWorkspace } from '../src/model'
import { usedBytes } from './storage-quota'

let env, dir, auth
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'spending-test-'))
  env = { DB: openDatabase(dir), FILES: localFiles(dir) }
  const member = { id: 'test', role: 'admin', active: true, quotaGB: 1, access: [] }
  auth = {
    member,
    state: {
      workspace: {
        ...emptyWorkspace(),
        members: [member],
        projects: [{ id: 'p', ownerId: 'test', name: 'Project A' }],
      },
    },
  }
})
afterEach(() => {
  env.DB.close()
  rmSync(dir, { recursive: true, force: true })
})
function call(path, body) {
  const multipart = body instanceof FormData
  return spendingRoute(
    new Request('https://crm.example/api/finance/spending/' + path, {
      method: body ? 'POST' : 'GET',
      headers: multipart ? {} : { 'content-type': 'application/json' },
      body: multipart ? body : JSON.stringify(body),
    }),
    env,
    auth,
  )
}
async function run(path, body) {
  return (await call(path, body)).json()
}
const day = '2026-12-12'
const purchase = () => ({
  id: crypto.randomUUID(),
  date: day,
  cents: 1200,
  category: '5100',
  vendor: 'Alex',
  memo: 'Promo',
  projectId: 'p',
})
const statement = {
  account: 'Checking',
  rows: [
    { date: day, cents: -1200, description: 'Alex', reference: '1' },
    { date: day, cents: 1200, description: 'Deposit', reference: '2' },
  ],
}
it('parses currency, escaped CSV, US dates and split accounts without rounding', () => {
  expect(usdCents('($1,205.20)')).toBe(-120520)
  expect(usdCents('0.29')).toBe(29)
  expect(() => bankCsv('Date,Amount,Description\n2026-01-01,-1,"Test')).toThrow()
  expect(() => usdCents('0.291')).toThrow()
  expect(bankCsv('Date,Description,Amount,Reference\r\n12/1/2026,"Coffee, Inc.",-1.05,341')).toEqual([
    { date: '2026-12-01', description: 'Coffee, Inc.', cents: -105, reference: '341' },
  ])
  expect(
    bankCsv('Date;Name;Debit;Credit\n2026-03-01;Car;38;\n2026-03-02;Refund;;10').map((r) => r.cents),
  ).toEqual([-3800, 1000])
  for (const line of ['2026-02-29,Alex,2', '2026-01-31,Alex,0', '2026-01-01,Alex,2.001'])
    expect(() => bankCsv('Date,Description,Amount\n' + line)).toThrow()
})
it('imports a large statement once across batch boundaries and separates identical purchases by reference', async () => {
  const rows = Array.from({ length: 2000 }, (_, i) => ({ ...statement.rows[0], reference: 'ref-' + i }))
  const request = { account: 'Card', rows }
  expect((await run('preview', request)).accepted).toHaveLength(2000)
  expect(await run('import', request)).toEqual({ added: 2000, skipped: 0 })
  expect((await run('preview', request)).accepted).toHaveLength(0)
  expect((await run('banking?offset=1950')).more).toBe(false)
  expect((await spendingSummary(env)).unmatchedCount).toBe(2000)
})
it('records one balanced expense, restricts project visibility and retains the reversal', async () => {
  const item = purchase()
  await run('expenses', item)
  expect((await run('expenses', item)).replayed).toBe(true)
  await expect(run('expenses', { ...item, cents: 2000 })).rejects.toMatchObject({ status: 409 })
  expect((await run('expenses')).rows[0].projectId).toBe('p')
  auth.member.role = 'member'
  expect((await run('expenses')).rows[0].projectId).toBeNull()
  await expect(run('expenses', purchase())).rejects.toMatchObject({ status: 400 })
  expect((await env.DB.prepare("SELECT cents FROM ledger_lines WHERE account='1000'").first()).cents).toBe(
    -1200,
  )
  const data = { id: item.id, date: day, reason: 'Wrong vendor' }
  await run('void', data)
  await expect(run('void', data)).rejects.toMatchObject({ status: 409 })
  expect((await run('expenses')).rows[0].reason).toBe(data.reason)
  expect((await spendingSummary(env)).expenseCount).toBe(0)
  expect(
    (await env.DB.prepare("SELECT sum(cents) AS cash FROM ledger_lines WHERE account='1000'").first()).cash,
  ).toBe(0)
})
it('rejects wrong categories, unsupported precision and non-positive amounts', async () => {
  for (const patch of [
    { category: '1000' },
    { category: '9999' },
    { cents: 1.2 },
    { cents: 0 },
    { cents: -1 },
    { date: '2026-02-29' },
  ])
    await expect(run('expenses', { ...purchase(), ...patch })).rejects.toMatchObject({ status: 400 })
  expect((await env.DB.prepare('SELECT * FROM ledger_entries').all()).results).toHaveLength(0)
})
it('saves a private receipt with quota, no-store headers and download only', async () => {
  const data = purchase(),
    form = new FormData()
  form.set('expense', JSON.stringify(data))
  form.set('receipt', new File(['wrong'], 'fake.pdf'))
  await expect(run('expenses', form)).rejects.toMatchObject({ status: 400 })
  const body = '%PDF-1.4 test'
  form.set('receipt', new File([body], 'untrusted.pdf'))
  auth.member.quotaGB = 0
  await expect(run('expenses', form)).rejects.toMatchObject({ status: 413 })
  auth.member.quotaGB = 1
  await run('expenses', form)
  expect(await usedBytes(env, 'test')).toBe(body.length)
  const response = await call('receipt/' + data.id)
  expect(response.headers.get('content-disposition')).toMatch(/attachment.*receipt.pdf/)
  expect(response.headers.get('cache-control')).toContain('no-store')
  expect(await response.text()).toBe(body)
  await expect(call('receipt/' + crypto.randomUUID())).rejects.toMatchObject({ status: 404 })
})
it('previews, deduplicates by account and reference, rejects conflicting rows atomically', async () => {
  const input = { ...statement, rows: [...statement.rows, statement.rows[1]] }
  expect((await run('preview', input)).accepted).toEqual([0, 1])
  expect((await spendingSummary(env)).unmatchedCount).toBe(0)
  expect(await run('import', input)).toEqual({ added: 2, skipped: 1 })
  expect(await run('import', { ...input, account: 'checking' })).toEqual({ added: 0, skipped: 3 })
  expect((await run('preview', input)).accepted).toEqual([])
  const conflict = {
    ...input,
    rows: [
      { ...input.rows[0], reference: '3' },
      { ...input.rows[0], cents: 555 },
    ],
  }
  for (const op of ['preview', 'import']) await expect(run(op, conflict)).rejects.toThrow()
  expect((await spendingSummary(env)).unmatchedCount).toBe(2)
  expect((await run('import', { ...input, account: 'Other' })).added).toBe(2)
})
it('links exact cash amounts once, unmatches by event version and prevents matching reversals', async () => {
  const item = purchase()
  await run('expenses', item)
  await run('import', statement)
  const { rows } = await run('banking')
  const out = rows.find((r) => r.cents < 0),
    income = rows.find((r) => r.cents > 0)
  expect((await run('matches?id=' + out.id)).rows.map((r) => r.id)).toEqual([item.id])
  await expect(run('match', { id: income.id, entryId: item.id })).rejects.toMatchObject({ status: 409 })
  const link = { id: out.id, entryId: item.id }
  const { eventId } = await run('match', link)
  await expect(run('match', link)).rejects.toMatchObject({ status: 409 })
  const correction = { id: item.id, date: day, reason: 'Mistake' }
  await expect(run('void', correction)).rejects.toMatchObject({ status: 409 })
  expect((await env.DB.prepare('SELECT * FROM ledger_entries').all()).results).toHaveLength(1)
  expect((await spendingSummary(env)).unmatchedCents).toBe(1200)
  await run('unmatch', { ...link, eventId })
  const next = await run('match', link)
  await expect(run('unmatch', { ...link, eventId })).rejects.toMatchObject({ status: 409 })
  await run('unmatch', { ...link, eventId: next.eventId })
  expect((await env.DB.prepare('SELECT * FROM finance_reconciliations').all()).results).toHaveLength(4)
  await run('void', correction)
  expect((await run('matches?id=' + out.id)).rows).toEqual([])
  expect((await run('matches?id=' + income.id)).rows).toEqual([])
})
