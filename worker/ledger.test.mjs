import { afterEach, beforeEach, it, expect } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../vm/storage.mjs'
import { posting, ledgerRoute, ledgerSummary } from './ledger'
import { openingExample, readOpeningBalances } from '../src/finance/opening-balances'

let dir, env
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'crm-ledger-'))
  env = { DB: openDatabase(dir) }
})
afterEach(() => {
  env.DB.close()
  rmSync(dir, { recursive: true, force: true })
})
async function call(path, body) {
  const result = await ledgerRoute(
    new Request(
      'https://example.test/api/finance/ledger/' + path,
      body
        ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
        : undefined,
    ),
    env,
    { member: { id: 'member' } },
  )
  return result.json()
}
const lines = (debit, credit, cents) => [
  { account: debit, cents },
  { account: credit, cents: -cents },
]
const entry = (patch = {}) => ({
  id: crypto.randomUUID(),
  requestId: crypto.randomUUID(),
  memo: 'Deposit',
  date: '2025-05-01',
  source: 'invoice',
  actor: 'owner',
  lines: lines('1000', '4000', 1001),
  ...patch,
})
const book = (patch) => env.DB.batch(posting(env, entry(patch)))

it('reviews a CSV locally using exact USD cents and shows unbalanced totals', async () => {
  const { accounts } = await call('accounts')
  const example = openingExample.map((row) => row.join(',')).join('\n')
  const a = readOpeningBalances(example, accounts)
  expect(a).toMatchObject({ debit: 125050, credit: 125050 })
  expect(a.lines[0]).toEqual({ account: '1000', name: 'Cash', cents: 125050 })
  const reordered = readOpeningBalances(
    '\ufeffCredit,Code,Debit\r\n0,1000,"$1,234.56"\r\n1234.55,3000,',
    accounts,
  )
  expect(reordered).toMatchObject({ debit: 123456, credit: 123455 })
})
it('rejects invalid opening templates and duplicate and unknown accounts', async () => {
  const { accounts } = await call('accounts')
  const head = 'Code,Debit,Credit\n'
  for (const source of [
    'Code,Debit,Debit\n1000,1,\n3000,,1',
    'Account,Debit,Credit\n1000,1,\n3000,,1',
    head + '1000,1,',
    head + '1000,1,\n1000,,1',
    head + '9999,1,\n3000,,1',
    head + '1000,1,\n3000,,1.001',
    head + '1000,-1,\n3000,,1',
    head + '1000,2,1\n3000,,1',
    head + '1000,0,0\n3000,,1',
    head + '1000,1,\n3000,,"1',
    head + '1000,1,extra,\n3000,,1',
    head + '1000,1,\n3000,,=1+1',
  ])
    expect(() => readOpeningBalances(source, accounts)).toThrow()
})
it('revalidates reviewed rows on the server and leaves no partial entries', async () => {
  const request = entry({ confirmed: true, lines: lines('1000', '3000', 500) })
  for (const patch of [
    { confirmed: false },
    { date: '2026-02-30' },
    { lines: lines('9999', '3000', 500) },
    {
      lines: [
        { account: '1000', cents: 250 },
        { account: '1000', cents: 250 },
        { account: '3000', cents: -500 },
      ],
    },
    {
      lines: [
        { account: '1000', cents: 501 },
        { account: '3000', cents: -500 },
      ],
    },
  ]) {
    await expect(call('opening', { ...request, ...patch })).rejects.toMatchObject({ status: 400 })
  }
  expect((await call('journal')).entries).toHaveLength(0)
})
it('deduplicates opening request retries and racing equivalent imports until explicitly reversed', async () => {
  const tx = entry({ confirmed: true, lines: lines('1000', '3000', 100000) })
  const [a, b] = await Promise.all([
    call('opening', tx),
    call('opening', { ...tx, lines: [...tx.lines].reverse(), requestId: crypto.randomUUID() }),
  ])
  expect(a.id).toBe(b.id)
  expect(a.replayed || b.replayed).toBe(true)
  expect((await call('opening', tx)).replayed).toBe(true)
  const next = entry({ confirmed: true, lines: lines('1000', '3000', 300000) })
  await expect(call('opening', next)).rejects.toMatchObject({ status: 409 })
  expect((await ledgerSummary(env)).cash).toBe(100000)
  await call('reverse', entry({ id: a.id }))
  await call('opening', next)
  expect((await ledgerSummary(env)).cash).toBe(300000)
  expect((await call('journal')).entries).toHaveLength(3)
})
it('posts and reverses 200 accounts as one journal entry each while manual entries stay capped', async () => {
  const many = Array.from({ length: 200 }, (_, i) => ({ account: String(6000 + i), cents: i < 100 ? 1 : -1 }))
  await env.DB.prepare(
    "INSERT INTO ledger_accounts(code,name,type) SELECT value->>'account','Custom','asset' FROM json_each(?)",
  )
    .bind(JSON.stringify(many))
    .run()
  const tx = entry({ confirmed: true, lines: many })
  await expect(call('journal', tx)).rejects.toMatchObject({ status: 400 })
  await expect(call('opening', { ...tx, lines: [...many, ...many] })).rejects.toMatchObject({ status: 400 })
  const { id } = await call('opening', tx)
  const journal = await call('journal')
  expect(journal.entries).toHaveLength(1)
  expect(journal.entries[0].lines).toEqual(many)
  await call('reverse', entry({ id }))
  expect((await ledgerSummary(env)).accounts.every((a) => a.balance === 0)).toBe(true)
})
it('reports period flows, closing balances and accumulated earnings independently of posting time', async () => {
  await book({ date: '2024-12-31', lines: lines('1000', '3000', 40000) })
  await book({ date: '2025-04-30', lines: lines('1100', '4000', 2500) })
  await book({ lines: lines('1000', '1100', 2000) })
  await book({ lines: lines('5300', '1000', 1400) })
  await book({ lines: lines('5200', '2000', 250) })
  await book({ date: '2025-05-31', lines: lines('1000', '4000', 5000) })
  await book({ date: '2025-06-01', lines: lines('1000', '4000', 50000) })
  const a = await call('summary?from=2025-05-01&to=2025-05-31')
  expect(a).toMatchObject({
    income: 5000,
    expenses: 1650,
    profit: 3350,
    openingCash: 40000,
    cashIn: 7000,
    cashOut: 1400,
    cash: 45600,
    receivables: 500,
    assets: 46100,
    liabilities: 250,
    equity: 45850,
    earnings: 5850,
  })
  expect(a.accounts.find((x) => x.code === '1100')).toMatchObject({ balance: 500, movement: -2000 })
  expect(a.accounts.reduce((n, x) => n + x.debit - x.credit, 0)).toEqual(0)
})
it('rejects invalid dates and amounts and requires balanced accounts', async () => {
  for (const record of [
    { date: '2025-02-29' },
    { lines: lines('1000', '4000', 0) },
    { lines: lines('1000', '4000', 0.01) },
    { lines: lines('1000', '4000', Number.MAX_SAFE_INTEGER) },
    { lines: lines('1000', '1000', 4) },
    {
      lines: [
        { account: '1000', cents: 123 },
        { account: '4000', cents: -124 },
      ],
    },
  ]) {
    expect(() => posting(env, entry(record))).toThrow()
  }
  await expect(call('summary?from=2025-01-01&to=2024-12-30')).rejects.toMatchObject({ status: 400 })
  await expect(call('journal', entry({ lines: lines('1000', '9999', 23) }))).rejects.toMatchObject({
    status: 400,
  })
  expect((await call('journal')).entries).toEqual([])
})
it('rolls back source data with a bad journal and rejects repeated ids', async () => {
  await expect(
    env.DB.batch([
      env.DB.prepare('UPDATE finance_settings SET enabled=1'),
      ...posting(env, entry({ lines: lines('9999', '4000', 20) })),
    ]),
  ).rejects.toThrow()
  expect((await env.DB.prepare('SELECT enabled FROM finance_settings').first()).enabled).toBe(0)
  await book({ id: 'x' })
  await expect(book({ id: 'x' })).rejects.toThrow()
  expect((await ledgerSummary(env)).cash).toBe(1001)
})
it('allows one compensating manual reversal, ignores caller identity, rejects replays and protects related records', async () => {
  const tx = entry()
  const { id } = await call('journal', tx)
  await expect(call('journal', tx)).rejects.toMatchObject({ status: 409 })
  const rev = entry({ id, date: '2025-06-01', memo: 'Wrong amount' })
  await expect(call('reverse', { ...rev, date: '2025-04-30' })).rejects.toThrow()
  const { id: rid } = await call('reverse', rev)
  await expect(call('reverse', { ...rev, requestId: crypto.randomUUID() })).rejects.toMatchObject({
    status: 409,
  })
  await expect(call('reverse', entry({ id: rid }))).rejects.toThrow()
  const { entries } = await call('journal')
  expect(entries[0]).toMatchObject({
    source: 'reversal',
    actor: 'member',
    reversal_of: id,
    lines: lines('1000', '4000', -1001),
  })
  expect(entries[1]).toMatchObject({ source: 'manual', actor: 'member', reversed_by: rid })
  expect((await ledgerSummary(env, undefined, '2025-05-31')).cash).toBe(1001)
  expect((await ledgerSummary(env)).cash).toBe(0)
  await book({ id: 'invoice' })
  await expect(call('reverse', entry({ id: 'invoice' }))).rejects.toMatchObject({ status: 400 })
})
it('only posts one reversal when two requests race', async () => {
  const { id } = await call('journal', entry())
  const results = await Promise.allSettled([call('reverse', entry({ id })), call('reverse', entry({ id }))])
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  expect((await ledgerSummary(env)).cash).toBe(0)
})
it('balances split entries and excludes offsetting cash wash lines', async () => {
  const split = [
    { account: '1000', cents: 9700 },
    { account: '5500', cents: 300 },
    { account: '4000', cents: -10000 },
  ]
  await call('journal', entry({ lines: split }))
  expect(await ledgerSummary(env)).toMatchObject({ cash: 9700, income: 10000, expenses: 300, profit: 9700 })
  await expect(
    call(
      'journal',
      entry({ lines: [...split, { account: '1000', cents: 100 }, { account: '1000', cents: -100 }] }),
    ),
  ).rejects.toMatchObject({ status: 400 })
})
it('requires a bank match to be removed before reversing a manual entry', async () => {
  const { id } = await call('journal', entry())
  await env.DB.prepare(
    "INSERT INTO finance_bank(id,account,date,description,reference,cents,actor,imported_at,entry_id) VALUES('b','checking','2025-05-01','deposit','',1001,'owner','2025-05-02',?)",
  )
    .bind(id)
    .run()
  await expect(call('reverse', entry({ id }))).rejects.toMatchObject({ status: 409 })
  expect((await ledgerSummary(env)).cash).toBe(1001)
})
it('creates a custom account and filters and pages whole journal entries', async () => {
  const account = { code: '6500', type: 'expense', name: 'Plants' }
  await call('accounts', account)
  await expect(call('accounts', account)).rejects.toMatchObject({ status: 409 })
  expect((await call('accounts')).accounts).toContainEqual(account)
  await book({})
  for (let i = 0; i < 26; i++) await book({ lines: lines('6500', '1000', 10) })
  const p = await call('journal?account=6500')
  expect(p.entries).toHaveLength(25)
  expect(p.more).toBe(true)
  expect(p.entries[0].lines).toHaveLength(2)
  const q = await call('journal?account=6500&offset=25')
  expect(q.entries).toHaveLength(1)
  expect(p.entries.map((x) => x.id)).not.toContain(q.entries[0].id)
  expect((await ledgerSummary(env)).expenses).toBe(260)
})
it('keeps a filtered export stable if another member adds backdated entries between pages', async () => {
  await env.DB.batch(posting(env, entry()))
  const first = await call('journal?export=1')
  await env.DB.batch(posting(env, entry({ date: '2024-06-30' })))
  expect((await call('journal?export=1&through=' + first.through)).entries).toEqual(first.entries)
  expect((await call('journal?export=1')).entries).toHaveLength(2)
  await expect(call('journal?through=-1')).rejects.toThrow()
})
