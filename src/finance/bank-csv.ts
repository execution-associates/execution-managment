import { CsvParser, detectDelimiter } from '../import-csv'

export interface BankInput {
  date: string
  description: string
  cents: number
  reference: string
}

export function usdCents(raw: string) {
  const amount = raw.trim()
  const m = /^(?:([+-]?)|\()[$]?((?:\d{1,3}(?:,\d{3})+|\d+))(?:\.(\d{1,2}))?(\)?)$/.exec(amount)
  if (!m || amount.startsWith('(') !== Boolean(m[4]))
    throw new Error('Use dollars with up to two decimal places.')
  const n = Number(m[2].replaceAll(',', '')) * 100 + Number((m[3] || '').padEnd(2, '0'))
  if (!Number.isSafeInteger(n) || n > 99999999999) throw new Error('Amount is too large.')
  return (m[1] === '-' || m[4] ? -1 : 1) * n
}
export function validDate(s: string) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  )
}
function bankDate(raw: string) {
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw)
  const date = us ? us[3] + '-' + us[1].padStart(2, '0') + '-' + us[2].padStart(2, '0') : raw
  if (!validDate(date)) throw new Error('Use YYYY-MM-DD or MM/DD/YYYY.')
  return date
}
export function bankCsv(text: string): BankInput[] {
  // A missing closing quote can silently swallow one or more transactions.
  let quoted = false
  for (const c of text) if (c === '"') quoted = !quoted
  if (quoted) throw new Error('Check the CSV for a missing closing quotation mark.')
  const parser = new CsvParser(detectDelimiter(text))
  const [head, ...raw] = [...parser.push(text), ...parser.end()]
  if (!raw.length || raw.length > 2000)
    throw new Error('Choose a CSV with a header and 1–2,000 transactions.')
  const keys = head.map((k) =>
    k
      .trim()
      .toLowerCase()
      .replace(/[^a-z]/g, ''),
  )
  function col(...aliases: string[]) {
    for (const key of aliases) if (keys.includes(key)) return keys.indexOf(key)
    return -1
  }
  const date = col('date', 'postingdate', 'posteddate', 'transactiondate'),
    desc = col('description', 'memo', 'payee', 'name', 'details'),
    ref = col('transactionid', 'reference', 'referenceid', 'id', 'fitid'),
    amount = col('amount', 'transactionamount', 'amountusd'),
    credit = col('credit', 'deposit', 'deposits'),
    debit = col('debit', 'withdrawal', 'withdrawals')
  if (date < 0 || desc < 0 || (amount < 0 && (credit < 0 || debit < 0)))
    throw new Error('Include Date, Description and signed Amount, or Debit and Credit columns.')
  return raw.map((row, i) => {
    try {
      const field = (index: number) => row[index]?.trim() || ''
      if (row.length !== head.length || !field(desc))
        throw new Error('Check the description and column count.')
      let cents
      if (amount >= 0) cents = usdCents(field(amount))
      else {
        const outgoing = usdCents(field(debit) || '0'),
          incoming = usdCents(field(credit) || '0')
        if ((outgoing && incoming) || outgoing < 0 || incoming < 0)
          throw new Error('Use a positive debit or credit on each line.')
        cents = incoming - outgoing
      }
      if (!cents) throw new Error('Amount must be nonzero.')
      return { date: bankDate(field(date)), description: field(desc), cents, reference: field(ref) }
    } catch (e) {
      throw new Error('Row ' + (i + 2) + '. ' + (e as Error).message)
    }
  })
}
