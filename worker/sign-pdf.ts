import {
  concatTransformationMatrix,
  LineCapStyle,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFSignature,
  popGraphicsState,
  pushGraphicsState,
  type PDFPage,
} from 'pdf-lib'
import { eventLabel, markPath, type FilledField, type PageSize, type SignEvent } from '../src/signing'
import { colorOf } from './docx-pdf'
import { HttpError } from './http'
import { Fonts, type FontLoader } from './pdf-fonts'

const ink = colorOf('16264f')
const unreadable = () =>
  new HttpError(415, 'This PDF cannot be read. Open it, choose Print and Save as PDF, then upload that copy.')

// The page as readers show it, after cropping and rotation.
function view(page: PDFPage) {
  const media = page.getMediaBox()
  const crop = page.getCropBox()
  const x = Math.max(media.x, crop.x)
  const y = Math.max(media.y, crop.y)
  const w = Math.min(media.x + media.width, crop.x + crop.width) - x
  const h = Math.min(media.y + media.height, crop.y + crop.height) - y
  const turn = ((page.getRotation().angle % 360) + 360) % 360
  const matrix: Record<number, [number, number, number, number, number, number]> = {
    0: [1, 0, 0, 1, x, y],
    90: [0, 1, -1, 0, x + w, y],
    180: [-1, 0, 0, -1, x + w, y + h],
    270: [0, -1, 1, 0, x, y + h],
  }
  return { w: turn % 180 ? h : w, h: turn % 180 ? w : h, matrix: matrix[turn] ?? matrix[0] }
}

export async function freezePdf(input: Uint8Array): Promise<{ bytes: Uint8Array; pages: PageSize[] }> {
  if (!new TextDecoder('latin1').decode(input.subarray(0, 1024)).includes('%PDF-')) throw unreadable()
  let doc: PDFDocument
  try {
    doc = await PDFDocument.load(input, { updateMetadata: false })
  } catch (error) {
    if (error instanceof Error && /encrypted/i.test(error.message))
      throw new HttpError(415, 'This PDF is locked with a password or restrictions. Upload an unlocked copy.')
    throw unreadable()
  }
  let bytes = input
  try {
    const form = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict)
    if (form?.has(PDFName.of('XFA')))
      throw new HttpError(415, 'This PDF is an interactive form. Print it to PDF, then upload that copy.')
    const fields = form ? doc.getForm().getFields() : []
    if (fields.some((f) => f instanceof PDFSignature && f.acroField.dict.has(PDFName.of('V'))))
      throw new HttpError(415, 'This PDF already has a digital signature, which a new signature would break.')
    if (fields.length) {
      // Form answers become plain page content, so nobody can change them after sending.
      doc.getForm().flatten()
      bytes = await doc.save()
      doc = await PDFDocument.load(bytes, { updateMetadata: false })
    }
    const pages = doc.getPages().map((page) => {
      const { w, h } = view(page)
      return { w: Math.round(w * 100) / 100, h: Math.round(h * 100) / 100 }
    })
    if (!pages.length || pages.some((p) => !(p.w >= 72 && p.h >= 72))) throw unreadable()
    if (pages.length > 200) throw new HttpError(413, 'Documents can have up to 200 pages.')
    return { bytes, pages }
  } catch (error) {
    throw error instanceof HttpError ? error : unreadable()
  }
}

export async function checkText(load: FontLoader, name: string, title: string, typed: string) {
  const fonts = new Fonts(await PDFDocument.create(), load)
  await fonts.use('symbols', 'sans-regular', 'script')
  try {
    fonts.shape(name + title, 'sans-regular', 10)
  } catch {
    throw new HttpError(400, 'Enter your name and title in Latin, Greek or Cyrillic letters.')
  }
  try {
    fonts.shape(typed, 'script', 10)
  } catch {
    throw new HttpError(
      400,
      'Some letters are not available as a typed signature. Draw your signature instead.',
    )
  }
}

export interface Certificate {
  id: string
  title: string
  company: string
  sender: string
  sourceName: string
  sourceHash: string
  hash: string
  pageCount: number
  sentAt: number
  completedAt: number
  signers: { name: string; signedName: string; signedTitle: string; email: string; events: SignEvent[] }[]
  events: (SignEvent & { who: string })[]
}
export const stamp = (at: number) => new Date(at).toISOString().replace('T', ' ').slice(0, 19) + ' UTC'

