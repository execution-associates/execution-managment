// The whole edit vocabulary for hosted release pages. The Worker and the browser share these rules, so
// a preview shows the same declarations the public page receives. Markup, selectors and CSS never pass.
export interface BundleStyle {
  fontSize?: number
  width?: number
  color?: string
  background?: string
  align?: 'left' | 'center' | 'right'
  /** Set with width when the element is laid out inline, where a width has no effect. */
  inline?: true
  /** Set with background to replace a gradient. Photos keep their image. */
  flat?: true
}
export interface BundleEdits {
  copy: Record<string, string>
  styles: Record<string, BundleStyle>
  order: Record<string, string[]>
}
export interface BundlePage {
  path: string
  url: string
  edited: boolean
  draft: boolean
}
export interface BundleState {
  release: string
  revision: number
  edits: BundleEdits
  edited: boolean
  draft: boolean
  updatedAt: string | null
}
export interface BundleDocument extends BundleState {
  path: string
  url: string
  html: string
  notices: string[]
}

export const bundleEditorApi = '/api/website/bundle-editor'
export const textLimit = 10_000
export const editsLimit = 250_000
export const noEdits = (): BundleEdits => ({ copy: {}, styles: {}, order: {} })

const textId = /^t\d{1,8}$/
const elementId = /^e\d{1,8}$/
const groupId = /^g\d{1,8}$/
const integer = (value: unknown, low: number, high: number) =>
  typeof value === 'number' && Number.isInteger(value) && value >= low && value <= high
const color = (value: unknown) => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
const rules: Record<keyof BundleStyle, (value: unknown) => boolean> = {
  fontSize: (value) => integer(value, 10, 144),
  width: (value) => integer(value, 20, 100),
  color,
  background: color,
  align: (value) => value === 'left' || value === 'center' || value === 'right',
  inline: (value) => value === true,
  flat: (value) => value === true,
}
const styleKeys = Object.keys(rules) as (keyof BundleStyle)[]

function record(value: unknown, message: string): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value) as null)
  )
    throw new TypeError(message)
  return value as Record<string, unknown>
}
function entries(value: unknown, id: RegExp, message: string) {
  const list = Object.entries(record(value, message))
  if (list.length > 5000 || list.some(([key]) => !id.test(key))) throw new TypeError(message)
  // A stable order lets equal edits compare equal as text.
  return list.sort(([a], [b]) => Number(a.slice(1)) - Number(b.slice(1)))
}

/** Checks shape and values, and returns a canonical copy. The page itself decides which ids exist. */
export function checkedEdits(input: unknown): BundleEdits {
  const value = record(input, 'Send the page edits.')
  if (Object.keys(value).some((key) => !['copy', 'styles', 'order'].includes(key)))
    throw new TypeError('Use only text, styles and section order.')
  const next = noEdits()
  for (const [id, text] of entries(value.copy, textId, 'Choose text from this page.')) {
    const clean = typeof text === 'string' ? text.replace(/\r\n?/g, '\n') : undefined
    if (
      clean === undefined ||
      clean.length > textLimit ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(clean) ||
      !clean.isWellFormed()
    )
      throw new TypeError('Use plain text up to 10,000 characters.')
    next.copy[id] = clean
  }
  for (const [id, raw] of entries(value.styles, elementId, 'Choose an element from this page.')) {
    const style = record(raw, 'Check the element style.')
    if (
      Object.entries(style).some(
        ([key, item]) => !Object.hasOwn(rules, key) || !rules[key as keyof BundleStyle](item),
      ) ||
      (style.inline && !style.width) ||
      (style.flat && !style.background)
    )
      throw new TypeError(
        'Use a font size of 10–144 px, a width of 20–100%, a six-digit color or an alignment.',
      )
    const keys = styleKeys.filter((key) => style[key] !== undefined)
    if (keys.length) next.styles[id] = Object.fromEntries(keys.map((key) => [key, style[key]]))
  }
  for (const [id, list] of entries(value.order, groupId, 'Choose sections from this page.')) {
    if (
      !Array.isArray(list) ||
      list.length > 500 ||
      new Set(list).size !== list.length ||
      !list.every((item) => typeof item === 'string' && elementId.test(item))
    )
      throw new TypeError('Include each section exactly once.')
    next.order[id] = [...list]
  }
  return next
}

/** Only validated numbers, keywords and hex colors reach these declarations. */
export function styleDeclarations(style: BundleStyle, tag: string): [string, string][] {
  const list: [string, string][] = []
  if (style.fontSize) list.push(['font-size', style.fontSize + 'px'])
  if (style.width) {
    list.push(['width', style.width + '%'], ['max-width', '100%'], ['box-sizing', 'border-box'])
    if (style.inline) list.push(['display', 'inline-block'])
    if (tag === 'img' || tag === 'video') list.push(['height', 'auto'])
  }
  if (style.color) list.push(['color', style.color], ['-webkit-text-fill-color', style.color])
  if (style.background) {
    list.push(['background-color', style.background])
    if (style.flat) list.push(['background-image', 'none'])
  }
  if (style.align) list.push(['text-align', style.align])
  return list
}

export function withCopy(edits: BundleEdits, id: string, text: string, original: string): BundleEdits {
  const copy = { ...edits.copy }
  if (text === original) delete copy[id]
  else copy[id] = text
  return { ...edits, copy }
}
export function withStyle(edits: BundleEdits, id: string, patch?: BundleStyle): BundleEdits {
  const styles = { ...edits.styles }
  if (patch) styles[id] = { ...styles[id], ...patch }
  else delete styles[id]
  return { ...edits, styles }
}
export function withMove(
  edits: BundleEdits,
  group: string,
  original: string[],
  id: string,
  to: number,
): BundleEdits {
  const list = [...(edits.order[group] ?? original)]
  const from = list.indexOf(id)
  if (from < 0 || from === to || to < 0 || to >= list.length) return edits
  list.splice(to, 0, ...list.splice(from, 1))
  const order = { ...edits.order }
  if (list.every((item, index) => item === original[index])) delete order[group]
  else order[group] = list
  return { ...edits, order }
}
/** Compares edits regardless of the order they were made in. */
export const sameEdits = (a: BundleEdits, b: BundleEdits) =>
  JSON.stringify(checkedEdits(a)) === JSON.stringify(checkedEdits(b))
