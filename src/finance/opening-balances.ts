import { parseCsv } from '../import-csv'

export const openingExample = [
  ['Code', 'Debit', 'Credit'],
  ['1000', '1250.50', ''],
  ['2000', '', '250.50'],
  ['3000', '', '1000.00'],
]

function amount(raw: string) {
  const field = raw.trim()
  if (!field) return 0
  const match = /^\$?((?:\d{1,3}(?:,\d{3}){1,3})|\d{1,12})(?:\.(\d{1,2}))?$/.exec(field)
  if (!match) throw new Error('Use positive USD amounts with up to two decimal places.')
  return Number(match[1].replaceAll(',', '')) * 100 + Number((match[2] || '').padEnd(2, '0'))
}

export function readOpeningBalances(text: string, accounts: { code: string; name: string }[]) {
  // This template has no multiline text. Reject dangling or embedded quotes that
  // a general-purpose, tolerant spreadsheet reader might silently drop.
  if (text.length > 65536) throw new Error('Use a balances CSV of 64 KB or less.')
  const source = text.replace(/^\uFEFF/, '')
  if (
    source
      .split(/\r\n?|\n/)
      .some((row) => row.trim() && !/^(?:"[^"]*"|[^",]*)(?:,(?:"[^"]*"|[^",]*)){2}$/.test(row))
  )
    throw new Error('Use three comma-separated fields on each row. Check the quotes and column count.')
  const [head, ...rows] = parseCsv(source, ',')
  const keys = (head ?? []).map((h) => h.trim().toLowerCase())
  if (keys.length !== 3 || !['code', 'debit', 'credit'].every((k) => keys.includes(k)))
    throw new Error('Use the headers Code, Debit and Credit once each.')
  if (rows.length < 2 || rows.length > 200) throw new Error('Include 2 to 200 account rows.')
  const byCode = new Map(accounts.map((a) => [a.code, a.name]))
  const used = new Set<string>()
  let debit = 0,
    credit = 0
  const lines = rows.map((row, i) => {
    try {
      const account = row[keys.indexOf('code')].trim()
      const name = byCode.get(account)
      if (!name) throw new Error('Unknown account code. Add it in the chart of accounts first.')
      if (used.has(account)) throw new Error('Account ' + account + ' appears more than once.')
      used.add(account)
      const d = amount(row[keys.indexOf('debit')])
      const c = amount(row[keys.indexOf('credit')])
      if (Boolean(d) === Boolean(c)) throw new Error('Enter one nonzero debit or credit.')
      debit += d
      credit += c
      if (!Number.isSafeInteger(debit) || !Number.isSafeInteger(credit))
        throw new Error('The total exceeds the exact reporting range.')
      return { account, name, cents: d - c }
    } catch (err) {
      throw new Error('Row ' + (i + 2) + '. ' + (err as Error).message)
    }
  })
  return { debit, credit, lines }
}
