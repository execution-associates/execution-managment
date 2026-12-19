import { officeFile, excelSnapshot } from '../modules/office-format'
import { address, calculate, maxCell, maxRows, type Cells } from '../modules/office-sheet'
import { type Card, type Row, periods } from './spec'
import { csv, dataTable, literal } from './table'
export type ResultSet = { card: Card; rows: Row[] }
export const perSheet = maxRows - 1
function fileTitle(card: Card) {
  return (card.title + ' - ' + periods[card.period ?? 'all']).replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').trim()
}
export function workbook(results: ResultSet[]) {
  return excelSnapshot(
    results.length === 1 ? fileTitle(results[0].card) : 'CRM dashboard',
    results.map(({ card, rows }) => ({ title: card.title, rows: dataTable(card, rows, true) })),
  )
}
export function csvDownload({ card, rows }: ResultSet) {
  return new File(['\uFEFF' + csv(dataTable(card, rows, true))], fileTitle(card) + '.csv', {
    type: 'text/csv;charset=utf-8',
  })
}
// Only formulas generated from validated metric names can become spreadsheet formulas.
export function editable({ card, rows }: ResultSet, page = 0) {
  const offset = page * perSheet
  const table = dataTable(card, rows.slice(offset, offset + perSheet), true)
  const cells: Cells = {}
  const computed = new Map<string, number>()
  for (const [r, row] of table.entries()) {
    row.forEach((v, c) => {
      if (v === null) return
      const text = typeof v === 'string' ? literal(v) : String(v)
      if (text.length > maxCell)
        throw Error('A label exceeds 1,000 characters. Download the Excel workbook instead.')
      cells[address(r, c)] = text
    })
    if (r && typeof row[1] === 'number') {
      const target = address(r, 1)
      const expr = card.formula.replace(/[a-zA-Z_]\w*/g, (field) => {
        const i = table[0].indexOf(field)
        if (i < 2) throw Error('Unexpected field.')
        return address(r, i)
      })
      cells[target] = '=' + expr
      computed.set(target, row[1])
    }
  }
  const values = calculate(cells)
  for (const [key, n] of computed) if (values[key]?.value !== n) cells[key] = String(n)
  return officeFile(fileTitle(card) + (rows.length > perSheet ? ' - part ' + (page + 1) : ''), {
    kind: 'xlsx',
    cells,
  })
}
