import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { degrees, PDFDocument } from 'pdf-lib'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { sampleContract, zip } from '../scripts/sample-contract.mjs'
import { formatNumber } from './docx'
import { wordToPdf } from './docx-pdf'
import { completePdf, freezePdf } from './sign-pdf'

const load = async (name) => {
  const bytes = readFileSync('public/fonts/' + name + '.ttf')
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length)
}
const convert = (file) => wordToPdf(new Uint8Array(file), load, 'Contract')
async function read(bytes) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise
  const pages = []
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i)
    const { items } = await page.getTextContent()
    pages.push({
      text: items
        .map((t) => t.str + (t.hasEOL ? ' ' : ''))
        .join('')
        .replace(/\s+/g, ' '),
      items,
      viewport: page.getViewport({ scale: 1 }),
    })
  }
  return pages
}
const p = (content, props = '') => `<w:p><w:pPr>${props}</w:pPr>${content}</w:p>`
const r = (text, props = '') => `<w:r><w:rPr>${props}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`

describe('Word contracts', () => {
  it('keeps every clause, its number, tables, signature lines and page footers', async () => {
    const { bytes, warnings } = await convert(sampleContract())
    expect(warnings).toEqual([])
    const pages = await read(bytes)
    expect(pages.length).toBe(3)
    const all = pages.map((x) => x.text).join(' ')
    for (const text of [
      'Article I.',
      'FORMATION',
      '1.1',
      'Article IV.',
      '4.2',
      '(a)',
      '(b)',
      '“Agreement”',
      '§ 4.1',
      'Percentage Interest',
      '80%',
      'By:',
      'Title:',
    ])
      expect(all).toContain(text)
    // Six articles with two sections each. Lower levels restart under every section.
    expect(all.match(/\b\d\.\d(?= (?:Duties|Notices))/g)).toEqual([
      '1.1',
      '1.2',
      '2.1',
      '2.2',
      '3.1',
      '3.2',
      '4.1',
      '4.2',
      '5.1',
      '5.2',
      '6.1',
      '6.2',
    ])
    expect(all.match(/\(c\)/)).toBeNull()
    pages.forEach((page, i) => expect(page.text).toContain(`Page ${i + 1} of 3`))
    for (const { items, viewport } of pages)
      for (const item of items) {
        expect(item.transform[4]).toBeGreaterThanOrEqual(71)
        expect(item.transform[4] + item.width).toBeLessThanOrEqual(viewport.width - 71)
        expect(item.transform[5]).toBeGreaterThan(30)
      }
  })

  it('refuses anything it would otherwise drop', async () => {
    for (const [body, message] of [
      [p(`<w:ins w:id="1" w:author="A">${r('new')}</w:ins>`), /tracked changes/],
      [p('<w:del w:id="1" w:author="A"><w:r><w:delText>old</w:delText></w:r></w:del>'), /tracked changes/],
      [p('<w:r><w:footnoteReference w:id="2"/></w:r>'), /footnotes/],
      [p('<w:r><w:pict/></w:r>'), /text box/],
      [p('<w:r><w:drawing/></w:r>'), /picture/],
      [p(r('签名')), /cannot be shown/],
      [p('<w:r><w:sym w:font="Wingdings" w:char="F022"/></w:r>'), /special symbol/],
      [p(r('x'), '<w:bidi/>'), /right-to-left/],
    ])
      await expect(convert(sampleContract({ body }))).rejects.toMatchObject({
        status: 415,
        message: expect.stringMatching(message),
      })
    await expect(convert(Buffer.from('nope'))).rejects.toMatchObject({ status: 415 })
    const bomb = zip({ 'word/document.xml': '<w:document>' + ' '.repeat(13 * 1024 * 1024) })
    await expect(convert(bomb)).rejects.toMatchObject({ status: 415 })
    await expect(
      convert(zip({ 'word/document.xml': '<!DOCTYPE x [<!ENTITY a "b">]><x/>' })),
    ).rejects.toMatchObject({ status: 415 })
  })

  it('handles fields, symbols, hidden text, page breaks and long unbroken words', async () => {
    const png = (() => {
      const chunk = (type, data) => {
        const body = Buffer.concat([Buffer.from(type), data])
        let crc = ~0
        for (const b of body) {
          crc ^= b
          for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
        }
        const out = Buffer.alloc(8)
        out.writeUInt32BE(data.length)
        const tail = Buffer.alloc(4)
        tail.writeUInt32BE(~crc >>> 0)
        return Buffer.concat([out.subarray(0, 4), body, tail])
      }
      const head = Buffer.from([0, 0, 0, 2, 0, 0, 0, 2, 8, 2, 0, 0, 0])
      return Buffer.concat([
        Buffer.from('89504e470d0a1a0a', 'hex'),
        chunk('IHDR', head),
        chunk('IDAT', deflateSync(Buffer.alloc(14))),
        chunk('IEND', Buffer.alloc(0)),
      ])
    })()
    const rels = `<Relationships><Relationship Id="rId1" Type="x/styles" Target="styles.xml"/><Relationship Id="rId2" Type="x/numbering" Target="numbering.xml"/><Relationship Id="rId3" Type="x/footer" Target="footer1.xml"/><Relationship Id="logo" Type="x/image" Target="media/logo.png"/></Relationships>`
    const body =
      p(
        '<w:r><w:drawing><wp:inline><wp:extent cx="1270000" cy="635000"/><a:blip r:embed="logo"/></wp:inline></w:drawing></w:r>',
      ) +
      p(
        r('Visible ') +
          r('secret', '<w:vanish/>') +
          '<w:r><w:sym w:font="Wingdings" w:char="F0A8"/></w:r>' +
          r(' Łukasz Ελλάδα'),
      ) +
      p(
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>REF x</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
          r('Section 9.9') +
          '<w:r><w:fldChar w:fldCharType="end"/></w:r>',
      ) +
      p(r('w'.repeat(300))) +
      p('<w:r><w:br w:type="page"/></w:r>') +
      p(r('After the break'))
    const pages = await read(
      (
        await convert(
          sampleContract({
            body,
            extra: { 'word/_rels/document.xml.rels': rels, 'word/media/logo.png': png },
          }),
        )
      ).bytes,
    )
    expect(pages[0].text).toContain('Visible ☐ Łukasz Ελλάδα')
    expect(pages[0].text).toContain('Section 9.9')
    expect(pages.map((x) => x.text).join('')).not.toMatch(/secret|REF x/)
    expect(
      pages[0].text.match(/w{20,}/g).join('').length + (pages[0].text.match(/ w+ /)?.[0].length ?? 0),
    ).toBeGreaterThan(290)
    expect(pages[1].text.trim().startsWith('After the break')).toBe(true)
  })

  it('counts like Word', () => {
    expect([1, 4, 9, 40, 99].map((n) => formatNumber(n, 'upperRoman'))).toEqual([
      'I',
      'IV',
      'IX',
      'XL',
      'XCIX',
    ])
    expect([1, 26, 27, 53].map((n) => formatNumber(n, 'lowerLetter'))).toEqual(['a', 'z', 'aa', 'aaa'])
    expect([1, 2, 11, 23].map((n) => formatNumber(n, 'ordinal'))).toEqual(['1st', '2nd', '11th', '23rd'])
  })
})

