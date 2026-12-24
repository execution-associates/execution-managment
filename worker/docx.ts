import { HttpError } from './http'
import { child, elements, find, openZip, parseXml, textOf, value, type XmlNode, type Zip } from './docx-xml'

// Reads the parts of a Word file that change what a contract says or how it is numbered.
// Anything that would silently disappear from the signing copy is refused, never dropped.
export type Family = 'sans' | 'serif' | 'humanist' | 'mono'
export interface TextStyle {
  family: Family
  size: number
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
  caps: boolean
  smallCaps: boolean
  hidden: boolean
  color: string
  highlight: string
  vertical: '' | 'superscript' | 'subscript'
}
export type Inline =
  | { kind: 'text'; text: string; style: TextStyle }
  | { kind: 'tab' | 'line' | 'page' | 'number' | 'total'; style: TextStyle }
  | { kind: 'image'; data: Uint8Array; type: 'png' | 'jpeg'; width: number; height: number; style: TextStyle }
export interface Tab {
  at: number
  align: string
  leader: string
}
export interface Border {
  width: number
  color: string
}
export type Borders = Partial<
  Record<'top' | 'bottom' | 'left' | 'right' | 'insideH' | 'insideV', Border | null>
>
export interface Paragraph {
  kind: 'paragraph'
  align: string
  left: number
  right: number
  first: number
  before: number
  after: number
  line: number
  lineRule: string
  keepNext: boolean
  keepLines: boolean
  pageBreak: boolean
  contextual: boolean
  styleId: string
  tabs: Tab[]
  borders: Borders
  label?: { text: string; style: TextStyle; suffix: string }
  runs: Inline[]
  mark: TextStyle
}
export interface Cell {
  span: number
  merge: '' | 'start' | 'continue'
  borders: Borders
  fill: string
  align: string
  margins: { top: number; bottom: number; left: number; right: number }
  blocks: Paragraph[]
}
export interface Table {
  kind: 'table'
  align: string
  indent: number
  grid: number[]
  rows: { cells: Cell[]; height: number; exact: boolean; header: boolean; skip: number }[]
}
export type Block = Paragraph | Table
export interface Section {
  width: number
  height: number
  top: number
  bottom: number
  left: number
  right: number
  headerAt: number
  footerAt: number
  continuous: boolean
  start?: number
  format: string
  titlePage: boolean
  headers: Record<string, Block[]>
  footers: Record<string, Block[]>
  blocks: Block[]
}
export interface WordDocument {
  sections: Section[]
  evenOdd: boolean
  tabStop: number
  warnings: string[]
}

const refuse = (what: string) =>
  new HttpError(
    415,
    `This Word file has ${what}, which cannot be copied exactly. In Word choose Save as PDF, upload the PDF and request signatures on that.`,
  )
const points = (twips: string | undefined, fallback = 0) => {
  const n = Number(twips)
  return twips === undefined || !Number.isFinite(n) ? fallback : n / 20
}
const on = (node: XmlNode | undefined) =>
  node ? !['0', 'false', 'off', 'none'].includes(node.attrs['w:val'] ?? '1') : undefined

const families: [RegExp, Family][] = [
  [/courier|consolas|mono|menlo|typewriter/i, 'mono'],
  [/calibri|carlito|aptos|candara|corbel|segoe|lato|open sans/i, 'humanist'],
  [/arial|helvetica|sans|verdana|tahoma|trebuchet|roboto|inter|gothic|franklin|geist/i, 'sans'],
]
const familyOf = (name: string): Family => families.find(([match]) => match.test(name))?.[1] ?? 'serif'

type Props = { run: Partial<TextStyle>; paragraph: XmlNode[] }
interface Style extends Props {
  type: string
  based?: string
  table?: XmlNode
  cell?: XmlNode
}
interface Level {
  start: number
  format: string
  text: string
  suffix: string
  restart?: number
  legal: boolean
  run: Partial<TextStyle>
  paragraph?: XmlNode
  style?: string
}

