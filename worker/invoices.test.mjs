import { nextMonth, prepareMonthlyDrafts, recurringRoute } from './recurring'
import { beforeEach, afterEach, it, expect } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../vm/storage.mjs'
import { initializeWorkspace, requireWorkspace } from './platform'
import { invoiceSummary, invoicesRoute } from './invoices'

let dir, env, auth
const date = (offset = 0) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10)
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'crm-invoices-'))
  env = { DB: openDatabase(dir) }
  await initializeWorkspace(env)
  const state = await requireWorkspace(env)
  auth = { state, member: state.workspace.members[0] }
  const contact = {
    id: 'client',
    name: 'Iris',
    company: 'Co',
    email: 'iris@example.test',
    phone: '',
    smsConsent: false,
    emailConsent: false,
    notes: '',
  }
  const deal = {
    id: 'deal',
    contactId: 'client',
    ownerId: auth.member.id,
    title: 'Service',
    value: 100,
    stageId: 'service',
    updatedAt: date(),
    notes: '',
  }
  await env.DB.batch([
    env.DB.prepare('INSERT INTO crm_contacts(id,data,updated) VALUES (?,?,?)').bind(
      contact.id,
      JSON.stringify(contact),
      date(),
    ),
    env.DB.prepare('INSERT INTO crm_deals(id,data,updated) VALUES (?,?,?)').bind(
      deal.id,
      JSON.stringify(deal),
      date(),
    ),
  ])
  auth.state.workspace.payments.push({
    id: 'cs_123',
    contactId: 'client',
    dealId: 'deal',
    status: 'paid',
    amount: 2.41,
    createdAt: date(-5),
  })
})
afterEach(() => {
  env.DB.close()
  rmSync(dir, { recursive: true, force: true })
})
async function request(body, query = '') {
  const response = await invoicesRoute(
    new Request(
      'https://crm.test/api/finance/invoices' + query,
      body
        ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : {},
    ),
    env,
    auth,
  )
  return response.json()
}
const details = (id = 'a') => request(null, '?id=' + id)
const draft = (id = 'a') => ({
  action: 'create',
  id,
  contactId: 'client',
  dealId: 'deal',
  items: [{ description: 'Work', qty: 3, unit: 101 }],
  issuer: 'Test',
  due: date(-3),
})
const issue = (id = 'a') => ({ id, revision: 1, action: 'issue', date: date(-6) })
const pay = (id = 'a') => ({
  id,
  revision: 2,
  action: 'receive',
  date: date(-1),
  cents: 241,
  stripe: 'cs_123',
})
const balance = (account) =>
  env.DB.prepare('SELECT coalesce(sum(cents),0) n FROM ledger_lines WHERE account=?').bind(account).first('n')
