import { PDFDocument, rgb, type PDFImage, type PDFPage } from 'pdf-lib'
import { HttpError } from './http'
import { Fonts, type FontLoader, type Piece } from './pdf-fonts'
import {
  formatNumber,
  readWord,
  type Block,
  type Border,
  type Cell,
  type Inline,
  type Paragraph,
  type Section,
  type Table,
  type TextStyle,
} from './docx'

// Lays a Word document out on fixed pages. Page breaks can differ from Word, so the sender
// always reviews this exact PDF before it goes to anyone.
interface PageInfo {
  number: string
  total: string
}
type Draw = (page: PDFPage, x: number, top: number, info: PageInfo) => void
interface Line {
  height: number
  draw: Draw
  breakAfter?: boolean
}
interface Laid {
  lines: Line[]
}
const maxPages = 200
export const colorOf = (hex: string) => {
  const n = parseInt(hex, 16)
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255)
}
const highlights: Record<string, string> = {
  yellow: 'ffff00',
  green: '00ff00',
  cyan: '00ffff',
  magenta: 'ff00ff',
  blue: '8080ff',
  red: 'ff8080',
  darkBlue: 'a0a0d0',
  darkCyan: '80c0c0',
  darkGreen: '80c080',
  darkMagenta: 'c080c0',
  darkRed: 'd08080',
  darkYellow: 'c0c080',
  darkGray: 'b0b0b0',
  lightGray: 'd3d3d3',
  black: 'c0c0c0',
  white: 'ffffff',
}
export const faceName = (s: Pick<TextStyle, 'family' | 'bold' | 'italic'>) =>
  s.family + '-' + (s.bold ? (s.italic ? 'bold-italic' : 'bold') : s.italic ? 'italic' : 'regular')
const pale = (hex: string) => {
  const n = parseInt(hex, 16)
  return ((n >> 16) & 255) * 0.3 + ((n >> 8) & 255) * 0.59 + (n & 255) * 0.11 > 225
}

type Atom = {
  kind: 'text' | 'space' | 'tab' | 'line' | 'page' | 'image' | 'field'
  style: TextStyle
  pieces: Piece[]
  size: number
  width: number
  breakAfter?: boolean
  image?: PDFImage
  height?: number
  field?: 'number' | 'total'
  leader?: string
}