function runProps(node: XmlNode | undefined, theme: Record<string, string>): Partial<TextStyle> {
  if (!node) return {}
  const out: Partial<TextStyle> = {}
  const flags = {
    bold: 'w:b',
    italic: 'w:i',
    strike: 'w:strike',
    caps: 'w:caps',
    smallCaps: 'w:smallCaps',
    hidden: 'w:vanish',
  } as const
  for (const [key, tag] of Object.entries(flags)) {
    const flag = on(child(node, tag))
    if (flag !== undefined) out[key as keyof typeof flags] = flag
  }
  if (on(child(node, 'w:dstrike'))) out.strike = true
  const underline = child(node, 'w:u')
  if (underline) out.underline = on(underline)
  const size = Number(value(node, 'w:sz'))
  if (size > 0) out.size = Math.min(size / 2, 200)
  const fonts = child(node, 'w:rFonts')?.attrs
  const themed = fonts?.['w:asciiTheme'] ?? fonts?.['w:hAnsiTheme']
  const font = themed
    ? theme[themed.startsWith('major') ? 'major' : 'minor']
    : (fonts?.['w:ascii'] ?? fonts?.['w:hAnsi'])
  if (font) out.family = familyOf(font)
  const color = value(node, 'w:color')
  if (color) out.color = /^[\da-f]{6}$/i.test(color) ? color : '000000'
  const highlight = value(node, 'w:highlight')
  if (highlight) out.highlight = highlight === 'none' ? '' : highlight
  const vertical = value(node, 'w:vertAlign')
  if (vertical) out.vertical = vertical === 'superscript' || vertical === 'subscript' ? vertical : ''
  return out
}

const ones = ['', 'i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix']
export function formatNumber(n: number, format: string): string {
  if (format === 'decimal') return String(n)
  if (format === 'decimalZero') return String(n).padStart(2, '0')
  if (format === 'none') return ''
  if (format.endsWith('Letter')) {
    // Word repeats the letter after z: aa, bb, cc.
    const letter = n < 1 ? '' : String.fromCharCode(97 + ((n - 1) % 26)).repeat(Math.ceil(n / 26))
    return format === 'upperLetter' ? letter.toUpperCase() : letter
  }
  if (format.endsWith('Roman')) {
    const tens = ['', 'x', 'xx', 'xxx', 'xl', 'l', 'lx', 'lxx', 'lxxx', 'xc'][Math.floor(n / 10) % 10]
    const text = 'c'.repeat(Math.floor(n / 100)) + tens + ones[n % 10]
    return format === 'upperRoman' ? text.toUpperCase() : text
  }
  if (format === 'ordinal') {
    const tail = n % 100 > 10 && n % 100 < 14 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')
    return n + tail
  }
  throw refuse('an unusual numbering style')
}

// Symbol fonts store private code points. Only the marks contracts use are mapped.
const symbolMap: Record<string, string> = {
  wingdings_a7: '▪',
  wingdings_a8: '☐',
  wingdings_6f: '☐',
  wingdings_71: '❑',
  wingdings_fe: '☑',
  wingdings_fd: '☒',
  wingdings_78: '☒',
  wingdings_fc: '✓',
  wingdings_fb: '✗',
  wingdings_d8: '➢',
  wingdings_e0: '→',
  wingdings_9f: '•',
  wingdings_6e: '■',
  wingdings_76: '❖',
  wingdings_77: '⬥',
  symbol_b7: '•',
  symbol_d2: '®',
  symbol_d3: '©',
  symbol_d4: '™',
  symbol_b3: '≥',
  symbol_a3: '≤',
  symbol_ae: '→',
  symbol_b0: '°',
  symbol_b1: '±',
  symbol_2d: '−',
}
function symbol(font: string, code: number) {
  const mark = symbolMap[(/wingdings/i.test(font) ? 'wingdings_' : 'symbol_') + (code & 0xff).toString(16)]
  if (!mark) throw refuse('a special symbol')
  return mark
}

