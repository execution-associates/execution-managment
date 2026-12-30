import { parse, serialize, html as spec, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import {
  checkedEdits,
  noEdits,
  styleDeclarations,
  textLimit,
  type BundleEdits,
} from '../src/bundle-editor-model'

// Edits are splices into the original source at offsets reported by an HTML5 parser. Every byte outside
// a splice stays as uploaded, so links, forms, scripts and assets cannot change through this module.
type Range = { start: number; end: number }
type TextTarget = Range & { node: Tree.TextNode; value: string; lead: string; trail: string }
type StyleTarget = { node: Tree.Element; tag: string; insert: number; attr?: Range & { value: string } }
type Block = Range & { id: string; node: Tree.Element }
export interface ParsedPage {
  source: string
  document: Tree.Document
  texts: Map<string, TextTarget>
  styles: Map<string, StyleTarget>
  groups: Map<string, Block[]>
  signature: string
}

const set = (words: string) => new Set(words.split(' '))
// Content that runs, submits a value, or belongs to a browser widget stays outside the editor.
const frozen = set(
  'head script style template noscript iframe object embed select textarea option datalist canvas audio video frameset noframes noembed xmp plaintext title output progress meter map',
)
const textParents = set(
  'a abbr address article aside b big blockquote button caption center cite code dd del details dfn div dt em figcaption figure font footer h1 h2 h3 h4 h5 h6 header i ins kbd label legend li main mark nav p pre q s samp section small span strike strong sub summary sup td th time tt u var',
)
const styleable = new Set([
  ...textParents,
  ...set('dl fieldset form hgroup img ol picture table tbody tfoot thead tr ul video'),
])
const formatting = set('a b big code em font i nobr s small strike strong tt u')
const pageBlocks = set('section article div aside form')
const space = '[ \\t\\n\\f\\r]*'
const leading = new RegExp('^' + space)
const trailing = new RegExp(space + '$')

export const isElement = (node: Tree.Node): node is Tree.Element => 'tagName' in node
const isText = (node: Tree.Node): node is Tree.TextNode => node.nodeName === '#text'
const children = (node: Tree.Node): Tree.ChildNode[] => ('childNodes' in node ? node.childNodes : [])
const isHtml = (node: Tree.Element) => node.namespaceURI === spec.NS.HTML
const attribute = (node: Tree.Element, name: string) => node.attrs.find((item) => item.name === name)?.value

function* elements(root: Tree.Node): Generator<Tree.Element> {
  const stack = [...children(root)].reverse()
  while (stack.length) {
    const node = stack.pop()!
    if (isElement(node)) yield node
    const list = children(node)
    for (let i = list.length - 1; i >= 0; i--) stack.push(list[i])
  }
}

/** An inline style that leaves a quote, bracket or comment open would swallow an added declaration. */
function closedStyle(value: string) {
  const rest = value
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/"(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*'/g, '')
    .replace(/url\([^()"'\\]*\)/gi, '')
  if (/["'\\{}[\]]|\/\*/.test(rest)) return false
  let depth = 0
  for (const char of rest) {
    if (char === '(') depth++
    if (char === ')' && --depth < 0) return false
  }
  return depth === 0
}

/** Everything an edit must preserve: each element, its attributes other than style, and all code. */
function describe(document: Tree.Document) {
  const list: string[] = []
  for (const node of elements(document)) {
    const code = ['script', 'style', 'noscript', 'textarea', 'title'].includes(node.tagName)
      ? children(node)
          .filter(isText)
          .map((child) => child.value)
          .join('')
      : node.tagName === 'template'
        ? serialize((node as Tree.Template).content)
        : ''
    const attrs = node.attrs
      .filter((item) => item.name !== 'style')
      .map((item) => [item.prefix ?? '', item.name, item.value])
    list.push(JSON.stringify([node.namespaceURI, node.tagName, attrs, code]))
  }
  return list.sort().join('\n')
}

function pageRoot(document: Tree.Document) {
  let main: Tree.Element | undefined
  let body: Tree.Element | undefined
  for (const node of elements(document)) {
    if (!isHtml(node)) continue
    if (node.tagName === 'main') main ??= node
    if (node.tagName === 'body') body ??= node
  }
  let root = main ?? body
  // Site builders often wrap the page in one or more plain containers.
  while (root) {
    const inner = children(root).filter(
      (node): node is Tree.Element => isElement(node) && !['script', 'style', 'link'].includes(node.tagName),
    )
    if (inner.length !== 1 || inner[0].tagName !== 'div') break
    root = inner[0]
  }
  return root
}

function movable(node: Tree.Element): Range | undefined {
  const at = node.sourceCodeLocation
  if (!at?.startTag || !at.endTag) return
  const { startOffset: start, endOffset: end } = at
  for (const inner of elements(node)) {
    // Moving code or a stylesheet can change what it sees or overrides.
    if (['script', 'style', 'link', 'meta', 'base', 'template', 'noscript'].includes(inner.tagName)) return
    const loc = inner.sourceCodeLocation
    if (loc && (loc.startOffset < start || loc.endOffset > end)) return
    if (formatting.has(inner.tagName) && !loc?.endTag) return
  }
  return { start, end }
}

export function parsePage(source: string): ParsedPage {
  const document = parse(source, { sourceCodeLocationInfo: true })
  const page: ParsedPage = {
    source,
    document,
    texts: new Map(),
    styles: new Map(),
    groups: new Map(),
    signature: describe(document),
  }
  const root = pageRoot(document)
  function visit(node: Tree.Element) {
    const at = node.sourceCodeLocation
    const tag = node.tagName
    if (styleable.has(tag) && at?.startTag) {
      const { startOffset: start } = at.startTag
      const style = attribute(node, 'style')
      const where = at.attrs?.style
      if (
        new RegExp('^<' + tag + '[\\s/>]', 'i').test(source.slice(start, start + tag.length + 2)) &&
        (style === undefined
          ? !where
          : where &&
            /^style/i.test(source.slice(where.startOffset, where.startOffset + 5)) &&
            closedStyle(style))
      )
        page.styles.set('e' + start, {
          node,
          tag,
          insert: start + 1 + tag.length,
          ...(where && { attr: { start: where.startOffset, end: where.endOffset, value: style! } }),
        })
    }
    if (frozen.has(tag)) return
    let run: Block[] = []
    const finish = () => {
      if (run.length > 1) page.groups.set('g' + run[0].start, run)
      run = []
    }
    for (const child of children(node)) {
      if (isText(child)) {
        if (child.value.trim()) finish()
        const loc = child.sourceCodeLocation
        if (!loc || !textParents.has(tag)) continue
        const raw = source.slice(loc.startOffset, loc.endOffset)
        const lead = child.value.match(leading)![0]
        const trail = child.value.slice(lead.length).match(trailing)![0]
        const value = child.value.slice(lead.length, child.value.length - trail.length)
        // Markup inside the range means the parser joined separate pieces of text.
        if (!/\S/.test(value) || raw.includes('<') || raw.includes('\0') || value.length > textLimit) continue
        const start = loc.startOffset + raw.match(leading)![0].length
        const end = loc.endOffset - raw.match(trailing)![0].length
        if (start < end) page.texts.set('t' + start, { node: child, start, end, value, lead, trail })
      } else if (isElement(child)) {
        const block =
          child.tagName === 'section' || (node === root && pageBlocks.has(child.tagName))
            ? movable(child)
            : undefined
        const previous = run.at(-1)
        // Whitespace and comments may sit between sections. Anything else ends the run.
        if (
          previous &&
          (!block ||
            block.start < previous.end ||
            source
              .slice(previous.end, block.start)
              .replace(/<!--[\s\S]*?-->/g, '')
              .trim())
        )
          finish()
        if (block) run.push({ ...block, id: 'e' + block.start, node: child })
        if (isHtml(child)) visit(child)
      }
    }
    finish()
  }
  for (const node of children(document)) if (isElement(node)) visit(node)
  return page
}

/** Match validated edits to this page and drop the ones that restate the original. */
export function pageEdits(page: ParsedPage, input: unknown): BundleEdits {
  const edits = checkedEdits(input)
  const next = noEdits()
  for (const [id, text] of Object.entries(edits.copy)) {
    const target = page.texts.get(id)
    if (!target) throw new TypeError('This text is not editable on the current page.')
    if (text !== target.value) next.copy[id] = text
  }
  for (const [id, style] of Object.entries(edits.styles)) {
    if (!page.styles.has(id)) throw new TypeError('This element is not editable on the current page.')
    next.styles[id] = style
  }
  for (const [id, order] of Object.entries(edits.order)) {
    const blocks = page.groups.get(id)
    if (!blocks || order.length !== blocks.length || !blocks.every((block) => order.includes(block.id)))
      throw new TypeError('Include each section on the current page exactly once.')
    if (blocks.some((block, index) => block.id !== order[index])) next.order[id] = order
  }
  return next
}

const escapeText = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export function applyEdits(page: ParsedPage, input: unknown) {
  const { copy, styles, order } = pageEdits(page, input)
  const { source } = page
  type Splice = Range & { text?: string; blocks?: Block[]; order?: string[] }
  const splices: Splice[] = []
  for (const [id, text] of Object.entries(copy)) {
    const { start, end } = page.texts.get(id)!
    splices.push({ start, end, text: escapeText(text) })
  }
  for (const [id, style] of Object.entries(styles)) {
    const { attr, insert, tag } = page.styles.get(id)!
    const added = styleDeclarations(style, tag)
      .map(([name, value]) => `${name}:${value}!important`)
      .join(';')
    const before = attr?.value.trim().replace(/;$/, '')
    const value = `style="${escapeText((before ? before + ';' : '') + added)}"`
    splices.push(
      attr
        ? { start: attr.start, end: attr.end, text: value }
        : { start: insert, end: insert, text: ' ' + value },
    )
  }
  for (const [id, list] of Object.entries(order)) {
    const blocks = page.groups.get(id)!
    splices.push({ start: blocks[0].start, end: blocks.at(-1)!.end, blocks, order: list })
  }
  splices.sort((a, b) => a.start - b.start || b.end - a.end)
  function render(from: number, to: number, list: Splice[]): string {
    let result = ''
    let position = from
    for (let i = 0; i < list.length;) {
      const splice = list[i++]
      result += source.slice(position, splice.start)
      position = splice.end
      if (!splice.blocks) {
        result += splice.text
        continue
      }
      const inner: Splice[] = []
      while (i < list.length && list[i].start < splice.end) inner.push(list[i++])
      const part = (start: number, end: number) =>
        render(
          start,
          end,
          inner.filter((item) => item.start >= start && item.end <= end),
        )
      splice.blocks.forEach((block, index) => {
        const moved = splice.blocks!.find((item) => item.id === splice.order![index])!
        result += part(moved.start, moved.end)
        const next = splice.blocks![index + 1]
        if (next) result += source.slice(block.end, next.start)
      })
    }
    return result + source.slice(position, to)
  }
  const result = render(0, source.length, splices)
  // Independent check on the finished page before anyone can save or publish it.
  if (describe(parse(result)) !== page.signature)
    throw new TypeError('This change would alter other parts of the page. Undo it and try a smaller change.')
  return result
}

export type AssetUrl = (value: string, base: string) => string | null
/** Point stylesheet references at the private asset reader. Unknown references stay and are blocked by CSP. */
export function rewriteCss(css: string, base: string, asset: AssetUrl) {
  const mapped = (value: string) => {
    const result = asset(value.replace(/\\([^0-9a-f\n])/gi, '$1').trim(), base)
    return result?.replace(/["\\\n]/g, encodeURIComponent)
  }
  return css.replace(
    /\/\*[\s\S]*?(?:\*\/|$)|url\(\s*(?:"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|([^\s"'()]+))\s*\)|(@import\s+)(?:"([^"\n]*)"|'([^'\n]*)')|"(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*'/gi,
    (match, a?: string, b?: string, c?: string, rule?: string, d?: string, e?: string) => {
      const value = a ?? b ?? c ?? d ?? e
      const url = value === undefined ? undefined : mapped(value)
      return url ? `${rule ?? ''}url("${url}")` : match
    },
  )
}

const previewPolicy =
  "default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; media-src 'self'; form-action 'none'; base-uri 'none'"
const removed = set('script noscript template base frame frameset applet param')
const embedded = set('iframe object embed')
const droppedAttributes = set(
  'srcdoc autofocus autoplay contenteditable nonce integrity crossorigin ping target download action formaction method is accesskey inert',
)

/** A script-free copy for the sandboxed editor frame. It is never published. */
export function previewPage(page: ParsedPage, base: string, asset: AssetUrl) {
  const { document } = page
  const marks = new Map<Tree.Element, [string, string][]>()
  const mark = (node: Tree.Element, name: string, value: string) =>
    marks.set(node, [...(marks.get(node) ?? []), [name, value]])
  for (const [id, { node }] of page.styles) mark(node, 'data-cf-el', id)
  for (const [group, blocks] of page.groups)
    for (const block of blocks) {
      mark(block.node, 'data-cf-block', block.id)
      mark(block.node, 'data-cf-group', group)
    }
  for (const [id, { node, value, lead, trail }] of page.texts) {
    const parent = node.parentNode as Tree.Element
    if (parent.childNodes.length === 1) {
      mark(parent, 'data-cf-text', id)
      continue
    }
    const text = (content: string): Tree.TextNode => ({
      nodeName: '#text',
      value: content,
      parentNode: parent,
    })
    const wrapper = {
      nodeName: 'cf-text',
      tagName: 'cf-text',
      attrs: [],
      namespaceURI: spec.NS.HTML,
      childNodes: [],
      parentNode: parent,
    } as Tree.Element
    wrapper.childNodes.push({ ...text(value), parentNode: wrapper })
    mark(wrapper, 'data-cf-text', id)
    parent.childNodes.splice(parent.childNodes.indexOf(node), 1, text(lead), wrapper, text(trail))
  }
  const baseTag = [...elements(document)].find((node) => node.tagName === 'base')
  const from = URL.parse((baseTag && attribute(baseTag, 'href')) ?? '', base)?.href ?? base
  function attributes(node: Tree.Element) {
    const tag = node.tagName
    const list: Tree.Element['attrs'] = []
    for (const item of node.attrs) {
      const name = item.name.toLowerCase()
      let value: string | null = item.value
      if (name.startsWith('on') || name.startsWith('data-cf-') || droppedAttributes.has(name)) continue
      if (name === 'style') value = rewriteCss(value, from, asset)
      else if (name === 'href' && tag === 'link') value = asset(value, from)
      else if (name === 'href' && isHtml(node)) value = '#'
      else if (name === 'href')
        value = value.startsWith('#') ? value : tag === 'a' ? null : asset(value, from)
      else if (name === 'src' || name === 'poster' || name === 'background') value = asset(value, from)
      else if (name === 'srcset' || name === 'imagesrcset')
        value = value.includes('data:')
          ? null
          : value
              .split(',')
              .map((part) => {
                const [url, size = ''] = part.trim().split(/\s+/)
                const mapped = url && asset(url, from)
                return mapped ? mapped + (size && ' ' + size) : ''
              })
              .filter(Boolean)
              .join(', ') || null
      if (value !== null) list.push({ ...item, value })
    }
    const has = (name: string) => list.some((item) => item.name === name)
    // Pages often leave the real image address for a script to fill in.
    if (tag === 'img' && !has('src') && !has('srcset')) {
      const lazy = attribute(node, 'data-src')
      const url = lazy && asset(lazy, from)
      if (url) list.push({ name: 'src', value: url })
    }
    // This common pattern waits for onload to enable a stylesheet.
    if (tag === 'link' && attribute(node, 'onload'))
      for (const item of list) if (item.name === 'media') item.value = 'all'
    if (tag === 'details' && !has('open')) list.push({ name: 'open', value: '' })
    for (const [name, value] of marks.get(node) ?? []) list.push({ name, value })
    return list
  }
  function clean(node: Tree.ParentNode) {
    node.childNodes = node.childNodes.filter((child) => {
      if (!isElement(child)) return child.nodeName !== '#comment'
      if (removed.has(child.tagName)) return false
      if (child.tagName === 'meta') return attribute(child, 'name')?.toLowerCase() === 'viewport'
      if (child.tagName === 'link')
        return (
          /(?:^|\s)stylesheet(?:\s|$)/i.test(attribute(child, 'rel') ?? '') &&
          asset(attribute(child, 'href') ?? '', from) !== null
        )
      return true
    })
    for (const child of node.childNodes) {
      if (!isElement(child)) continue
      if (child.tagName === 'style')
        for (const text of child.childNodes)
          if (isText(text)) text.value = rewriteCss(text.value, from, asset)
      if (embedded.has(child.tagName) && isHtml(child)) {
        const kept = attributes(child).filter((item) => ['class', 'id', 'style'].includes(item.name))
        child.nodeName = child.tagName = 'div'
        child.attrs = [...kept, { name: 'data-cf-embed', value: '' }]
        child.childNodes = []
        continue
      }
      child.attrs = attributes(child)
      clean(child)
    }
  }
  clean(document)
  for (const node of elements(document)) {
    if (node.tagName === 'html') node.attrs.push({ name: 'data-cf-preview', value: '' })
    if (node.tagName !== 'head') continue
    node.childNodes.unshift({
      nodeName: 'meta',
      tagName: 'meta',
      attrs: [
        { name: 'http-equiv', value: 'Content-Security-Policy' },
        { name: 'content', value: previewPolicy },
      ],
      namespaceURI: spec.NS.HTML,
      childNodes: [],
      parentNode: node,
    } as Tree.Element)
    break
  }
  return serialize(document)
}

export function pageNotices({ source, texts }: ParsedPage) {
  const notices: string[] = []
  if (!texts.size)
    notices.push(
      'No editable text was found in this file. Its content is probably drawn by a script. Change it in the website source and publish a new release.',
    )
  else if (
    /__NEXT_DATA__|__next_f|__NUXT__|astro-island|data-reactroot|data-server-rendered|___gatsby|ng-version=|data-sveltekit|<div id="(?:root|app)"/i.test(
      source,
    )
  )
    notices.push(
      'This page looks like an app that redraws itself in the browser. Published edits may be replaced when its scripts run. Check the live page after publishing.',
    )
  return notices
}
