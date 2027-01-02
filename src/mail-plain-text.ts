// Readable text from HTML or Word XML written by strangers. Reads the input once, so its cost grows only
// with its size however broken the markup is.
const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const decode = (text: string) =>
  text.replace(/&(#x?[\da-f]{1,8}|\w{1,10});/gi, (all, code: string) => {
    if (code[0] !== '#') return entities[code.toLowerCase()] ?? all
    const point = /^#x/i.test(code) ? parseInt(code.slice(2), 16) : Number(code.slice(1))
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : all
  })

export function markupText(
  source: string,
  options: {
    // Elements whose content is not text, by lowercase name.
    skip: Set<string>
    // What a tag stands for, such as a line break. name starts with / for a closing tag.
    tag: (name: string, tag: string) => string
    collapse?: boolean
  },
) {
  const out: string[] = []
  const lower = source.toLowerCase()
  let at = 0
  const text = (value: string) => {
    if (value) out.push(decode(options.collapse ? value.replace(/\s+/g, ' ') : value))
  }
  while (at < source.length) {
    const open = source.indexOf('<', at)
    if (open < 0) {
      text(source.slice(at))
      break
    }
    text(source.slice(at, open))
    if (source.startsWith('<!--', open)) {
      const end = source.indexOf('-->', open + 4)
      if (end < 0) break
      at = end + 3
      continue
    }
    const close = source.indexOf('>', open)
    if (close < 0) break
    const tag = source.slice(open + 1, Math.min(close, open + 4096))
    const name = tag.match(/^\/?[a-z][\w:-]{0,40}/i)?.[0].toLowerCase() ?? ''
    at = close + 1
    if (options.skip.has(name) && !tag.endsWith('/')) {
      const end = lower.indexOf('</' + name, at)
      // Unclosed. Nothing after it can be told apart from the skipped content.
      if (end < 0) break
      const after = source.indexOf('>', end)
      at = after < 0 ? source.length : after + 1
      continue
    }
    const value = options.tag(name, tag)
    if (value) out.push(value)
  }
  return out
    .join('')
    .split('\n')
    .map((line) => (options.collapse ? line.replace(/ {2,}/g, ' ') : line).trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const htmlSkip = new Set(['script', 'style', 'head', 'title'])
const htmlBreaks = new Set([
  'br',
  '/p',
  '/div',
  '/tr',
  '/li',
  '/blockquote',
  '/h1',
  '/h2',
  '/h3',
  '/h4',
  '/h5',
  '/h6',
])
export function htmlText(html: string) {
  let link = ''
  return markupText(html.slice(0, 2_000_000), {
    skip: htmlSkip,
    collapse: true,
    tag(name, tag) {
      if (htmlBreaks.has(name)) return '\n'
      if (name === 'a') link = tag.match(/\shref\s{0,5}=\s{0,5}["'](https?:[^"']{1,2000})["']/i)?.[1] ?? ''
      if (name !== '/a' || !link) return ''
      const shown = ' (' + link + ')'
      link = ''
      return shown
    },
  })
}