export async function readWord(file: Uint8Array): Promise<WordDocument> {
  const zip = await openZip(file)
  const main = zip.has('word/document.xml') ? 'word/document.xml' : await mainPart(zip)
  const folder = main.slice(0, main.lastIndexOf('/') + 1)
  const part = async (name: string) =>
    zip.has(folder + name) ? parseXml(await zip.bytes(folder + name)) : undefined
  const [root, styleRoot, numberRoot, settings] = [
    parseXml(await zip.bytes(main)),
    await part('styles.xml'),
    await part('numbering.xml'),
    await part('settings.xml'),
  ]
  const relations = await relationsOf(zip, main)
  const themePath = [...relations.values()].find((r) => r.type.endsWith('/theme'))?.target
  const themeRoot = themePath && zip.has(themePath) ? parseXml(await zip.bytes(themePath)) : undefined
  const themeFont = (name: string) => find(find(themeRoot, name), 'a:latin')?.attrs.typeface ?? 'Calibri'
  const theme = { major: themeFont('a:majorFont'), minor: themeFont('a:minorFont') }
  const warnings = new Set<string>()

  const styles = new Map<string, Style>()
  const defaults: Record<string, string> = {}
  for (const node of elements(styleRoot, 'w:style')) {
    const id = node.attrs['w:styleId']
    const type = node.attrs['w:type'] ?? 'paragraph'
    if (on({ name: '', attrs: { 'w:val': node.attrs['w:default'] ?? '0' }, children: [] }))
      defaults[type] = id
    styles.set(id, {
      type,
      based: value(node, 'w:basedOn'),
      run: runProps(child(node, 'w:rPr'), theme),
      paragraph: elements(node, 'w:pPr'),
      table: child(node, 'w:tblPr'),
      cell: child(node, 'w:tcPr'),
    })
  }
  const docDefaults = child(styleRoot, 'w:docDefaults')
  const plain: TextStyle = {
    family: 'serif',
    size: 10,
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    caps: false,
    smallCaps: false,
    hidden: false,
    color: '000000',
    highlight: '',
    vertical: '',
    ...runProps(child(child(docDefaults, 'w:rPrDefault'), 'w:rPr'), theme),
  }
  const basePPr = child(child(docDefaults, 'w:pPrDefault'), 'w:pPr')
  function chain(id: string | undefined) {
    const list: Style[] = []
    for (let next = id; next && list.length < 30; next = styles.get(next)?.based) {
      const style = styles.get(next)
      if (!style) break
      list.unshift(style)
    }
    return list
  }

  const abstracts = new Map<string, XmlNode>()
  for (const node of elements(numberRoot, 'w:abstractNum')) abstracts.set(node.attrs['w:abstractNumId'], node)
  const nums = new Map<string, { abstract: string; levels: Level[]; overrides: Set<number> }>()
  function readLevel(node: XmlNode): Level {
    const restart = value(node, 'w:lvlRestart')
    const text = value(node, 'w:lvlText') ?? ''
    const fonts = child(child(node, 'w:rPr'), 'w:rFonts')?.attrs['w:ascii'] ?? ''
    const format = value(node, 'w:numFmt') ?? 'decimal'
    return {
      start: Number(value(node, 'w:start') ?? 0),
      format,
      text:
        format === 'bullet'
          ? Array.from(text, (c) =>
              c >= '\ue000' && c <= '\uf8ff'
                ? bullet(fonts, c.charCodeAt(0))
                : /courier/i.test(fonts) && c === 'o'
                  ? '○'
                  : c,
            ).join('')
          : text,
      suffix: value(node, 'w:suff') ?? 'tab',
      restart: restart === undefined ? undefined : Number(restart),
      legal: on(child(node, 'w:isLgl')) ?? false,
      run: runProps(child(node, 'w:rPr'), theme),
      paragraph: child(node, 'w:pPr'),
      style: value(node, 'w:pStyle'),
    }
  }
  for (const node of elements(numberRoot, 'w:num')) {
    let abstract = value(node, 'w:abstractNumId') ?? ''
    const link = value(abstracts.get(abstract), 'w:numStyleLink')
    if (link) for (const [id, other] of abstracts) if (value(other, 'w:styleLink') === link) abstract = id
    const levels: Level[] = []
    for (const level of elements(abstracts.get(abstract), 'w:lvl'))
      levels[Number(level.attrs['w:ilvl'])] = readLevel(level)
    const overrides = new Set<number>()
    for (const override of elements(node, 'w:lvlOverride')) {
      const at = Number(override.attrs['w:ilvl'])
      const replaced = child(override, 'w:lvl')
      if (replaced) levels[at] = readLevel(replaced)
      const start = value(override, 'w:startOverride')
      if (start !== undefined && levels[at]) {
        levels[at] = { ...levels[at], start: Number(start) }
        overrides.add(at)
      }
    }
    nums.set(node.attrs['w:numId'], { abstract, levels, overrides })
  }
  // Lists that share a definition also share their counters, as they do in Word.
  const counters = new Map<string, (number | undefined)[]>()
  const started = new Set<string>()
  function numberLabel(numId: string, at: number, style: TextStyle): Paragraph['label'] {
    const num = nums.get(numId)
    const level = num?.levels[at]
    if (!num || !level) return
    const counts = counters.get(num.abstract) ?? []
    counters.set(num.abstract, counts)
    if (!started.has(numId + ':' + at)) {
      started.add(numId + ':' + at)
      if (num.overrides.has(at)) counts[at] = undefined
    }
    counts[at] = counts[at] === undefined ? level.start : counts[at] + 1
    for (let deeper = at + 1; deeper < 9; deeper++) {
      const restart = num.levels[deeper]?.restart
      if (restart === undefined || (restart > 0 && at < restart)) counts[deeper] = undefined
    }
    const text =
      level.format === 'bullet'
        ? level.text
        : level.text.replace(/%(\d)/g, (_, digit: string) => {
            const other = Number(digit) - 1
            const source = num.levels[other]
            if (!source) return ''
            counts[other] ??= source.start
            return formatNumber(
              counts[other],
              level.legal && source.format !== 'none' ? 'decimal' : source.format,
            )
          })
    return { text, style: { ...style, ...level.run }, suffix: level.suffix }
  }

  function paragraphProps(list: XmlNode[]) {
    const p = {
      align: 'left',
      left: 0,
      right: 0,
      first: 0,
      before: 0,
      after: 0,
      line: 1,
      lineRule: 'auto',
      keepNext: false,
      keepLines: false,
      pageBreak: false,
      contextual: false,
      tabs: [] as Tab[],
      borders: {} as Borders,
    }
    for (const node of list) {
      const jc = value(node, 'w:jc')
      if (jc) p.align = { start: 'left', end: 'right', both: 'justify', distribute: 'justify' }[jc] ?? jc
      const ind = child(node, 'w:ind')?.attrs
      if (ind) {
        p.left = points(ind['w:left'] ?? ind['w:start'], p.left)
        p.right = points(ind['w:right'] ?? ind['w:end'], p.right)
        if (ind['w:hanging'] !== undefined) p.first = -points(ind['w:hanging'])
        else if (ind['w:firstLine'] !== undefined) p.first = points(ind['w:firstLine'])
      }
      const spacing = child(node, 'w:spacing')?.attrs
      if (spacing) {
        p.before = on({ name: '', attrs: { 'w:val': spacing['w:beforeAutospacing'] ?? '0' }, children: [] })
          ? 14
          : points(spacing['w:before'], p.before)
        p.after = on({ name: '', attrs: { 'w:val': spacing['w:afterAutospacing'] ?? '0' }, children: [] })
          ? 14
          : points(spacing['w:after'], p.after)
        if (spacing['w:line']) {
          p.lineRule = spacing['w:lineRule'] ?? 'auto'
          p.line = Number(spacing['w:line']) / (p.lineRule === 'auto' ? 240 : 20)
        }
      }
      p.keepNext = on(child(node, 'w:keepNext')) ?? p.keepNext
      p.keepLines = on(child(node, 'w:keepLines')) ?? p.keepLines
      p.pageBreak = on(child(node, 'w:pageBreakBefore')) ?? p.pageBreak
      p.contextual = on(child(node, 'w:contextualSpacing')) ?? p.contextual
      for (const tab of elements(child(node, 'w:tabs'), 'w:tab')) {
        const at = points(tab.attrs['w:pos'])
        p.tabs = p.tabs.filter((t) => Math.abs(t.at - at) > 0.5)
        if (tab.attrs['w:val'] !== 'clear')
          p.tabs.push({ at, align: tab.attrs['w:val'] ?? 'left', leader: tab.attrs['w:leader'] ?? 'none' })
      }
      Object.assign(p.borders, readBorders(child(node, 'w:pBdr')))
      if (on(child(node, 'w:bidi'))) throw refuse('right-to-left text')
      if (child(node, 'w:framePr')) throw refuse('a text frame')
    }
    p.tabs.sort((a, b) => a.at - b.at)
    return p
  }

  let tableProps: XmlNode[] = []
  async function readParagraph(node: XmlNode, rels: Relations): Promise<Paragraph> {
    const direct = child(node, 'w:pPr')
    const styleId = value(direct, 'w:pStyle') ?? defaults.paragraph ?? ''
    const linked = chain(styleId)
    const styleNodes = linked.flatMap((s) => s.paragraph)
    if (elements(direct).some((n) => n.name === 'w:pPrChange')) throw tracked()
    const base: TextStyle = Object.assign({}, plain, ...linked.map((s) => s.run))

    // The nearest numbering wins. A style can carry its own list and level.
    let numId: string | undefined
    let at: string | undefined
    for (const source of [...styleNodes, ...(direct ? [direct] : [])]) {
      const num = child(source, 'w:numPr')
      if (!num) continue
      numId = value(num, 'w:numId') ?? numId
      at = value(num, 'w:ilvl') ?? at
    }
    const list = numId ? nums.get(numId) : undefined
    if (list && at === undefined) {
      const own = list.levels.findIndex((level) => level?.style === styleId)
      at = String(Math.max(0, own))
    }
    const level = list?.levels[Number(at)]
    const inStyle = styleNodes.some((n) => child(n, 'w:numPr'))
    const directNum = child(child(direct, 'w:numPr'), 'w:numId')
    const props = paragraphProps([
      ...(basePPr ? [basePPr] : []),
      ...tableProps,
      // Direct numbering overrides the style's indents. Numbering that came with the style does not.
      ...(level?.paragraph && inStyle && !directNum ? [level.paragraph] : []),
      ...styleNodes,
      ...(level?.paragraph && directNum ? [level.paragraph] : []),
      ...(direct ? [direct] : []),
    ])
    const markProps = child(direct, 'w:rPr')
    if (elements(markProps).some((n) => /^w:(ins|del|moveFrom|moveTo)$/.test(n.name))) throw tracked()
    const mark = { ...base, ...runProps(markProps, theme) }
    const runs: Inline[] = []
    await readInlines(node, base, runs, rels, { fields: [] })
    return {
      kind: 'paragraph',
      ...props,
      styleId,
      label: numId && numId !== '0' ? numberLabel(numId, Number(at ?? 0), mark) : undefined,
      runs,
      mark,
    }
  }
  const tracked = () =>
    new HttpError(
      415,
      'This Word file has tracked changes. Accept or reject every change in Word, save it and upload the final version.',
    )

  async function readInlines(
    node: XmlNode,
    base: TextStyle,
    out: Inline[],
    rels: Relations,
    state: { fields: { code: string; result: boolean; page: boolean }[] },
  ): Promise<void> {
    for (const item of elements(node)) {
      const { name } = item
      if (/^w:(ins|del|moveFrom|moveTo)$/.test(name)) throw tracked()
      if (name === 'w:r') await readRun(item, base, out, rels, state)
      else if (['w:hyperlink', 'w:smartTag', 'w:dir', 'w:bdo', 'w:customXml'].includes(name))
        await readInlines(item, base, out, rels, state)
      else if (name === 'w:sdt') await readInlines(child(item, 'w:sdtContent')!, base, out, rels, state)
      else if (name === 'w:fldSimple') {
        const kind = pageField(item.attrs['w:instr'] ?? '')
        if (kind) out.push({ kind, style: base })
        else await readInlines(item, base, out, rels, state)
      } else if (name.startsWith('m:')) throw refuse('an equation')
      else if (name === 'w:subDoc') throw refuse('a linked sub-document')
    }
  }
  function pageField(code: string): 'number' | 'total' | undefined {
    const word = code.trim().split(/\s+/)[0]?.toUpperCase()
    if (word === 'TOC')
      warnings.add('Page numbers in the table of contents come from Word. Check them against this copy.')
    return word === 'PAGE' ? 'number' : word === 'NUMPAGES' || word === 'SECTIONPAGES' ? 'total' : undefined
  }

  async function readRun(
    run: XmlNode,
    base: TextStyle,
    out: Inline[],
    rels: Relations,
    state: { fields: { code: string; result: boolean; page: boolean }[] },
  ) {
    const props = child(run, 'w:rPr')
    if (elements(props).some((n) => n.name === 'w:rPrChange')) throw tracked()
    const named = chain(value(props, 'w:rStyle')).map((s) => s.run)
    const style: TextStyle = Object.assign({}, base, ...named, runProps(props, theme))
    const visible = () => !style.hidden && state.fields.every((f) => f.result && !f.page)
    const text = (content: string) => {
      if (visible() && content) out.push({ kind: 'text', text: content, style })
    }
    for (const item of elements(run)) {
      switch (item.name) {
        case 'w:t':
          text(textOf(item).replace(/[\r\n\t]/g, ' '))
          break
        case 'w:tab':
        case 'w:ptab':
          if (visible()) out.push({ kind: 'tab', style })
          break
        case 'w:br':
          if (visible()) {
            if (item.attrs['w:type'] === 'column') throw refuse('text columns')
            out.push({ kind: item.attrs['w:type'] === 'page' ? 'page' : 'line', style })
          }
          break
        case 'w:cr':
          if (visible()) out.push({ kind: 'line', style })
          break
        case 'w:noBreakHyphen':
          text('\u2011')
          break
        case 'w:sym':
          text(symbol(item.attrs['w:font'] ?? '', parseInt(item.attrs['w:char'] ?? '', 16)))
          break
        case 'w:fldChar': {
          const type = item.attrs['w:fldCharType']
          const current = state.fields[state.fields.length - 1]
          if (type === 'begin') state.fields.push({ code: '', result: false, page: false })
          else if (type === 'separate' && current) {
            const kind = pageField(current.code)
            if (kind && !style.hidden) out.push({ kind, style })
            current.page = Boolean(kind)
            current.result = true
          } else if (type === 'end' && current) {
            const kind = current.result ? undefined : pageField(current.code)
            if (kind && !style.hidden) out.push({ kind, style })
            if (!current.result && /^\s*FORMCHECKBOX/i.test(current.code)) throw refuse('a form checkbox')
            state.fields.pop()
          }
          break
        }
        case 'w:instrText': {
          const current = state.fields[state.fields.length - 1]
          if (current) current.code += textOf(item)
          break
        }
        case 'w:drawing':
          if (visible()) out.push(await readImage(item, style, rels))
          break
        case 'w:footnoteReference':
        case 'w:endnoteReference':
          throw refuse('footnotes or endnotes')
        case 'w:pict':
        case 'w:object':
        case 'mc:AlternateContent':
          throw refuse('a text box, shape, watermark or embedded object')
        case 'w:commentReference':
          warnings.add('Comments in the Word file are not part of the signing copy.')
          break
        case 'w:delText':
          throw tracked()
      }
    }
  }

  async function readImage(node: XmlNode, style: TextStyle, rels: Relations): Promise<Inline> {
    const inline = child(node, 'wp:inline')
    const id = find(inline, 'a:blip')?.attrs['r:embed']
    const target = id && rels.get(id)?.target
    if (!inline || !target || find(inline, 'a:srcRect')?.attrs.l || !zip.has(target))
      throw refuse('a floating or cropped picture')
    const data = await zip.bytes(target)
    const type =
      data[0] === 0x89 && data[1] === 0x50 ? 'png' : data[0] === 0xff && data[1] === 0xd8 ? 'jpeg' : null
    if (!type) throw refuse('a picture that is not PNG or JPEG')
    const extent = child(inline, 'wp:extent')?.attrs
    const [width, height] = [Number(extent?.cx) / 12700, Number(extent?.cy) / 12700]
    if (!(width > 0 && height > 0 && width < 2000 && height < 2000)) throw refuse('a picture with no size')
    return { kind: 'image', data, type, width, height, style }
  }

  async function readTable(node: XmlNode, rels: Relations): Promise<Table> {
    const own = child(node, 'w:tblPr')
    const linked = chain(value(own, 'w:tblStyle') ?? defaults.table)
    const layers = [...linked.map((s) => s.table), own]
    const borders: Borders = Object.assign({}, ...layers.map((l) => readBorders(child(l, 'w:tblBorders'))))
    const margins = { top: 0, bottom: 0, left: 5.4, right: 5.4 }
    for (const layer of layers) readMargins(child(layer, 'w:tblCellMar'), margins)
    if (child(own, 'w:tblpPr'))
      warnings.add('A floating table was placed in line with the text. Check its position.')
    const grid = elements(child(node, 'w:tblGrid'), 'w:gridCol').map((c) => points(c.attrs['w:w']))
    const rows: Table['rows'] = []
    for (const row of unwrap(node, 'w:tr')) {
      const props = child(row, 'w:trPr')
      if (elements(props).some((n) => n.name === 'w:ins' || n.name === 'w:del')) throw tracked()
      if (on(child(props, 'w:hidden'))) continue
      const cells: Cell[] = []
      for (const cell of unwrap(row, 'w:tc')) {
        const tc = child(cell, 'w:tcPr')
        const merge = child(tc, 'w:vMerge')
        const cellMargins = { ...margins }
        readMargins(child(tc, 'w:tcMar'), cellMargins)
        const fill =
          child(tc, 'w:shd')?.attrs['w:fill'] ??
          linked.map((s) => child(s.cell, 'w:shd')?.attrs['w:fill']).at(-1)
        if (child(tc, 'w:textDirection')) throw refuse('rotated table text')
        const outer = tableProps
        tableProps = linked.flatMap((s) => s.paragraph)
        const blocks = await readBlocks(cell, rels)
        tableProps = outer
        if (blocks.some((b) => b.kind === 'table')) throw refuse('a table inside another table')
        cells.push({
          span: Math.max(1, Number(value(tc, 'w:gridSpan') ?? 1)),
          merge: !merge ? '' : merge.attrs['w:val'] === 'restart' ? 'start' : 'continue',
          borders: { ...borders, ...readBorders(child(tc, 'w:tcBorders')) },
          fill: fill && /^[\da-f]{6}$/i.test(fill) ? fill : '',
          align: value(tc, 'w:vAlign') ?? 'top',
          margins: cellMargins,
          blocks: blocks as Paragraph[],
        })
      }
      const height = child(props, 'w:trHeight')?.attrs
      rows.push({
        cells,
        height: points(height?.['w:val']),
        exact: height?.['w:hRule'] === 'exact',
        header: on(child(props, 'w:tblHeader')) ?? false,
        skip: Number(value(props, 'w:gridBefore') ?? 0),
      })
    }
    // Cell borders inherit the outer table edge only on the outside of the table.
    rows.forEach((row, r) =>
      row.cells.forEach((cell, c) => {
        const b = cell.borders
        const pick = (
          key: 'top' | 'bottom' | 'left' | 'right',
          edge: boolean,
          inside: 'insideH' | 'insideV',
        ) => (b[key] === borders[key] && !edge ? b[inside] : b[key])
        cell.borders = {
          top: pick('top', r === 0, 'insideH'),
          bottom: pick('bottom', r === rows.length - 1, 'insideH'),
          left: pick('left', c === 0, 'insideV'),
          right: pick('right', c === row.cells.length - 1, 'insideV'),
        }
      }),
    )
    return {
      kind: 'table',
      align: value(own, 'w:jc') ?? 'left',
      indent: points(child(own, 'w:tblInd')?.attrs['w:w']),
      grid,
      rows,
    }
  }

  async function readBlocks(
    parent: XmlNode,
    rels: Relations,
    section?: (node: XmlNode) => Promise<void>,
    into: Block[] = [],
  ) {
    for (const node of elements(parent)) {
      if (node.name === 'w:p') {
        into.push(await readParagraph(node, rels))
        const end = child(child(node, 'w:pPr'), 'w:sectPr')
        if (end) await section?.(end)
      } else if (node.name === 'w:tbl') into.push(await readTable(node, rels))
      else if (node.name === 'w:sdt') await readBlocks(child(node, 'w:sdtContent')!, rels, section, into)
      else if (node.name === 'w:customXml') await readBlocks(node, rels, section, into)
      else if (node.name === 'w:altChunk') throw refuse('an embedded document')
      else if (/^w:(ins|del|moveFrom|moveTo)$/.test(node.name)) throw tracked()
      else if (node.name.startsWith('m:')) throw refuse('an equation')
      else if (node.name === 'mc:AlternateContent')
        throw refuse('a text box, shape, watermark or embedded object')
    }
    return into
  }

  const sections: Section[] = []
  let headers: Record<string, Block[]> = {}
  let footers: Record<string, Block[]> = {}
  let blocks: Block[] = []
  async function endSection(node: XmlNode | undefined) {
    if (Number(child(node, 'w:cols')?.attrs['w:num'] ?? 1) > 1) throw refuse('text columns')
    if (child(node, 'w:sectPrChange')) throw tracked()
    if (child(node, 'w:lnNumType'))
      warnings.add('Line numbers in the margin are not part of the signing copy.')
    for (const kind of ['header', 'footer'] as const) {
      const next = { ...(kind === 'header' ? headers : footers) }
      for (const ref of elements(node, 'w:' + kind + 'Reference')) {
        const target = relations.get(ref.attrs['r:id'])?.target
        if (!target || !zip.has(target)) continue
        next[ref.attrs['w:type'] ?? 'default'] = await readBlocks(
          parseXml(await zip.bytes(target)),
          await relationsOf(zip, target),
        )
      }
      if (kind === 'header') headers = next
      else footers = next
    }
    const size = child(node, 'w:pgSz')?.attrs
    const margin = child(node, 'w:pgMar')?.attrs
    const numbers = child(node, 'w:pgNumType')?.attrs
    sections.push({
      width: points(size?.['w:w'], 612),
      height: points(size?.['w:h'], 792),
      top: Math.abs(points(margin?.['w:top'], 72)),
      bottom: Math.abs(points(margin?.['w:bottom'], 72)),
      left: points(margin?.['w:left'], 72) + points(margin?.['w:gutter']),
      right: points(margin?.['w:right'], 72),
      headerAt: points(margin?.['w:header'], 36),
      footerAt: points(margin?.['w:footer'], 36),
      continuous: value(node, 'w:type') === 'continuous',
      start: numbers?.['w:start'] === undefined ? undefined : Number(numbers['w:start']),
      format: numbers?.['w:fmt'] ?? 'decimal',
      titlePage: on(child(node, 'w:titlePg')) ?? false,
      headers,
      footers,
      blocks,
    })
    blocks = []
  }
  const body = child(root, 'w:body')
  if (!body) throw refuse('no readable text')
  // One shared array would keep growing across sections, so hand blocks over at each break.
  for (const node of elements(body)) {
    if (node.name === 'w:sectPr') continue
    await readBlocks({ name: '', attrs: {}, children: [node] }, relations, endSection, blocks)
  }
  await endSection(child(body, 'w:sectPr'))
  return {
    sections,
    evenOdd: on(child(settings, 'w:evenAndOddHeaders')) ?? false,
    tabStop: points(value(settings, 'w:defaultTabStop'), 36) || 36,
    warnings: [...warnings],
  }
}