describe('Signing copies', () => {
  it('puts each value where people see its field on cropped and rotated pages', async () => {
    const doc = await PDFDocument.create()
    for (const angle of [0, 90, 180, 270]) {
      const page = doc.addPage([612, 792])
      page.setCropBox(20, 30, 500, 700)
      page.setRotation(degrees(angle))
    }
    const { bytes, pages } = await freezePdf(await doc.save())
    expect(pages.map((x) => [x.w, x.h])).toEqual([
      [500, 700],
      [700, 500],
      [500, 700],
      [700, 500],
    ])
    const field = { id: 'f', kind: 'name', x: 0.2, y: 0.6, w: 0.4, h: 0.04 }
    const filled = pages.map((_, page) => ({ ...field, page, text: 'Juniper' }))
    const signed = await completePdf(
      bytes,
      filled,
      {
        id: 'r',
        title: 'T',
        company: 'C',
        sender: 'S',
        sourceName: 'n',
        sourceHash: 'a',
        hash: 'b',
        pageCount: 4,
        sentAt: 0,
        completedAt: 0,
        signers: [],
        events: [],
      },
      load,
    )
    const out = await read(signed)
    expect(out).toHaveLength(5)
    for (const page of out.slice(0, 4)) {
      const item = page.items.find((t) => t.str === 'Juniper')
      const [x, y] = page.viewport.convertToViewportPoint(item.transform[4], item.transform[5])
      expect(x / page.viewport.width).toBeCloseTo(0.2, 1)
      expect(y / page.viewport.height).toBeGreaterThan(0.6)
      expect(y / page.viewport.height).toBeLessThan(0.64)
      const turned = pdfjs.Util.transform(page.viewport.transform, item.transform)
      expect(turned[0]).toBeGreaterThan(0)
      expect(Math.abs(turned[1])).toBeLessThan(0.01)
    }
  })

  it('leaves a plain PDF byte for byte, flattens form answers and refuses locked files', async () => {
    const plain = await PDFDocument.create()
    plain.addPage()
    const bytes = await plain.save()
    expect((await freezePdf(bytes)).bytes).toBe(bytes)
    const form = await PDFDocument.create()
    const page = form.addPage()
    const input = form.getForm().createTextField('price')
    input.setText('$5,000')
    input.addToPage(page, { x: 72, y: 700, width: 200, height: 24 })
    const frozen = await freezePdf(await form.save())
    expect((await PDFDocument.load(frozen.bytes)).getForm().getFields()).toHaveLength(0)
    expect((await read(frozen.bytes))[0].text).toContain('$5,000')
    const locked = Buffer.from(
      Buffer.from(await plain.save({ useObjectStreams: false }))
        .toString('latin1')
        .replace('/Root', '/Encrypt 1 0 R /Root'),
      'latin1',
    )
    await expect(freezePdf(new Uint8Array(locked))).rejects.toMatchObject({
      status: 415,
      message: expect.stringMatching(/locked/),
    })
  })
})