export async function wordToPdf(file: Uint8Array, load: FontLoader, title: string) {
  const word = await readWord(file)
  const doc = await PDFDocument.create()
  doc.setTitle(title)
  doc.setProducer('Execution Managment')
  doc.setCreator('Execution Managment')
  const fonts = new Fonts(doc, load)
  const images = new Map<Uint8Array, PDFImage>()

  async function prepare(blocks: Block[]) {
    for (const block of blocks) {
      if (block.kind === 'table') {
        for (const row of block.rows) for (const cell of row.cells) await prepare(cell.blocks)
        continue
      }
      await fonts.use(faceName(block.mark), ...block.runs.map((r) => faceName(r.style)))
      if (block.label) await fonts.use(faceName(block.label.style))
      for (const run of block.runs) {
        if (run.kind !== 'image') continue
        if (run.type === 'png') {
          const view = new DataView(run.data.buffer, run.data.byteOffset)
          if (view.getUint32(16) * view.getUint32(20) > 25_000_000)
            throw new HttpError(
              413,
              'A picture in this Word file is too large. Compress pictures in Word or use a PDF.',
            )
        }
        images.set(run.data, run.type === 'png' ? await doc.embedPng(run.data) : await doc.embedJpg(run.data))
      }
    }
  }
  await fonts.use('symbols', 'sans-regular')
  for (const s of word.sections) {
    await prepare(s.blocks)
    for (const set of [s.headers, s.footers]) for (const blocks of Object.values(set)) await prepare(blocks)
  }

  function textAtoms(text: string, style: TextStyle, out: Atom[]) {
    const scale = style.vertical ? 0.65 : 1
    const add = (part: string, size: number) => {
      // Break after ordinary spaces and hyphens only. Non-breaking spaces stay inside a word.
      for (const [chunk] of part.matchAll(/ |[^ \-–—]*[\-–—]+|[^ \-–—]+/g)) {
        const pieces = fonts.shape(chunk, faceName(style), size)
        out.push({
          kind: chunk === ' ' ? 'space' : 'text',
          style,
          pieces,
          size,
          width: pieces.reduce((n, p) => n + p.width, 0),
          breakAfter: /[\-–—]$/.test(chunk),
        })
      }
    }
    if (style.caps) add(text.toUpperCase(), style.size * scale)
    else if (style.smallCaps)
      for (const [part] of text.matchAll(/[\p{Ll}]+|[^\p{Ll}]+/gu))
        add(part.toUpperCase(), style.size * scale * (/\p{Ll}/u.test(part) ? 0.8 : 1))
    else add(text, style.size * scale)
  }
  const strut = (style: TextStyle) => {
    const face = fonts.face(faceName(style))
    return { up: (face.ascent + face.gap / 2) * style.size, down: (face.descent + face.gap / 2) * style.size }
  }

  function layParagraph(p: Paragraph, width: number, info: PageInfo, dark = false): Laid {
    const atoms: Atom[] = []
    const simple = (kind: Atom['kind'], style: TextStyle): Atom => ({
      kind,
      style,
      pieces: [],
      size: style.size,
      width: 0,
    })
    if (p.label) {
      textAtoms(p.label.text, p.label.style, atoms)
      if (p.label.suffix === 'tab') atoms.push(simple('tab', { ...p.label.style, underline: false }))
      else if (p.label.suffix === 'space') textAtoms(' ', { ...p.label.style, underline: false }, atoms)
    }
    for (const run of p.runs as Inline[]) {
      if (run.kind === 'text') textAtoms(run.text, run.style, atoms)
      else if (run.kind === 'image') {
        const scale = Math.min(1, (width - p.left - p.right) / run.width)
        atoms.push({
          ...simple('image', run.style),
          image: images.get(run.data),
          width: run.width * scale,
          height: run.height * scale,
          breakAfter: true,
        })
      } else if (run.kind === 'number' || run.kind === 'total') {
        const pieces = fonts.shape(info[run.kind], faceName(run.style), run.style.size)
        atoms.push({
          ...simple('field', run.style),
          pieces,
          field: run.kind,
          width: pieces.reduce((n, q) => n + q.width, 0),
        })
      } else atoms.push(simple(run.kind, run.style))
    }

    const lines: Line[] = []
    const limit = Math.max(width - p.right, p.left + 12)
    let row: { atom: Atom; x: number }[] = []
    let start = p.left + p.first
    let x = start
    // A right, center or decimal tab moves once the text after it is known.
    let open: { index: number; from: number; at: number; align: string } | undefined
    const settle = () => {
      if (!open) return
      const { index, from, at, align } = open
      open = undefined
      const text = row.slice(index + 1)
      const used = x - from
      let lead = used
      if (align === 'center') lead = used / 2
      if (align === 'decimal') {
        lead = 0
        for (const { atom } of text) {
          const dot = atom.pieces[0]?.text.indexOf('.') ?? -1
          if (dot >= 0) {
            lead += fonts
              .shape(atom.pieces[0].text.slice(0, dot), faceName(atom.style), atom.size)
              .reduce((n, q) => n + q.width, 0)
            break
          }
          lead += atom.width
        }
      }
      const shift = Math.max(0, Math.min(at - lead, limit - used) - from)
      row[index].atom = { ...row[index].atom, width: shift }
      for (const item of text) item.x += shift
      x += shift
    }
    function flush(last: boolean, pageBreak = false) {
      settle()
      let end = row.length
      while (end && row[end - 1].atom.kind === 'space' && !row[end - 1].atom.style.underline) end--
      const items = row.slice(0, end)
      const used = items.length ? items[items.length - 1].x + items[items.length - 1].atom.width : start
      let shift = 0
      if (p.align === 'center') shift = (limit - used) / 2
      if (p.align === 'right') shift = limit - used
      if (p.align === 'justify' && !last) {
        const from = items.findLastIndex((i) => i.atom.kind === 'tab') + 1
        const spaces = items.slice(from).filter((i) => i.atom.kind === 'space').length
        const extra = spaces ? (limit - used) / spaces : 0
        let moved = 0
        for (const item of items.slice(from)) {
          item.x += moved
          if (item.atom.kind === 'space') {
            item.atom = { ...item.atom, width: item.atom.width + extra }
            moved += extra
          }
        }
      }
      shift = Math.max(0, shift)
      let up = 0
      let down = 0
      for (const { atom } of items) {
        const s = strut(atom.style)
        up = Math.max(up, atom.image ? atom.height! : s.up)
        down = Math.max(down, s.down)
      }
      if (!items.length) ({ up, down } = strut(p.mark))
      let height = up + down
      if (p.lineRule === 'auto') {
        const extra = items.some((i) => i.atom.image) ? 0 : height * (p.line - 1)
        height += extra
        up += extra
      } else if (p.lineRule === 'exact') {
        up += (p.line - height) * 0.8
        height = p.line
      } else if (p.line > height) {
        up += p.line - height
        height = p.line
      }
      lines.push({ height, draw: lineDraw(items, shift, up, dark), breakAfter: pageBreak })
      row = []
      start = x = p.left
    }
    const place = (atom: Atom) => {
      row.push({ atom, x })
      x += atom.width
    }
    let index = 0
    while (index < atoms.length) {
      const atom = atoms[index]
      if (atom.kind === 'line' || atom.kind === 'page') {
        flush(true, atom.kind === 'page')
        index++
        // Nothing after a page break means the next paragraph simply starts the new page.
        if (atom.kind === 'page' && index === atoms.length) return { lines }
        continue
      }
      if (atom.kind === 'space') {
        place(atom)
        index++
        continue
      }
      if (atom.kind === 'tab') {
        settle()
        const stops = [...p.tabs]
        if (p.first < 0) stops.push({ at: p.left, align: 'left', leader: 'none' })
        let stop = stops.sort((a, b) => a.at - b.at).find((t) => t.at > x + 0.1)
        if (!stop) {
          const at = (Math.floor(x / word.tabStop + 0.001) + 1) * word.tabStop
          stop = { at, align: 'left', leader: 'none' }
        }
        if (stop.at > limit + 1 && row.some((i) => i.atom.kind !== 'space') && !p.tabs.includes(stop)) {
          flush(false)
          index++
          continue
        }
        const at = Math.min(stop.at, Math.max(limit, x))
        if (stop.align === 'left' || stop.align === 'num' || stop.align === 'bar' || stop.align === 'start')
          place({ ...atom, width: at - x, leader: stop.leader })
        else {
          place({ ...atom, leader: stop.leader })
          open = { index: row.length - 1, from: x, at, align: stop.align === 'end' ? 'right' : stop.align }
        }
        index++
        continue
      }
      // Adjacent runs without a space form one word even when their formatting differs.
      let next = index
      let wide = 0
      do {
        wide += atoms[next].width
        next++
      } while (
        !atoms[next - 1].breakAfter &&
        next < atoms.length &&
        ['text', 'field', 'image'].includes(atoms[next].kind)
      )
      if (x + wide > limit + 0.01 && row.some((i) => i.atom.kind !== 'space')) {
        flush(false)
        continue
      }
      for (const part of atoms.slice(index, next)) {
        if (part.kind !== 'text' || x + part.width <= limit + 0.01) {
          place(part)
          continue
        }
        // A word wider than the line, such as a long web address or a signature rule.
        for (const char of part.pieces.map((q) => q.text).join('')) {
          const pieces = fonts.shape(char, faceName(part.style), part.size)
          const size = pieces.reduce((n, q) => n + q.width, 0)
          if (x + size > limit + 0.01 && row.length) flush(false)
          place({ ...part, pieces, width: size })
        }
      }
      index = next
    }
    if (row.length || !lines.length || atoms[atoms.length - 1]?.kind === 'line') flush(true)
    return { lines }
  }

  function lineDraw(items: { atom: Atom; x: number }[], shift: number, up: number, dark: boolean): Draw {
    return (page, left, top, info) => {
      const base = page.getHeight() - top - up
      for (const { atom, x: offset } of items) {
        const { style } = atom
        const x = left + offset + shift
        const color = colorOf(!dark && pale(style.color) ? '000000' : style.color)
        if (style.highlight && atom.kind !== 'image') {
          const s = strut(style)
          page.drawRectangle({
            x,
            y: base - s.down,
            width: atom.width,
            height: s.up + s.down,
            color: colorOf(highlights[style.highlight] ?? 'ffff00'),
          })
        }
        if (atom.image) page.drawImage(atom.image, { x, y: base, width: atom.width, height: atom.height })
        const raise =
          style.vertical === 'superscript'
            ? style.size * 0.35
            : style.vertical === 'subscript'
              ? -style.size * 0.12
              : 0
        if (atom.kind === 'text' || atom.kind === 'field') {
          let at = x
          const pieces = atom.field ? fonts.shape(info[atom.field], faceName(style), atom.size) : atom.pieces
          for (const piece of pieces) {
            page.drawText(piece.text, {
              x: at,
              y: base + raise,
              size: atom.size,
              font: piece.face.embedded,
              color,
            })
            at += piece.width
          }
        }
        const rule = (y: number) =>
          page.drawLine({
            start: { x, y },
            end: { x: x + atom.width, y },
            thickness: Math.max(0.5, style.size / 20),
            color,
          })
        if (atom.leader && atom.leader !== 'none' && atom.width > 2) {
          if (atom.leader === 'underscore' || atom.leader === 'heavy') rule(base - 1)
          else {
            const mark = atom.leader === 'hyphen' ? '-' : '.'
            const [piece] = fonts.shape(mark, faceName(style), style.size)
            const count = Math.floor((atom.width - 2) / piece.width)
            if (count > 0)
              page.drawText(mark.repeat(count), {
                x: x + atom.width - count * piece.width,
                y: base,
                size: style.size,
                font: piece.face.embedded,
                color,
              })
          }
        }
        if (style.underline && atom.kind !== 'image') rule(base - style.size * 0.11)
        if (style.strike && atom.kind !== 'image') rule(base + style.size * 0.27)
      }
    }
  }

  type Placed = { draw: Draw; x: number; top: number }
  type Sheet = { section: Section; items: Placed[]; label: string; first: boolean; even: boolean }
  const sheets: Sheet[] = []
  const estimate: PageInfo = { number: '1', total: '1' }
  const cache = new WeakMap<Paragraph, { width: number; laid: Laid }>()
  function laid(p: Paragraph, width: number) {
    const hit = cache.get(p)
    if (hit?.width === width) return hit.laid
    const result = layParagraph(p, width, estimate)
    cache.set(p, { width, laid: result })
    return result
  }
  const rule =
    (x1: number, y1: number, x2: number, y2: number, border: Border): Draw =>
    (page, x, top) => {
      const h = page.getHeight()
      page.drawLine({
        start: { x: x + x1, y: h - top - y1 },
        end: { x: x + x2, y: h - top - y2 },
        thickness: border.width,
        color: colorOf(border.color),
      })
    }

  const rowGroup = (table: Table, from: number) => {
    let to = from + 1
    while (to < table.rows.length && table.rows[to].cells.some((c) => c.merge === 'continue')) to++
    return to
  }
  interface Strip {
    height: number
    draw?: Draw
    x: number
  }
  function cellStrips(cell: Cell, width: number, info?: PageInfo): Strip[] {
    const strips: Strip[] = []
    const inner = width - cell.margins.left - cell.margins.right
    const dark = Boolean(cell.fill) && !pale(cell.fill)
    cell.blocks.forEach((p, i) => {
      const before = cell.blocks[i - 1]
      const close = (a?: Paragraph, b?: Paragraph) =>
        Boolean(a && b && a.contextual && a.styleId === b.styleId)
      const lead = Math.max(0, p.before - (before?.after ?? 0))
      if (lead && !close(p, before)) strips.push({ height: lead, x: 0 })
      for (const line of layParagraph(p, inner, info ?? estimate, dark).lines)
        strips.push({ ...line, x: cell.margins.left })
      if (p.after && !close(p, cell.blocks[i + 1])) strips.push({ height: p.after, x: 0 })
    })
    return strips
  }
  const total = (strips: { height: number }[]) => strips.reduce((n, s) => n + s.height, 0)

  function layTable(table: Table, width: number, info?: PageInfo) {
    const columns = Math.max(...table.rows.map((r) => r.skip + r.cells.reduce((n, c) => n + c.span, 0)), 1)
    const grid = Array.from({ length: columns }, (_, i) => table.grid[i] || 0)
    const known = grid.reduce((n, w) => n + w, 0)
    if (grid.some((w) => !w)) {
      const missing = grid.filter((w) => !w).length
      grid.forEach((w, i) => {
        if (!w) grid[i] = Math.max(20, (width - known) / missing)
      })
    }
    const sum = grid.reduce((n, w) => n + w, 0)
    const scale = sum > width + 12 ? width / sum : 1
    const edges = [0]
    for (const w of grid) edges.push(edges[edges.length - 1] + w * scale)
    const wide = edges[columns]
    const left =
      table.align === 'center'
        ? (width - wide) / 2
        : table.align === 'right' || table.align === 'end'
          ? width - wide
          : table.indent
    const rows = table.rows.map((row) => {
      let column = row.skip
      const cells = row.cells.map((cell) => {
        const x = edges[Math.min(column, columns)]
        const at = column
        column += cell.span
        const w = edges[Math.min(column, columns)] - x
        return { cell, x, w, column: at, strips: cell.merge === 'continue' ? [] : cellStrips(cell, w, info) }
      })
      const need = Math.max(
        0,
        ...cells
          .filter((c) => !c.cell.merge)
          .map((c) => total(c.strips) + c.cell.margins.top + c.cell.margins.bottom),
      )
      if (row.exact && need > row.height + 1)
        throw new HttpError(
          415,
          'A fixed-height table row hides some of its text. Set the row height to “At least” in Word, or use a PDF.',
        )
      return { row, cells, height: Math.max(need, row.height, 4) }
    })
    // A merged cell stretches its last row when its text needs more room.
    rows.forEach((r, i) => {
      for (const c of r.cells) {
        if (c.cell.merge !== 'start') continue
        let last = i
        while (rows[last + 1]?.cells.some((d) => d.column === c.column && d.cell.merge === 'continue')) last++
        const need = total(c.strips) + c.cell.margins.top + c.cell.margins.bottom
        const have = total(rows.slice(i, last + 1))
        if (need > have) rows[last].height += need - have
      }
    })
    return { rows, left }
  }
  type LaidTable = ReturnType<typeof layTable>
  function drawRow(t: LaidTable, i: number, slice?: { strips: Strip[][]; height: number }): Draw[] {
    const { cells, height: full } = t.rows[i]
    const height = slice?.height ?? full
    return cells.flatMap(({ cell, x, w, column, strips }, c) => {
      const draws: Draw[] = []
      const below = t.rows[i + 1]?.cells.some((d) => d.column === column && d.cell.merge === 'continue')
      if (cell.fill)
        draws.push((page, left, top) =>
          page.drawRectangle({
            x: left + t.left + x,
            y: page.getHeight() - top - height,
            width: w,
            height,
            color: colorOf(cell.fill),
          }),
        )
      let y = cell.margins.top
      const content = slice ? slice.strips[c] : strips
      if (!slice && !cell.merge) {
        const free = height - total(content) - cell.margins.top - cell.margins.bottom
        if (cell.align === 'center') y += free / 2
        if (cell.align === 'bottom') y += free
      }
      for (const strip of content) {
        const at = y
        if (strip.draw) {
          const { draw } = strip
          draws.push((page, left, top, info) => draw(page, left + t.left + x + strip.x, top + at, info))
        }
        y += strip.height
      }
      const b = cell.borders
      const side = (border: Border | null | undefined, x1: number, y1: number, x2: number, y2: number) => {
        if (border) draws.push(rule(t.left + x + x1, y1, t.left + x + x2, y2, border))
      }
      if (cell.merge !== 'continue') side(b.top, 0, 0, w, 0)
      if (!below) side(b.bottom, 0, height, w, height)
      side(b.left, 0, 0, 0, height)
      side(b.right, w, 0, w, height)
      return draws
    })
  }

  // Headers, footers and measuring use the same stacking rules as the page body.
  function stack(blocks: Block[], width: number, info: PageInfo) {
    const items: { draw: Draw; at: number }[] = []
    let y = 0
    for (const block of blocks) {
      if (block.kind === 'table') {
        const t = layTable(block, width, info)
        t.rows.forEach((r, i) => {
          for (const draw of drawRow(t, i)) items.push({ draw, at: y })
          y += r.height
        })
        continue
      }
      const before = blocks[blocks.indexOf(block) - 1]
      y += before?.kind === 'paragraph' ? Math.max(0, block.before - before.after) : block.before
      const from = y
      for (const line of layParagraph(block, width, info).lines) {
        items.push({ draw: line.draw, at: y })
        y += line.height
      }
      for (const draw of paragraphBorders(block, width, y - from)) items.push({ draw, at: from })
      y += block.after
    }
    return { items, height: y }
  }
  function paragraphBorders(p: Paragraph, width: number, height: number): Draw[] {
    const { top, bottom, left, right } = p.borders
    const x1 = p.left + Math.min(0, p.first)
    const x2 = width - p.right
    return [
      top && rule(x1, -1, x2, -1, top),
      bottom && rule(x1, height + 1, x2, height + 1, bottom),
      left && rule(x1 - 4, 0, x1 - 4, height, left),
      right && rule(x2 + 4, 0, x2 + 4, height, right),
    ].filter((d): d is Draw => Boolean(d))
  }
  const variant = (sheet: Sheet) =>
    sheet.first && sheet.section.titlePage ? 'first' : word.evenOdd && sheet.even ? 'even' : 'default'

  let counter = 0
  let sheet!: Sheet
  let y = 0
  let bottom = 0
  let topOfPage = 0
  let fresh = true
  function newPage(section: Section, first: boolean) {
    if (sheets.length >= maxPages) throw new HttpError(413, 'Documents can have up to 200 pages.')
    counter = first && section.start !== undefined ? section.start : counter + 1
    sheet = {
      section,
      items: [],
      label: formatNumber(
        counter,
        /^(decimal|(lower|upper)(Letter|Roman))$/.test(section.format) ? section.format : 'decimal',
      ),
      first,
      even: counter % 2 === 0,
    }
    sheets.push(sheet)
    const width = section.width - section.left - section.right
    if (width < 72)
      throw new HttpError(415, 'The page margins leave no room for text. Use a PDF for this document.')
    const kind = variant(sheet)
    const head = stack(section.headers[kind] ?? [], width, estimate).height
    const foot = stack(section.footers[kind] ?? [], width, estimate).height
    y = topOfPage = Math.max(section.top, head ? section.headerAt + head : 0)
    bottom = section.height - Math.max(section.bottom, foot ? section.footerAt + foot : 0)
    if (bottom - y < 72)
      throw new HttpError(415, 'The header and footer leave no room for text. Use a PDF for this document.')
    fresh = true
  }
  const put = (draw: Draw, x: number, top: number) => sheet.items.push({ draw, x, top })

  function flow(section: Section) {
    const width = section.width - section.left - section.right
    const { blocks } = section
    const next = () => newPage(section, false)
    blocks.forEach((block, at) => {
      if (block.kind === 'table') return flowTable(block, section, width, next)
      const p = block
      const { lines } = laid(p, width)
      if (p.pageBreak && !fresh) next()
      const previous = blocks[at - 1]
      const same = (other?: Block) =>
        p.contextual && other?.kind === 'paragraph' && other.styleId === p.styleId
      // Word uses the larger of the two gaps between paragraphs, not their sum.
      const gap = previous?.kind === 'paragraph' && !same(previous) ? previous.after : 0
      if (!fresh && !same(previous)) y += Math.max(0, p.before - gap)
      else if (sheets.length === 1 && at === 0) y += p.before
      if (p.keepNext && !fresh) {
        // Keep a heading with the first lines of what follows it.
        let need = total(lines)
        for (let i = at + 1; i < blocks.length; i++) {
          const follow = blocks[i]
          if (follow.kind === 'table') {
            need += layTable(follow, width).rows[0]?.height ?? 0
            break
          }
          const l = laid(follow, width).lines
          need +=
            Math.max(
              blocks[i - 1].kind === 'paragraph' ? (blocks[i - 1] as Paragraph).after : 0,
              follow.before,
            ) + (follow.keepNext ? total(l) : total(l.slice(0, 2)))
          if (!follow.keepNext) break
        }
        if (y + need > bottom && need < bottom - topOfPage) next()
      }
      let from = 0
      while (from < lines.length) {
        let used = 0
        let count = 0
        while (from + count < lines.length && y + used + lines[from + count].height <= bottom + 0.5) {
          used += lines[from + count].height
          count++
          if (lines[from + count - 1].breakAfter) break
        }
        const forced = count > 0 && lines[from + count - 1].breakAfter
        const left = lines.length - from - count
        if (!forced && left > 0 && !fresh) {
          if (p.keepLines) count = 0
          else if (left === 1 && count > 1) count--
          if (count === 1 && from === 0 && lines.length > 1) count = 0
        }
        if (!count) {
          if (fresh) count = 1
          else {
            next()
            continue
          }
        }
        const top = y
        for (const line of lines.slice(from, from + count)) {
          put(line.draw, section.left, y)
          y += line.height
        }
        for (const draw of paragraphBorders(p, width, y - top)) put(draw, section.left, top)
        fresh = false
        from += count
        if (forced || from < lines.length) next()
      }
      if (!fresh && !same(blocks[at + 1])) y += p.after
    })
  }

  function flowTable(table: Table, section: Section, width: number, next: () => void) {
    const t = layTable(table, width)
    let heads = 0
    while (table.rows[heads]?.header) heads++
    if (heads === table.rows.length) heads = 0
    const drawAt = (i: number, slice?: Parameters<typeof drawRow>[2]) => {
      for (const draw of drawRow(t, i, slice)) put(draw, section.left, y)
      y += slice?.height ?? t.rows[i].height
      fresh = false
    }
    const turn = (row: number) => {
      next()
      if (row >= heads && total(t.rows.slice(0, heads)) < (bottom - topOfPage) / 2)
        for (let h = 0; h < heads; h++) drawAt(h)
    }
    for (let i = 0; i < t.rows.length;) {
      const to = rowGroup(table, i)
      const need = total(t.rows.slice(i, to))
      if (y + need > bottom + 0.5 && !fresh && need <= bottom - topOfPage) turn(i)
      if (y + need <= bottom + 0.5) {
        for (; i < to; i++) drawAt(i)
        continue
      }
      if (to - i > 1)
        throw new HttpError(415, 'A merged table cell is longer than a page. Use a PDF for this document.')
      // A row longer than a page continues line by line on the next one.
      const rest = t.rows[i].cells.map((c) => [...c.strips])
      while (rest.some((r) => r.length)) {
        const room =
          bottom - y - Math.max(...t.rows[i].cells.map((c) => c.cell.margins.top + c.cell.margins.bottom))
        const strips = rest.map((r) => {
          const taken: Strip[] = []
          let used = 0
          while (r.length && (used + r[0].height <= room || (fresh && !taken.length))) {
            used += r[0].height
            taken.push(r.shift()!)
          }
          return taken
        })
        if (strips.some((s) => s.length))
          drawAt(i, {
            strips,
            height: Math.max(
              ...strips.map(
                (s, c) =>
                  total(s) + t.rows[i].cells[c].cell.margins.top + t.rows[i].cells[c].cell.margins.bottom,
              ),
            ),
          })
        if (rest.some((r) => r.length)) turn(i)
      }
      i++
    }
  }

  word.sections.forEach((section, i) => {
    const before = word.sections[i - 1]
    if (!before || !section.continuous || before.width !== section.width || before.height !== section.height)
      newPage(section, true)
    flow(section)
  })
  if (!sheets.some((s) => s.items.length)) throw new HttpError(415, 'This Word file is empty.')
  for (const s of sheets) {
    const { section } = s
    const page = doc.addPage([section.width, section.height])
    const info = { number: s.label, total: String(sheets.length) }
    const width = section.width - section.left - section.right
    const kind = variant(s)
    const head = stack(section.headers[kind] ?? [], width, info)
    for (const item of head.items) item.draw(page, section.left, section.headerAt + item.at, info)
    const foot = stack(section.footers[kind] ?? [], width, info)
    const from = section.height - section.footerAt - foot.height
    // Body before footer, the order a screen reader follows.
    for (const item of s.items) item.draw(page, item.x, item.top, info)
    for (const item of foot.items) item.draw(page, section.left, from + item.at, info)
  }
  return { bytes: await doc.save(), warnings: word.warnings }
}
