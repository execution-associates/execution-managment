import fontkit from '@pdf-lib/fontkit'
import type { PDFDocument, PDFFont } from 'pdf-lib'
import { HttpError } from './http'
import type { Env } from './platform'

// Fonts are embedded in every document so all signers see the same page on any device.
export type FontLoader = (name: string) => Promise<ArrayBuffer>
export function assetFonts(env: Env): FontLoader {
  return async (name) => {
    const response = await env.ASSETS?.fetch(new Request('https://assets.internal/fonts/' + name + '.ttf'))
    if (!response?.ok)
      throw new HttpError(503, 'Document fonts are missing. Deploy the web files and try again.')
    return response.arrayBuffer()
  }
}
interface Face {
  embedded: PDFFont
  has: (code: number) => boolean
  width: (code: number) => number
  ascent: number
  descent: number
  gap: number
}
export interface Piece {
  text: string
  face: Face
  width: number
}
const invisible = /[\u0000-\u0008\u000b-\u001f\u007f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g

export class Fonts {
  private faces = new Map<string, Face>()
  constructor(
    private doc: PDFDocument,
    private load: FontLoader,
  ) {
    doc.registerFontkit(fontkit)
  }
  async use(...names: string[]) {
    for (const name of new Set(names)) {
      if (this.faces.has(name)) continue
      const bytes = new Uint8Array(await this.load(name))
      const font = fontkit.create(bytes)
      const embedded = await this.doc.embedFont(bytes, { subset: true })
      const widths = new Map<number, number>()
      const scale = 1 / font.unitsPerEm
      this.faces.set(name, {
        embedded,
        has: (code) => font.hasGlyphForCodePoint(code),
        width(code) {
          let w = widths.get(code)
          if (w === undefined) widths.set(code, (w = font.glyphForCodePoint(code).advanceWidth * scale))
          return w
        },
        ascent: font.ascent * scale,
        descent: -font.descent * scale,
        gap: (font as unknown as { lineGap: number }).lineGap * scale,
      })
    }
  }
  face(name: string) {
    const face = this.faces.get(name)
    if (!face) throw Error('Font not loaded: ' + name)
    return face
  }
  // Characters outside the main font come from the symbol font. A missing glyph is never printed as a box.
  shape(raw: string, name: string, size: number): Piece[] {
    const main = this.face(name)
    const pieces: Piece[] = []
    for (const char of raw.normalize('NFC').replace(invisible, '')) {
      const code = char.codePointAt(0)!
      const face = main.has(code)
        ? main
        : [this.faces.get('symbols'), this.faces.get('sans-regular')].find((f) => f?.has(code))
      if (!face)
        throw new HttpError(
          415,
          `“${char}” cannot be shown in the signing copy. Use a PDF for this document, or write that word in Latin, Greek or Cyrillic letters.`,
        )
      const last = pieces[pieces.length - 1]
      const width = face.width(code) * size
      if (last?.face === face) {
        last.text += char
        last.width += width
      } else pieces.push({ text: char, face, width })
    }
    return pieces
  }
}
