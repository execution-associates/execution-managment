import {
  address,
  calculate,
  dimensions,
  maxCell,
  maxRows,
  maxColumns,
  position,
  type Cells,
} from './office-sheet'

export type OfficeKind = 'docx' | 'xlsx'
export const officeMime = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
}
export type Run = { text: string; bold?: boolean; italic?: boolean; underline?: boolean }
export type Paragraph = { style: 'p' | 'h1' | 'h2'; runs: Run[] }
export type OfficeData = { kind: 'docx'; paragraphs: Paragraph[] } | { kind: 'xlsx'; cells: Cells }
export const officeLimit = 2_000_000
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf8', { fatal: true })
const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const ns = 'http://schemas.openxmlformats.org/'
const rel = ns + 'officeDocument/2006/relationships'
const word = ns + 'wordprocessingml/2006/main'
const sheet = ns + 'spreadsheetml/2006/main'
const xml = (text: string) =>
  text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
const unsupported =
  'This editor reopens documents and spreadsheets saved here. Paste content from other files into a new document or spreadsheet.'
const tooLarge = 'This editor supports files up to 2 MB. Split your content into smaller files.'

// Small, deterministic ZIP writer. All entries are UTF-8 XML, stored without compression.
function crc32(data: Uint8Array) {
  let crc = 0xffffffff
  for (const byte of data) {
    crc ^= byte
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}
function zip(parts: Record<string, string>, limit = officeLimit) {
  const files = Object.entries(parts).map(([path, content]) => ({
    name: encoder.encode(path),
    data: encoder.encode(declaration + content),
  }))
  const size = files.reduce((n, file) => n + 76 + file.name.length * 2 + file.data.length, 22)
  if (size > limit)
    throw Error(limit === officeLimit ? tooLarge : 'Export a smaller selection of charts (16 MB maximum).')
  const out = new Uint8Array(size),
    view = new DataView(out.buffer)
  let i = 0
  function short(n: number) {
    view.setUint16(i, n, true)
    i += 2
  }
  function long(n: number) {
    view.setUint32(i, n, true)
    i += 4
  }
  function append(data: Uint8Array) {
    out.set(data, i)
    i += data.length
  }
  const offsets = files.map(({ name, data }) => {
    const offset = i
    long(0x04034b50)
    short(20)
    short(0)
    short(0)
    short(0)
    short(33)
    long(crc32(data))
    long(data.length)
    long(data.length)
    short(name.length)
    short(0)
    append(name)
    append(data)
    return offset
  })
  const start = i
  files.forEach(({ name }, j) => {
    const offset = offsets[j]
    long(0x02014b50)
    short(20)
    append(out.subarray(offset + 4, offset + 30))
    short(0)
    short(0)
    short(0)
    long(0)
    long(offset)
    append(name)
  })
  const length = i - start
  long(0x06054b50)
  short(0)
  short(0)
  short(files.length)
  short(files.length)
  long(length)
  long(start)
  short(0)
  return out
}
export function officePart(buffer: ArrayBuffer, path: string) {
  if (buffer.byteLength > officeLimit) throw Error(tooLarge)
  const view = new DataView(buffer)
  for (let i = 0, count = 0; i + 30 <= buffer.byteLength && count < 10; count++) {
    if (view.getUint32(i, true) !== 0x04034b50 || view.getUint16(i + 6, true) || view.getUint16(i + 8, true))
      break
    const size = view.getUint32(i + 18, true),
      length = view.getUint16(i + 26, true)
    const start = i + 30 + length + view.getUint16(i + 28, true)
    if (start + size > buffer.byteLength || view.getUint32(i + 22, true) !== size) break
    if (decoder.decode(new Uint8Array(buffer, i + 30, length)) === path) {
      const bytes = new Uint8Array(buffer, start, size)
      if (view.getUint32(i + 14, true) !== crc32(bytes))
        throw Error('File is damaged. Try an earlier version.')
      return decoder.decode(bytes)
    }
    i = start + size
  }
  throw Error(unsupported)
}

function relationships(type: string, target: string) {
  return (
    '<Relationships xmlns="' +
    ns +
    'package/2006/relationships"><Relationship Id="rId1" Type="' +
    rel +
    '/' +
    type +
    '" Target="' +
    target +
    '"/></Relationships>'
  )
}
function documentXml(paragraphs: Paragraph[]) {
  return (
    '<w:document xmlns:w="' +
    word +
    '"><w:body>' +
    paragraphs
      .map((p) => {
        const size = p.style === 'h1' ? 40 : p.style === 'h2' ? 30 : 22
        const level = p.style === 'p' ? '' : '<w:outlineLvl w:val="' + (p.style === 'h1' ? 0 : 1) + '"/>'
        return (
          '<w:p><w:pPr>' +
          level +
          '</w:pPr>' +
          p.runs
            .map(
              (r) =>
                '<w:r><w:rPr>' +
                (r.bold || p.style !== 'p' ? '<w:b/>' : '') +
                (r.italic ? '<w:i/>' : '') +
                '<w:sz w:val="' +
                size +
                '"/>' +
                (r.underline ? '<w:u w:val="single"/>' : '') +
                '</w:rPr><w:t xml:space="preserve">' +
                xml(r.text).replaceAll('\n', '</w:t><w:br/><w:t xml:space="preserve">') +
                '</w:t></w:r>',
            )
            .join('') +
          '</w:p>'
        )
      })
      .join('') +
    '</w:body></w:document>'
  )
}
function worksheetXml(cells: Cells) {
  const result = calculate(cells)
  const { rows, cols } = dimensions(cells)
  const records = []
  for (let r = 0; r < rows; r++) {
    let content = ''
    for (let c = 0; c < cols; c++) {
      const key = address(r, c),
        v = result[key]
      if (!v) continue
      if (typeof v.value === 'number') {
        content +=
          '<c r="' +
          key +
          '">' +
          (v.formula ? '<f>' + xml(v.formula) + '</f>' : '') +
          '<v>' +
          (v.formula ? String(v.value) : xml(cells[key])) +
          '</v></c>'
      } else {
        // Preserve malformed formulas as literal text, never executable workbook formulas.
        content +=
          '<c r="' + key + '" t="inlineStr"><is><t xml:space="preserve">' + xml(cells[key]) + '</t></is></c>'
      }
    }
    if (content) records.push('<row r="' + (r + 1) + '">' + content + '</row>')
  }
  return (
    '<worksheet xmlns="' +
    sheet +
    '"><cols><col min="1" max="26" width="19" customWidth="1"/></cols><sheetData>' +
    records.join('') +
    '</sheetData></worksheet>'
  )
}
export function officeFile(name: string, data: OfficeData) {
  const doc = data.kind === 'docx'
  const main = doc ? 'word/document.xml' : 'xl/workbook.xml'
  const base = 'application/vnd.openxmlformats-officedocument.'
  const parts: Record<string, string> = {
    '[Content_Types].xml':
      '<Types xmlns="' +
      ns +
      'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/' +
      main +
      '" ContentType="' +
      base +
      (doc ? 'wordprocessingml.document' : 'spreadsheetml.sheet') +
      '.main+xml"/>' +
      (doc
        ? ''
        : '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="' +
          base +
          'spreadsheetml.worksheet+xml"/>') +
      '</Types>',
    '_rels/.rels': relationships('officeDocument', main),
  }
  if (doc) parts[main] = documentXml(data.paragraphs)
  else {
    parts[main] =
      '<workbook xmlns="' +
      sheet +
      '" xmlns:r="' +
      rel +
      '"><sheets><sheet name="Sheet 1" sheetId="1" r:id="rId1"/></sheets></workbook>'
    parts['xl/_rels/workbook.xml.rels'] = relationships('worksheet', 'worksheets/sheet1.xml')
    parts['xl/worksheets/sheet1.xml'] = worksheetXml(data.cells)
  }
  return new File([zip(parts)], name + '.' + data.kind, { type: officeMime[data.kind] })
}

// Reconstruct only plain text and supported styles. Never insert XML nodes into the page.
export function reopenOffice(buffer: ArrayBuffer, kind: OfficeKind): OfficeData {
  const doc = kind === 'docx'
  const source = officePart(buffer, doc ? 'word/document.xml' : 'xl/worksheets/sheet1.xml')
  if (/<!|<\?(?!xml )/.test(source) || !source.startsWith(declaration)) throw Error(unsupported)
  const tree = new DOMParser().parseFromString(source, 'application/xml')
  if (tree.querySelector('parsererror') || tree.documentElement.namespaceURI !== (doc ? word : sheet))
    throw Error(unsupported)
  if (doc) {
    const paragraphs: Paragraph[] = []
    for (const paragraph of tree.getElementsByTagNameNS(word, 'p')) {
      const level = paragraph.getElementsByTagNameNS(word, 'outlineLvl')[0]?.getAttributeNS(word, 'val')
      const runs = Array.from(paragraph.children)
        .filter((el) => el.localName === 'r')
        .map((run) => {
          const has = (tag: string) => run.getElementsByTagNameNS(word, tag).length > 0
          const text = Array.from(run.children)
            .map((el) => (el.localName === 'br' ? '\n' : el.localName === 't' ? el.textContent : ''))
            .join('')
          return { text, bold: has('b'), italic: has('i'), underline: has('u') }
        })
      paragraphs.push({ style: level === '0' ? 'h1' : level === '1' ? 'h2' : 'p', runs })
      if (paragraphs.length > 5000) throw Error(tooLarge)
    }
    if (!paragraphs.length) throw Error(unsupported)
    return { kind, paragraphs }
  }
  const cells: Cells = {}
  for (const cell of tree.getElementsByTagNameNS(sheet, 'c')) {
    const key = cell.getAttribute('r') || ''
    position(key)
    const formula = cell.getElementsByTagNameNS(sheet, 'f')[0]
    const value = cell.getElementsByTagNameNS(sheet, cell.getAttribute('t') === 'inlineStr' ? 't' : 'v')[0]
    const raw = formula ? '=' + formula.textContent : value?.textContent
    if (!raw || raw.length > maxCell || Object.hasOwn(cells, key)) throw Error(unsupported)
    cells[key] = raw
  }
  if (Object.keys(cells).length > maxRows * maxColumns) throw Error(unsupported)
  return { kind, cells }
}

// Report downloads may have multiple sheets or more than 200 rows. Use the
// same ZIP writer and cell encoding as the editor without executing formulas.
type ReportSheet = { title: string; rows: (string | number | null)[][] }
export function excelSnapshot(name: string, tables: ReportSheet[]) {
  if (!tables.length || tables.length > 24) throw Error('Choose 1–24 reports.')
  const parts: Record<string, string> = { '_rels/.rels': relationships('officeDocument', 'xl/workbook.xml') }
  const names: string[] = [],
    links: string[] = [],
    types: string[] = []
  const content = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'
  let size = 0
  for (const [index, table] of tables.entries()) {
    const id = index + 1
    const path = 'worksheets/sheet' + id + '.xml'
    const label = (id + ' ' + table.title.replace(/[\\/*?:\[\]'\x00-\x1f]/g, ' '))
      .slice(0, 31)
      .replace(/[\ud800-\udbff]$/, '')
      .trim()
    names.push(
      '<sheet name="' +
        xml(label).replaceAll('"', '&quot;') +
        '" sheetId="' +
        id +
        '" r:id="rId' +
        id +
        '"/>',
    )
    links.push('<Relationship Id="rId' + id + '" Type="' + rel + '/worksheet" Target="' + path + '"/>')
    types.push('<Override PartName="/xl/' + path + '" ContentType="' + content + 'worksheet+xml"/>')
    const records: string[] = []
    for (const [i, row] of table.rows.entries()) {
      if (i > 5000 || row.length > maxColumns) throw Error('Choose a smaller result set.')
      const cells = row
        .map((value, j) => {
          if (value === null || value === '') return ''
          const tag = '<c r="' + address(i, j) + '"'
          if (typeof value === 'number' && Number.isFinite(value))
            return tag + '><v>' + String(value) + '</v></c>'
          const text = String(value)
          if (text.length > 32767) throw Error('A label exceeds the Excel cell length limit.')
          return tag + ' t="inlineStr"><is><t xml:space="preserve">' + xml(text) + '</t></is></c>'
        })
        .join('')
      size += cells.length
      if (size > 16_000_000) throw Error('Download individual charts to stay under 16 MB.')
      records.push('<row r="' + (i + 1) + '">' + cells + '</row>')
    }
    parts['xl/' + path] =
      '<worksheet xmlns="' +
      sheet +
      '"><cols><col min="1" max="1" width="36" customWidth="1"/><col min="2" max="26" width="20" customWidth="1"/></cols><sheetData>' +
      records.join('') +
      '</sheetData></worksheet>'
  }
  parts['xl/workbook.xml'] =
    '<workbook xmlns="' + sheet + '" xmlns:r="' + rel + '"><sheets>' + names.join('') + '</sheets></workbook>'
  parts['xl/_rels/workbook.xml.rels'] =
    '<Relationships xmlns="' + ns + 'package/2006/relationships">' + links.join('') + '</Relationships>'
  parts['[Content_Types].xml'] =
    '<Types xmlns="' +
    ns +
    'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="' +
    content +
    'sheet.main+xml"/>' +
    types.join('') +
    '</Types>'
  return new File([zip(parts, 16_000_000)], name + '.xlsx', { type: officeMime.xlsx })
}
