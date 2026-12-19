import { calculation, sources, type Card, type Row } from './spec'
export type Cell = string | number | null
export function dataTable(card: Card, rows: Row[], includeInputs = false): Cell[][] {
  const evaluate = calculation(card.formula, sources[card.source].fields)
  const fields = includeInputs
    ? sources[card.source].fields.filter((k) => card.formula.match(/[a-zA-Z_]\w*/g)?.includes(k))
    : []
  return [
    ['Group', 'Result', ...fields],
    ...rows.map((row) => [row.label, evaluate(row.values), ...fields.map((k) => row.values[k] ?? 0)]),
  ]
}
// Some spreadsheet importers interpret labels as formulas, including inside quoted CSV fields.
export const literal = (s: string) => (/^[\s\u0000-\u001f]*[=+\-@＝＋－＠]/u.test(s) ? "'" + s : s)
export function csv(table: Cell[][]) {
  return (
    table
      .map((row) =>
        row
          .map((v) =>
            typeof v === 'string'
              ? '"' + literal(v).replaceAll('"', '""') + '"'
              : v === null
                ? ''
                : String(v),
          )
          .join(','),
      )
      .join('\r\n') + '\r\n'
  )
}
