import { HttpError, readBoundedStream } from './http'

// A Word file is a ZIP of XML parts. This reads only what the contract converter needs.
export interface XmlNode {
  name: string
  attrs: Record<string, string>
  children: (XmlNode | string)[]
}
const maxPart = 12 * 1024 * 1024
const maxTotal = 40 * 1024 * 1024
const damaged = () =>
  new HttpError(415, 'This Word file cannot be read. In Word choose Save as PDF and use the PDF instead.')

export async function openZip(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let end = bytes.length - 22
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) {
    if (end < bytes.length - 65_558) throw damaged()
    end--
  }
  if (end < 0) throw damaged()
  const count = view.getUint16(end + 10, true)
  let at = view.getUint32(end + 16, true)
  const entries = new Map<string, { method: number; start: number; packed: number; size: number }>()
  try {
    if (count > 3000) throw damaged()
    for (let i = 0; i < count; i++) {
      if (view.getUint32(at, true) !== 0x02014b50) throw damaged()
      const nameLength = view.getUint16(at + 28, true)
      const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength))
      if (view.getUint16(at + 8, true) & 1)
        throw new HttpError(415, 'This Word file has a password. Remove the password and try again.')
      entries.set(name, {
        method: view.getUint16(at + 10, true),
        packed: view.getUint32(at + 20, true),
        size: view.getUint32(at + 24, true),
        start: view.getUint32(at + 42, true),
      })
      at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
    }
  } catch (error) {
    throw error instanceof HttpError ? error : damaged()
  }
  let total = 0
  return {
    has: (name: string) => entries.has(name),
    async bytes(name: string): Promise<Uint8Array> {
      const entry = entries.get(name)
      if (!entry || ![0, 8].includes(entry.method) || entry.size > maxPart) throw damaged()
      total += entry.size
      if (total > maxTotal) throw damaged()
      try {
        const start =
          entry.start + 30 + view.getUint16(entry.start + 26, true) + view.getUint16(entry.start + 28, true)
        const data = bytes.slice(start, start + entry.packed)
        if (!entry.method) return data
        const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
        const result = new Uint8Array(
          await readBoundedStream(stream as ReadableStream<Uint8Array>, Math.min(maxPart, entry.size)),
        )
        if (result.length !== entry.size) throw damaged()
        return result
      } catch {
        throw damaged()
      }
    },
  }
}
export type Zip = Awaited<ReturnType<typeof openZip>>

// Word, Google Docs and LibreOffice may bind different prefixes to the same vocabulary.
const vocabularies: Record<string, string> = {
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main': 'w',
  'http://purl.oclc.org/ooxml/wordprocessingml/main': 'w',
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships': 'r',
  'http://purl.oclc.org/ooxml/officeDocument/relationships': 'r',
}
const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const decode = (text: string) =>
  text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (all, name: string) => {
    if (name[0] !== '#') return entities[name] ?? all
    const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1))
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
  })

export function parseXml(bytes: Uint8Array): XmlNode {
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe
  const source = new TextDecoder(utf16 ? 'utf-16le' : 'utf-8').decode(bytes)
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw damaged()
  const prefixes = new Map<string, string>()
  const rename = (name: string) => {
    const split = name.indexOf(':')
    const prefix = split < 0 ? '' : name.slice(0, split)
    const known = prefixes.get(prefix)
    return known ? known + ':' + name.slice(split + 1) : name
  }
  const root: XmlNode = { name: '', attrs: {}, children: [] }
  const stack = [root]
  const token =
    /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<(\/?)([^\s/>]+)((?:"[^"]*"|'[^']*'|[^"'>])*?)(\/?)>|([^<]+)/g
  let read = 0
  for (const match of source.matchAll(token)) {
    if (match.index !== read) throw damaged()
    read += match[0].length
    const parent = stack[stack.length - 1]
    const [, cdata, close, name, attributes, empty, text] = match
    if (cdata !== undefined) parent.children.push(cdata)
    else if (text !== undefined) {
      if (stack.length > 1) parent.children.push(decode(text))
    } else if (name) {
      if (close) {
        if (stack.length < 2 || parent.name !== rename(name)) throw damaged()
        stack.pop()
        continue
      }
      const attrs: Record<string, string> = {}
      const pairs = [...attributes.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)]
      for (const [, key, a, b] of pairs) {
        const value = decode(a ?? b)
        if (key.startsWith('xmlns')) {
          const vocabulary = vocabularies[value]
          if (vocabulary) prefixes.set(key.slice(6), vocabulary)
        }
        attrs[key] = value
      }
      for (const key of Object.keys(attrs)) {
        const known = rename(key)
        if (known !== key && key.includes(':')) attrs[known] = attrs[key]
      }
      const node: XmlNode = { name: rename(name), attrs, children: [] }
      parent.children.push(node)
      if (!empty) {
        stack.push(node)
        if (stack.length > 200) throw damaged()
      }
    }
  }
  const first = root.children.find((node): node is XmlNode => typeof node !== 'string')
  if (read !== source.length || stack.length !== 1 || !first) throw damaged()
  return first
}
export const elements = (node: XmlNode | undefined, name?: string) =>
  (node?.children ?? []).filter((c): c is XmlNode => typeof c !== 'string' && (!name || c.name === name))
export const child = (node: XmlNode | undefined, name: string) => elements(node, name)[0]
export const value = (node: XmlNode | undefined, name: string) => child(node, name)?.attrs['w:val']
export const textOf = (node: XmlNode): string =>
  node.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('')
export function find(node: XmlNode | undefined, name: string): XmlNode | undefined {
  for (const c of elements(node)) {
    const hit = c.name === name ? c : find(c, name)
    if (hit) return hit
  }
}