function bullet(font: string, code: number) {
  try {
    return symbol(font, code)
  } catch {
    // Any decorative bullet reads the same as a plain one.
    return '•'
  }
}
function unwrap(node: XmlNode, name: string): XmlNode[] {
  return elements(node).flatMap((n) =>
    n.name === name ? [n] : n.name === 'w:sdt' ? unwrap(child(n, 'w:sdtContent')!, name) : [],
  )
}
function readMargins(node: XmlNode | undefined, into: Cell['margins']) {
  for (const [side, tags] of Object.entries({
    top: ['w:top'],
    bottom: ['w:bottom'],
    left: ['w:left', 'w:start'],
    right: ['w:right', 'w:end'],
  }))
    for (const tag of tags) {
      const found = child(node, tag)
      if (found) into[side as keyof Cell['margins']] = points(found.attrs['w:w'])
    }
}
function readBorders(node: XmlNode | undefined): Borders {
  const out: Borders = {}
  for (const item of elements(node)) {
    const side = { start: 'left', end: 'right' }[item.name.slice(2)] ?? item.name.slice(2)
    if (!['top', 'bottom', 'left', 'right', 'insideH', 'insideV'].includes(side)) continue
    const style = item.attrs['w:val']
    const color = item.attrs['w:color'] ?? ''
    out[side as keyof Borders] =
      !style || style === 'nil' || style === 'none'
        ? null
        : {
            width: Math.max(0.5, Number(item.attrs['w:sz'] ?? 4) / 8),
            color: /^[\da-f]{6}$/i.test(color) ? color : '000000',
          }
  }
  return out
}
type Relations = Map<string, { target: string; type: string }>
async function relationsOf(zip: Zip, part: string): Promise<Relations> {
  const at = part.lastIndexOf('/') + 1
  const path = part.slice(0, at) + '_rels/' + part.slice(at) + '.rels'
  const out: Relations = new Map()
  if (!zip.has(path)) return out
  for (const node of elements(parseXml(await zip.bytes(path)), 'Relationship')) {
    if (node.attrs.TargetMode === 'External') continue
    const target = new URL(node.attrs.Target, 'http://part/' + part.slice(0, at)).pathname.slice(1)
    out.set(node.attrs.Id, { target: decodeURIComponent(target), type: node.attrs.Type })
  }
  return out
}
async function mainPart(zip: Zip) {
  if (zip.has('_rels/.rels'))
    for (const node of elements(parseXml(await zip.bytes('_rels/.rels')), 'Relationship'))
      if (node.attrs.Type.endsWith('/officeDocument')) return node.attrs.Target.replace(/^\//, '')
  throw refuse('no readable text')
}