it('resolves off-page contacts and deals, saves a draft without bookings and keeps issued bill-to details', async () => {
  await request(draft())
  expect((await details()).invoice).toMatchObject({ total: 303, revision: 1, customer: 'Iris · Co' })
  expect(await balance('1100')).toBe(0)
  await request({ ...draft(), action: 'edit', revision: 1, terms: 'Bank transfer' })
  await request({ ...issue(), revision: 2 })
  auth.state.workspace.contacts[0].name = 'Different'
  expect((await details()).invoice.customer).toBe('Iris · Co')
  await expect(request({ ...draft(), action: 'edit', revision: 3 })).rejects.toMatchObject({ status: 409 })
  expect(await balance('1100')).toBe(303)
  expect(await balance('4000')).toBe(-303)
  expect((await request(null, '?q=inv-00001&filter=overdue')).count).toBe(1)
})
it('books partial Stripe and manual payments once, then reverses a mistaken entry and voids', async () => {
  await request(draft())
  await request(issue())
  await request(pay())
  expect(await invoiceSummary(env)).toMatchObject({ outstanding: 62, overdue: 62, aging: { days1to30: 62 } })
  await expect(request({ ...pay(), revision: 3, cents: 62 })).rejects.toMatchObject({ status: 400 })
  await expect(
    request({ ...pay(), revision: 3, stripe: '', cents: 63, reference: 'Cash' }),
  ).rejects.toMatchObject({ status: 400 })
  await request({ ...pay(), revision: 3, stripe: '', cents: 62, reference: 'Cash' })
  expect(await balance('1100')).toBe(0)
  expect(await balance('1000')).toBe(303)
  await expect(
    request({ id: 'a', action: 'void', revision: 4, date: date(), reason: 'Wrong' }),
  ).rejects.toMatchObject({ status: 400 })
  const { receipts } = await details()
  for (const [n, r] of receipts.entries())
    await request({
      id: 'a',
      action: 'reverse',
      receipt: r.id,
      revision: 4 + n,
      date: date(),
      reason: 'Wrong',
    })
  await request({ id: 'a', action: 'void', revision: 6, date: date(), reason: 'Wrong' })
  for (const code of ['1000', '1100', '4000']) expect(await balance(code)).toBe(0)
  expect((await details()).history).toHaveLength(7)
  expect((await invoiceSummary(env)).openCount).toBe(0)
})
it('prevents a second invoice claiming the same Stripe receipt and rolls back the entire write', async () => {
  for (const key of ['a', 'b']) {
    await request(draft(key))
    await request(issue(key))
  }
  await request(pay())
  await expect(request(pay('b'))).rejects.toMatchObject({ status: 409 })
  expect((await details('b')).invoice).toMatchObject({ paid: 0, revision: 2 })
  expect((await details('b')).payments).toHaveLength(0)
  expect(await balance('1000')).toBe(241)
})
it('serializes competing issues and fails closed when the workspace changes during a payment', async () => {
  await request(draft())
  const results = await Promise.allSettled([request(issue()), request(issue())])
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  expect(await balance('1100')).toBe(303)
  await env.DB.prepare('UPDATE workspace_state SET revision=revision+1').run()
  await expect(request(pay())).rejects.toMatchObject({ status: 409 })
  expect(await balance('1000')).toBe(0)
  expect((await details()).receipts).toHaveLength(0)
})
it('protects reconciled deposits and leaves their history intact on a failed correction', async () => {
  await request(draft())
  await request(issue())
  await request(pay())
  const receipt = (await details()).receipts[0].id
  await env.DB.prepare(
    "INSERT INTO finance_bank(id,account,date,description,reference,cents,actor,imported_at,entry_id) VALUES('bankid','Local',?,'Deposit','123',241,'test',?,?)",
  )
    .bind(date(-1), date(), receipt)
    .run()
  await expect(
    request({ id: 'a', action: 'reverse', revision: 3, date: date(), reason: 'Wrong', receipt }),
  ).rejects.toMatchObject({ status: 409 })
  expect((await details()).history).toHaveLength(3)
  expect((await details()).receipts[0].reversed).toBeNull()
  expect(await balance('1000')).toBe(241)
})
it('groups outstanding amounts by UTC due date without counting drafts', async () => {
  for (const days of [3, 0, -1, -30, -31, -60, -61, -90, -91]) {
    const key = 'id' + days
    await request({ ...draft(key), due: date(days) })
    await request({ ...issue(key), date: date(-100) })
  }
  await request(draft())
  expect(await invoiceSummary(env)).toMatchObject({
    openCount: 9,
    drafts: 1,
    overdueCount: 7,
    dueSoon: 606,
    aging: { current: 606, days1to30: 606, days31to60: 606, days61to90: 606, days91plus: 303 },
  })
})
it('rejects inactive users, missing grants, cross-customer deals, impossible dates and fractional cents', async () => {
  for (const patch of [
    { due: '2026-02-30' },
    { contactId: 'other' },
    { dealId: 'hidden' },
    { items: [{ description: 'x', qty: 1, unit: 1.5 }] },
  ])
    await expect(request({ ...draft(), ...patch })).rejects.toMatchObject({ status: 400 })
  auth.member = { ...auth.member, role: 'member', access: ['Contacts', 'Payments'] }
  await expect(request(draft())).rejects.toMatchObject({ status: 400 })
  auth.member.access = ['Payments']
  await expect(request(null)).rejects.toMatchObject({ status: 403 })
  auth.member = { ...auth.member, role: 'admin', active: false }
  await expect(request(draft())).rejects.toMatchObject({ status: 403 })
})
it('prepares monthly drafts once, with no automatic posting or charges', async () => {
  expect(nextMonth('2028-01-31', 31)).toBe('2028-02-29')
  expect(nextMonth('2028-02-29', 31)).toBe('2028-03-31')
  await request(draft())
  await request(issue())
  const schedule = (body) =>
    recurringRoute(
      new Request('https://crm.test/api/finance/invoices/recurring', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      env,
      auth,
    )
  await env.DB.prepare('UPDATE finance_settings SET enabled=1').run()
  const body = { action: 'start', id: 'a', first: date(), terms: 14, count: 2 }
  await schedule(body)
  await expect(schedule(body)).rejects.toThrow()
  await Promise.all([prepareMonthlyDrafts(env), prepareMonthlyDrafts(env)])
  expect((await invoiceSummary(env)).drafts).toBe(1)
  const draftCopy = await env.DB.prepare('SELECT * FROM finance_invoices WHERE id<>?').bind('a').first()
  expect(draftCopy.due).toBe(date(14))
  expect(draftCopy.paid).toBe(0)
  expect(draftCopy.issued).toBeNull()
  expect(await balance('1100')).toBe(303)
  const series = await env.DB.prepare('SELECT * FROM finance_series').first()
  expect(series.remaining).toBe(1)
  await schedule({ action: 'stop', id: series.id })
  await prepareMonthlyDrafts(env, new Date(date(45)))
  expect((await invoiceSummary(env)).drafts).toBe(1)
})
