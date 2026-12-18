import { crc32 } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { calculate, dimensions, paste, position } from '../src/modules/office-sheet'
import { officeFile, officePart, officeLimit } from '../src/modules/office-format'

describe('CRM spreadsheet arithmetic', () => {
  it('evaluates formulas, precedence, aggregates, blanks and reverse ranges', () => {
    const values = calculate({
      A1: 'Q1',
      A2: '250',
      A3: '500',
      A5: '= SUM(a1:A4)',
      B1: '=A5/3',
      B2: '=-(B1 - 10)*2',
      B3: '=average(A4:A1)',
      B4: '=MIN(A1:A3,B2)',
      B5: '=MAX(A5,B2)',
      C1: '=COUNT(A1:A4)',
      C2: '=2+4*5',
      C3: '=SUM(A2,SUM(A3,B1))',
    })
    expect(values.A5).toEqual({ value: 750, formula: 'SUM(A1:A4)' })
    expect(
      [values.B1, values.B2, values.B3, values.B4, values.B5, values.C1, values.C2, values.C3].map(
        (v) => v.value,
      ),
    ).toEqual([250, -480, 375, -480, 750, 2, 22, 1000])
  })
  it('reports cycles, invalid functions and arithmetic errors without executing input', () => {
    const values = calculate({
      A1: '=B1',
      B1: '=SUM(A1:A3)',
      A2: '=1/0',
      A3: '=A201',
      A4: '=UNKNOWN(0)',
      A5: '=1+1',
      A6: '=1/0+1',
      A7: '=A5&"foo"',
      A8: '=1 2',
      A9: '=A1+1',
      A10: '=AVERAGE(Z1:Z2)',
    })
    expect(values.A1.value).toBe('#CYCLE!')
    expect(values.A2.value).toBe('#DIV/0!')
    expect(values.A3.value).toBe('#REF!')
    expect(values.A4.value).toBe('#FORMULA!')
    expect(values.A5.value).toBe(2)
    for (const key of ['A6', 'A7', 'A8', 'A9', 'A10']) expect(values[key].error).toBe(true)
  })
  it('pastes tab-separated data at the chosen cell and rejects overflows', () => {
    const next = paste({ A1: 'Header' }, 'B3', 'Plan\tAmount\r\nQ1\t100\r\n')
    expect(next).toEqual({ A1: 'Header', B3: 'Plan', C3: 'Amount', B4: 'Q1', C4: '100' })
    expect(dimensions({ Z200: 'x' })).toEqual({ rows: 200, cols: 26 })
    expect(() => position('__proto__')).toThrow()
    expect(() => paste({}, 'Z1', '1\t2')).toThrow()
    expect(() => paste({}, 'A200', '1\n2')).toThrow()
    expect(() => paste({}, 'A1', 'x'.repeat(1001))).toThrow()
  })
})

// Verify central directory offsets, local headers and CRCs independently of the editor reader.
async function inspect(file) {
  const buffer = await file.arrayBuffer()
  const bytes = Buffer.from(buffer),
    end = bytes.length - 22
  expect(bytes.readUInt32LE(end)).toBe(0x06054b50)
  let start = bytes.readUInt32LE(end + 16)
  expect(start + bytes.readUInt32LE(end + 12)).toBe(end)
  const entries = {}
  for (let i = 0; i < bytes.readUInt16LE(end + 10); i++) {
    expect(bytes.readUInt32LE(start)).toBe(0x02014b50)
    const offset = bytes.readUInt32LE(start + 42),
      length = bytes.readUInt16LE(start + 28)
    const key = bytes.toString('utf8', start + 46, start + 46 + length)
    const size = bytes.readUInt32LE(start + 24),
      begin = offset + length + 30
    expect(bytes.readUInt32LE(offset)).toBe(0x04034b50)
    const part = bytes.subarray(begin, begin + size)
    expect(crc32(part)).toBe(bytes.readUInt32LE(start + 16))
    expect(officePart(buffer, key)).toBe(part.toString())
    entries[key] = part.toString()
    start += 46 + length
  }
  expect(start).toBe(end)
  return entries
}
describe('portable Office files', () => {
  it('writes a standard Word document with styled, escaped Unicode text', async () => {
    const file = officeFile('Report', {
      kind: 'docx',
      paragraphs: [
        { style: 'h1', runs: [{ text: 'A & B café' }] },
        { style: 'p', runs: [{ text: '<script>\nNew line', italic: true, underline: true }] },
      ],
    })
    expect(file.name).toBe('Report.docx')
    const entries = await inspect(file)
    expect(entries['_rels/.rels']).toContain('word/document.xml')
    const xml = entries['word/document.xml']
    expect(xml).toContain('A &amp; B café')
    expect(xml).toContain('&lt;script&gt;')
    expect(xml).toContain('<w:br/>')
    expect(xml).toContain('<w:i/>')
    expect(xml).toContain('<w:u ')
  })
  it('exports validated formulas and cached numeric results, and quotes external functions as text', async () => {
    const file = officeFile('Budget', {
      kind: 'xlsx',
      cells: {
        A1: '125',
        E1: '0.0000001',
        A2: '50',
        A3: '=sum(A1:A2)',
        B1: '=HYPERLINK("https://example.org")',
        C1: '0001',
        D1: 'A < B',
      },
    })
    expect(file.name).toBe('Budget.xlsx')
    const parts = await inspect(file)
    expect(parts['xl/workbook.xml']).toContain('Sheet 1')
    const xml = parts['xl/worksheets/sheet1.xml']
    expect(xml).toContain('<f>SUM(A1:A2)</f><v>175</v>')
    expect(xml).not.toContain('<f>HYPERLINK')
    expect(xml).toContain('=HYPERLINK(')
    expect(xml).toContain('>0001</t>')
    expect(xml).toContain('A &lt; B')
    expect(xml).toContain('<v>0.0000001</v>')
  })
  it('rejects unknown, oversized and corrupted files before opening', async () => {
    expect(() => officePart(new ArrayBuffer(1), 'a')).toThrow()
    expect(() => officePart(new ArrayBuffer(officeLimit + 1), 'a')).toThrow()
    const file = officeFile('Budget', { kind: 'xlsx', cells: { A1: '12' } })
    const bytes = new Uint8Array(await file.arrayBuffer())
    bytes[65] ^= 1
    expect(() => officePart(bytes.buffer, '[Content_Types].xml')).toThrow()
  })
})