export async function completePdf(
  frozen: Uint8Array,
  filled: FilledField[],
  certificate: Certificate,
  load: FontLoader,
) {
  const doc = await PDFDocument.load(frozen, { updateMetadata: false })
  const fonts = new Fonts(doc, load)
  await fonts.use('symbols', 'sans-regular', 'sans-bold', 'script')
  const pages = doc.getPages()
  for (const field of filled) {
    const page = pages[field.page]
    const { w: width, h: height, matrix } = view(page)
    const box = {
      x: field.x * width,
      y: height - (field.y + field.h) * height,
      w: field.w * width,
      h: field.h * height,
    }
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...matrix))
    if (field.mark?.kind === 'drawn') {
      const { path, pen } = markPath(field.mark.strokes, box.w, box.h)
      page.drawSvgPath(path, {
        x: box.x,
        y: box.y + box.h,
        borderColor: ink,
        borderWidth: pen,
        borderLineCap: LineCapStyle.Round,
      })
    } else {
      const typed = field.mark?.kind === 'typed'
      const text = typed ? (field.mark as { text: string }).text : (field.text ?? '')
      const face = typed ? 'script' : 'sans-regular'
      let size = typed ? Math.min(box.h * 0.72, 40) : Math.min(box.h * 0.68, 11)
      const wide = fonts.shape(text, face, size).reduce((n, p) => n + p.width, 0)
      if (wide > box.w - 4) size *= (box.w - 4) / wide
      let x = box.x + 2
      for (const piece of fonts.shape(text, face, size)) {
        page.drawText(piece.text, {
          x,
          y: box.y + Math.max(box.h * 0.26, 2),
          size,
          font: piece.face.embedded,
          color: ink,
        })
        x += piece.width
      }
    }
    page.pushOperators(popGraphicsState())
  }
  addCertificate(doc, fonts, certificate)
  doc.setTitle(certificate.title)
  doc.setSubject('Signed copy ' + certificate.id)
  doc.setProducer('Execution Managment')
  doc.setModificationDate(new Date(certificate.completedAt))
  return doc.save()
}

function addCertificate(doc: PDFDocument, fonts: Fonts, c: Certificate) {
  const [width, height, margin] = [612, 792, 54]
  const dark = colorOf('222222')
  const quiet = colorOf('666666')
  let page = doc.addPage([width, height])
  let y = height - margin
  const room = (need: number) => {
    if (y - need > margin) return
    page = doc.addPage([width, height])
    y = height - margin
  }
  function text(
    value: string,
    options: { size?: number; bold?: boolean; color?: typeof dark; indent?: number } = {},
  ) {
    const { size = 9, bold = false, color = dark, indent = 0 } = options
    const face = bold ? 'sans-bold' : 'sans-regular'
    const limit = width - margin * 2 - indent
    const measure = (s: string) => fonts.shape(s, face, size).reduce((n, p) => n + p.width, 0)
    let line = ''
    const lines: string[] = []
    for (const word of value.split(' ')) {
      let rest = word
      if (line && measure(line + ' ' + rest) > limit) {
        lines.push(line)
        line = ''
      }
      while (measure(rest) > limit) {
        let cut = rest.length - 1
        while (cut > 1 && measure(rest.slice(0, cut)) > limit) cut--
        lines.push(rest.slice(0, cut))
        rest = rest.slice(cut)
      }
      line = line ? line + ' ' + rest : rest
    }
    lines.push(line)
    for (const l of lines) {
      room(size * 1.5)
      y -= size * 1.35
      let x = margin + indent
      for (const piece of fonts.shape(l, face, size)) {
        page.drawText(piece.text, { x, y, size, font: piece.face.embedded, color })
        x += piece.width
      }
    }
  }
  const gap = (n: number) => (y -= n)
  const rule = () => {
    gap(8)
    page.drawLine({
      start: { x: margin, y },
      end: { x: width - margin, y },
      thickness: 0.6,
      color: colorOf('cccccc'),
    })
    gap(4)
  }
  text('Signature record', { size: 18, bold: true })
  gap(4)
  text(c.title, { size: 11, bold: true })
  text(`Sent by ${c.sender} for ${c.company}`, { color: quiet })
  rule()
  text('Record ID  ' + c.id)
  text(`Document  ${c.sourceName}, ${c.pageCount} ${c.pageCount === 1 ? 'page' : 'pages'}`)
  text('Sent  ' + stamp(c.sentAt))
  text('Completed  ' + stamp(c.completedAt))
  text('SHA-256 of the document every signer saw')
  text(c.hash, { size: 8, indent: 10 })
  text('SHA-256 of the file it was prepared from')
  text(c.sourceHash, { size: 8, indent: 10 })
  for (const s of c.signers) {
    rule()
    room(90)
    text(s.signedName + (s.signedTitle ? ', ' + s.signedTitle : ''), { size: 11, bold: true })
    text((s.signedName === s.name ? '' : `Invited as ${s.name}. `) + 'Link emailed to ' + s.email, {
      color: quiet,
    })
    for (const e of s.events) {
      text(`${eventLabel[e.kind] ?? e.kind}  ${stamp(e.at)}`)
      text([e.ip ? 'IP ' + e.ip : 'IP address not recorded', e.agent].filter(Boolean).join(' · '), {
        size: 7.5,
        color: quiet,
        indent: 10,
      })
      if (e.detail) text(e.detail, { size: 7.5, color: quiet, indent: 10 })
    }
  }
  rule()
  text('Activity', { size: 11, bold: true })
  for (const e of c.events)
    text(`${stamp(e.at)}  ${eventLabel[e.kind] ?? e.kind}${e.who ? ' · ' + e.who : ''}`, { size: 8 })
  gap(6)
  text(
    'Each signer opened a private link sent to the email address shown, agreed to use electronic records and signatures, and signed the document identified above. The sender keeps this record with the signed copy.',
    { size: 7.5, color: quiet },
  )
}
