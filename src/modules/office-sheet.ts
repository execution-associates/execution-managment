// Bounded arithmetic only. Never evaluate user text as JavaScript or pass unparsed formulas to Excel.
export const maxRows = 200
export const maxColumns = 26
export const maxCell = 1000
export type Cells = Record<string, string>
export const address = (row: number, col: number) => String.fromCharCode(65 + col) + (row + 1)
const reference = /^[A-Z][1-9]\d{0,2}$/
const number = /^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?$/
export function position(key: string) {
  if (!reference.test(key) || Number(key.slice(1)) > maxRows) throw Error('#REF!')
  return [Number(key.slice(1)) - 1, key.charCodeAt(0) - 65]
}
export function paste(cells: Cells, start: string, text: string) {
  const [r, c] = position(start)
  const next = { ...cells }
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n')
  if (r + lines.length > maxRows) throw Error('Use up to 200 rows.')
  lines.forEach((line, i) => {
    const values = line.split('\t')
    if (c + values.length > maxColumns) throw Error('Use up to 26 columns.')
    values.forEach((v, j) => {
      if (v.length > maxCell) throw Error('Use up to 1,000 characters per cell.')
      next[address(r + i, c + j)] = v
    })
  })
  return next
}
export function dimensions(cells: Cells) {
  let rows = 20,
    cols = 8
  for (const key of Object.keys(cells)) {
    const [r, c] = position(key)
    rows = Math.max(rows, r + 1)
    cols = Math.max(cols, c + 1)
  }
  return { rows, cols }
}

type Value = { value: number | string; formula?: string; error?: boolean }
function numeric(v: Value) {
  if (v.error) throw Error(String(v.value))
  if (v.value === '') return 0
  if (typeof v.value !== 'number') throw Error('#VALUE!')
  return v.value
}
export function calculate(cells: Cells) {
  const cache = new Map<string, Value>(),
    visiting = new Set<string>()
  let operations = 0
  function cell(key: string): Value {
    if (++operations > 250000) throw Error('#LIMIT!')
    const saved = cache.get(key)
    if (saved) return saved
    if (visiting.has(key)) throw Error('#CYCLE!')
    if (visiting.size > 64) throw Error('#LIMIT!')
    const raw = cells[key] || ''
    if (!raw.startsWith('='))
      return {
        value: number.test(raw) && Number.isFinite(Number(raw)) && raw.length <= 15 ? Number(raw) : raw,
      }
    visiting.add(key)
    let result: Value
    try {
      const source = raw.slice(1).toUpperCase()
      const tokens = source.match(/\d+(?:\.\d+)?|[A-Z]+\d*|\S/g) || []
      if (tokens.length > 160 || raw.length > maxCell) throw Error('#LIMIT!')
      let index = 0
      const peek = () => tokens[index]
      const take = () => tokens[index++]
      function expect(token: string) {
        if (take() !== token) throw Error('#FORMULA!')
      }
      function ref() {
        const key = take()
        position(key)
        return cell(key)
      }
      function aggregate(fn: string) {
        expect('(')
        const values: number[] = []
        function include(v: Value) {
          if (v.error) throw Error(String(v.value))
          if (typeof v.value === 'number') values.push(v.value)
        }
        do {
          if (reference.test(peek()) && tokens[index + 1] === ':') {
            const [r, c] = position(take())
            take()
            const [endR, endC] = position(take())
            for (let y = Math.min(r, endR); y <= Math.max(r, endR); y++) {
              for (let x = Math.min(c, endC); x <= Math.max(c, endC); x++) include(cell(address(y, x)))
            }
          } else if (reference.test(peek()) && [',', ')'].includes(tokens[index + 1])) include(ref())
          else values.push(sum())
          if (peek() !== ',') break
          take()
        } while (true)
        expect(')')
        if (fn === 'COUNT') return values.length
        if (fn === 'MIN') return values.length ? values.reduce((a, b) => Math.min(a, b)) : 0
        if (fn === 'MAX') return values.length ? values.reduce((a, b) => Math.max(a, b)) : 0
        const total = values.reduce((a, b) => a + b, 0)
        if (fn === 'AVERAGE' && !values.length) throw Error('#DIV/0!')
        return fn === 'AVERAGE' ? total / values.length : total
      }
      function atom(): number {
        const op = peek()
        if (op === '+' || op === '-') {
          take()
          return (op === '-' ? -1 : 1) * atom()
        }
        if (op === '(') {
          take()
          const n = sum()
          expect(')')
          return n
        }
        if (reference.test(op)) return numeric(ref())
        if (['SUM', 'AVERAGE', 'MIN', 'MAX', 'COUNT'].includes(op)) return aggregate(take())
        if (!op || !/^\d+(?:\.\d+)?$/.test(op)) throw Error('#FORMULA!')
        return Number(take())
      }
      function product() {
        let n = atom()
        while (peek() === '*' || peek() === '/') {
          const op = take(),
            v = atom()
          if (op === '/' && v === 0) throw Error('#DIV/0!')
          n = op === '*' ? n * v : n / v
        }
        return n
      }
      function sum() {
        let n = product()
        while (peek() === '+' || peek() === '-') {
          const op = take(),
            v = product()
          n = op === '+' ? n + v : n - v
        }
        return n
      }
      const value = sum()
      if (index !== tokens.length) throw Error('#FORMULA!')
      if (!Number.isFinite(value)) throw Error('#NUM!')
      result = { value, formula: tokens.join('') }
    } catch (error) {
      result = { value: error instanceof Error ? error.message : '#FORMULA!', error: true }
    } finally {
      visiting.delete(key)
    }
    cache.set(key, result)
    return result
  }
  return Object.fromEntries(
    Object.keys(cells)
      .filter((k) => cells[k])
      .map((k) => {
        try {
          return [k, cell(k)]
        } catch {
          return [k, { value: '#LIMIT!', error: true }]
        }
      }),
  ) as Record<string, Value>
}
