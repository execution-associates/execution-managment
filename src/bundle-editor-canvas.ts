// Adapted from skills/edit-site-visually/assets/editor.mjs for a page inside a sandboxed frame.
// The frame has no script permission. Every listener here belongs to the trusted parent.
import {
  noEdits,
  styleDeclarations,
  textLimit,
  withCopy,
  withMove,
  withStyle,
  type BundleEdits,
} from './bundle-editor-model'

export interface CanvasSelection {
  id: string
  name: string
  text?: { id: string; value: string }
  element?: { id: string; tag: string; inline: boolean; gradient: boolean; hasParent: boolean }
  block?: { id: string; group: string }
  size: number
  width: number
  color: string
  background: string
  align: string
}
export interface CanvasSection {
  id: string
  name: string
}
interface Options {
  edits: BundleEdits
  onSelect: (selection: CanvasSelection | undefined) => void
  onChange: (edits: BundleEdits, key?: string) => void
  onHistory: (step: 'undo' | 'redo') => void
}

const css = `
[data-cf-text],[data-cf-el]{overflow-wrap:break-word}
[data-cf-text]{cursor:text!important;user-select:text!important;-webkit-user-select:text!important}
[data-cf-text]:empty::before{content:"Edit text";opacity:.6}
[data-cf-text]:hover,[data-cf-el]:hover:not(:has([data-cf-text]:hover,[data-cf-el]:hover)){outline:2px dashed #8578ff!important;outline-offset:1px}
[data-cf-chosen]{outline:2px solid #7454f5!important;outline-offset:2px}
[data-cf-drop=before]{box-shadow:inset 0 5px #7557ff!important}
[data-cf-drop=after]{box-shadow:inset 0 -5px #7557ff!important}
[data-cf-embed]{min-height:120px;background:repeating-linear-gradient(45deg,#8883 0 8px,#8881 8px 16px)}
.cf-handle{all:initial;position:fixed;z-index:2147483647;display:grid;place-items:center;box-sizing:border-box;width:28px;height:28px;border:1px solid #fff;border-radius:8px;background:#6443df;color:#fff;font:700 17px/1 system-ui;cursor:ew-resize;user-select:none;touch-action:none;box-shadow:0 1px 5px #26126155}
.cf-handle[hidden]{display:none}
.cf-handle[data-move]{cursor:grab}
html[data-cf-reveal] body *{opacity:1!important;visibility:visible!important;animation:none!important;transition:none!important}`

const edge = /^([ \t\n\f\r]*)([\s\S]*?)([ \t\n\f\r]*)$/
const limit = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))
function hex(value: string) {
  const parts = value.match(/[\d.]+/g) ?? []
  return parts.length < 3
    ? '#000000'
    : '#' +
        parts
          .slice(0, 3)
          .map((part) => Math.round(Number(part)).toString(16).padStart(2, '0'))
          .join('')
}
const clear = (value: string) => value === 'transparent' || /,\s*0\)$/.test(value)

export function mountBundleCanvas(doc: Document, options: Options) {
  const win = doc.defaultView!
  let edits = options.edits
  let chosen: HTMLElement | undefined
  let typing: HTMLElement | undefined
  let destroyed = false
  const abort = new AbortController()
  const { signal } = abort

  const all = (name: string) => Array.from(doc.querySelectorAll<HTMLElement>(`[data-cf-${name}]`))
  const texts = new Map(
    all('text').map((node) => {
      const [, lead, value, trail] = (node.textContent ?? '').match(edge)!
      return [node.dataset.cfText!, { node, lead, value, trail }] as const
    }),
  )
  const styled = new Map<string, { nodes: HTMLElement[]; css: string | null }>()
  for (const node of all('el')) {
    const entry = styled.get(node.dataset.cfEl!)
    if (entry) entry.nodes.push(node)
    else styled.set(node.dataset.cfEl!, { nodes: [node], css: node.getAttribute('style') })
  }
  type Group = { ids: string[]; nodes: Map<string, HTMLElement>; anchor: Node | null }
  const groups = new Map<string, Group>()
  for (const node of all('block')) {
    const key = node.dataset.cfGroup!
    const group: Group = groups.get(key) ?? { ids: [], nodes: new Map(), anchor: null }
    group.ids.push(node.dataset.cfBlock!)
    group.nodes.set(node.dataset.cfBlock!, node)
    group.anchor = node.nextSibling
    groups.set(key, group)
  }
  for (const [key, { nodes }] of groups)
    if (new Set([...nodes.values()].map((node) => node.parentNode)).size !== 1) groups.delete(key)
  const orderOf = (group: string) => edits.order[group] ?? groups.get(group)!.ids

  const tools = doc.createElement('style')
  tools.textContent = css
  doc.head.appendChild(tools)
  function handle(label: string, symbol: string) {
    const node = doc.createElement('button')
    node.type = 'button'
    node.className = 'cf-handle'
    node.title = label
    node.setAttribute('aria-label', label)
    node.textContent = symbol
    node.tabIndex = -1
    node.hidden = true
    // Outside <body>, so page rules for its children and transforms do not apply.
    doc.documentElement.appendChild(node)
    return node
  }
  const resize = handle('Drag to resize', '↔')
  const move = handle('Drag to move section', '⠿')
  move.dataset.move = ''

  const styleTarget = (node?: HTMLElement) => node?.closest<HTMLElement>('[data-cf-el]') ?? undefined
  const blockOf = (node?: HTMLElement) => node?.closest<HTMLElement>('[data-cf-block]') ?? undefined
  const contentWidth = (node: HTMLElement) => {
    const parent = node.parentElement
    if (!parent) return 1
    const style = win.getComputedStyle(parent)
    return Math.max(1, parent.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight))
  }
  function label(node: HTMLElement) {
    if (node.tagName === 'IMG') return node.getAttribute('alt')?.trim().slice(0, 60) || 'Image'
    const heading = node.matches('h1,h2,h3,h4,h5,h6') ? node : node.querySelector('h1,h2,h3,h4,h5,h6')
    const text = (heading?.textContent || node.textContent || '').replace(/\s+/g, ' ').trim()
    return text.slice(0, 60) || node.tagName.toLowerCase()
  }

  function inspect(node: HTMLElement): CanvasSelection {
    const target = styleTarget(node)
    const view = target ?? node
    const style = win.getComputedStyle(view)
    let background = style.backgroundColor
    for (let up = view.parentElement; up && clear(background); up = up.parentElement)
      background = win.getComputedStyle(up).backgroundColor
    const textId = node.dataset.cfText
    const text = textId ? texts.get(textId) : undefined
    const id = target?.dataset.cfEl
    const block = blockOf(node)
    return {
      id: textId ?? id ?? '',
      name: label(node),
      ...(text && { text: { id: textId!, value: edits.copy[textId!] ?? text.value } }),
      ...(target && {
        element: {
          id: id!,
          tag: target.tagName.toLowerCase(),
          inline: style.display === 'inline' && !/^(IMG|VIDEO)$/.test(target.tagName),
          gradient: /gradient\(/.test(style.backgroundImage) && !/url\(/.test(style.backgroundImage),
          hasParent: Boolean(styleTarget(target.parentElement ?? undefined)),
        },
      }),
      ...(block && { block: { id: block.dataset.cfBlock!, group: block.dataset.cfGroup! } }),
      size: Math.round(parseFloat(style.fontSize)) || 16,
      width: limit(Math.round((100 * view.offsetWidth) / contentWidth(view)), 1, 100),
      color: hex(style.color),
      background: clear(background) ? '#ffffff' : hex(background),
      align: style.textAlign,
    }
  }

  function position() {
    const target = styleTarget(chosen)
    const block = blockOf(chosen)
    const pin = (node: HTMLElement, box: DOMRect | undefined, left: boolean) => {
      node.hidden = !box || box.bottom < 0 || box.top > win.innerHeight || !box.width
      if (node.hidden || !box) return
      node.style.left = limit(left ? box.left : box.right - 14, 1, win.innerWidth - 30) + 'px'
      node.style.top = limit(left ? box.top : box.top + box.height / 2 - 14, 1, win.innerHeight - 30) + 'px'
    }
    pin(resize, target?.getBoundingClientRect(), false)
    pin(move, block?.getBoundingClientRect(), true)
  }

  let painted = noEdits()
  function paint(next: BundleEdits) {
    for (const [id, { node, lead, value, trail }] of texts) {
      if (node === typing) continue
      const content = lead + (next.copy[id] ?? value) + trail
      if (node.textContent !== content || node.children.length) node.textContent = content
    }
    for (const id of new Set([...Object.keys(painted.styles), ...Object.keys(next.styles)])) {
      const entry = styled.get(id)
      for (const node of entry?.nodes ?? []) {
        if (entry!.css === null) node.removeAttribute('style')
        else node.setAttribute('style', entry!.css)
        for (const [name, value] of styleDeclarations(next.styles[id] ?? {}, node.tagName.toLowerCase()))
          node.style.setProperty(name, value, 'important')
      }
    }
    for (const [id, group] of groups) {
      const before = painted.order[id] ?? group.ids
      const after = next.order[id] ?? group.ids
      if (before.join() === after.join()) continue
      const parent = group.nodes.get(group.ids[0])!.parentNode!
      for (const block of after) parent.insertBefore(group.nodes.get(block)!, group.anchor)
    }
    painted = next
  }
  function report() {
    options.onSelect(chosen && inspect(chosen))
    position()
  }
  function select(node?: HTMLElement) {
    if (node === chosen) return
    chosen?.removeAttribute('data-cf-chosen')
    chosen = node
    chosen?.setAttribute('data-cf-chosen', '')
    report()
  }
  function commit(next: BundleEdits, key?: string) {
    edits = next
    paint(edits)
    options.onChange(edits, key)
    report()
  }

  /** Visible text without the capitalization or spacing that page styles apply. */
  function read(node: HTMLElement, original: string) {
    const parts: string[] = []
    const walk = (parent: Node) => {
      for (const child of parent.childNodes) {
        if (child.nodeName === 'BR') parts.push('\n')
        else if (child.nodeType === 3) parts.push(child.nodeValue ?? '')
        else walk(child)
      }
    }
    walk(node)
    let text = parts.join('').replace(/\r\n?/g, '\n')
    if (!original.includes('\u00a0')) text = text.replace(/\u00a0/g, ' ')
    if (!win.getComputedStyle(node).whiteSpace.startsWith('pre')) text = text.replace(/[ \t\n\f\r]+/g, ' ')
    return text.match(edge)![2].slice(0, textLimit).toWellFormed()
  }
  for (const [id, { node, value }] of texts) {
    node.contentEditable = 'plaintext-only'
    node.spellcheck = true
    node.addEventListener('focus', () => select(node), { signal })
    node.addEventListener(
      'input',
      () => {
        typing = node
        commit(withCopy(edits, id, read(node, value), value), 'copy-' + id)
      },
      { signal },
    )
    node.addEventListener(
      'blur',
      () => {
        typing = undefined
        if (!destroyed) paint(edits)
      },
      { signal },
    )
  }

  // Nothing on the page may act. Links, forms, menus and media controls only select.
  const block = (event: Event) => event.preventDefault()
  for (const type of ['auxclick', 'submit', 'dragstart', 'dragover', 'drop', 'contextmenu'])
    doc.addEventListener(type, block, { signal, capture: true })
  doc.addEventListener(
    'mousedown',
    (event) => {
      if ((event.target as Element).closest('input,select,textarea,video,audio')) event.preventDefault()
    },
    { signal, capture: true },
  )
  doc.addEventListener(
    'click',
    (event) => {
      event.preventDefault()
      const node = event.target as HTMLElement
      if (node.closest('.cf-handle')) return
      select(node.closest<HTMLElement>('[data-cf-text],[data-cf-el]') ?? undefined)
    },
    { signal, capture: true },
  )
  doc.addEventListener(
    'keydown',
    (event) => {
      if (event.isComposing) return
      const key = event.key.toLowerCase()
      const active = doc.activeElement as HTMLElement | null
      if ((event.ctrlKey || event.metaKey) && (key === 'z' || key === 'y')) {
        event.preventDefault()
        active?.blur()
        options.onHistory(key === 'y' || event.shiftKey ? 'redo' : 'undo')
      } else if (event.key === 'Enter' || event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        active?.blur()
      } else if (event.key === ' ' && active?.closest('button,summary') && active.isContentEditable) {
        // Buttons treat Space as a click, so insert it as text.
        event.preventDefault()
        doc.execCommand('insertText', false, ' ')
      }
    },
    { signal, capture: true },
  )

  let frame = 0
  function gesture(
    button: HTMLElement,
    start: (event: PointerEvent) => ((event: PointerEvent) => BundleEdits) | void,
  ) {
    button.addEventListener(
      'pointerdown',
      (event) => {
        if (!event.isPrimary || event.button !== 0) return
        event.preventDefault()
        ;(doc.activeElement as HTMLElement | null)?.blur()
        const track = start(event)
        if (!track) return
        let next: BundleEdits | undefined
        const local = new AbortController()
        button.setPointerCapture(event.pointerId)
        const finish = (save: boolean) => {
          if (local.signal.aborted) return
          local.abort()
          win.cancelAnimationFrame(frame)
          for (const node of all('drop')) node.removeAttribute('data-cf-drop')
          if (save && next && next !== edits) commit(next)
          else {
            paint(edits)
            position()
          }
        }
        button.addEventListener('pointermove', (moved) => void (next = track(moved)), {
          signal: local.signal,
        })
        button.addEventListener(
          'pointerup',
          (last) => {
            // The page may have scrolled under a still pointer since the last move.
            if (next) next = track(last)
            finish(true)
          },
          { signal: local.signal },
        )
        button.addEventListener('pointercancel', () => finish(false), { signal: local.signal })
        button.addEventListener('lostpointercapture', () => finish(false), { signal: local.signal })
      },
      { signal },
    )
  }
  gesture(resize, (event) => {
    const info = chosen && inspect(chosen)
    const node = styleTarget(chosen)
    if (!info?.element || !node) return
    const { id, inline } = info.element
    const width = node.getBoundingClientRect().width
    const basis = contentWidth(node)
    return (moved) => {
      const percent = limit(Math.round((100 * (width + moved.clientX - event.clientX)) / basis), 20, 100)
      const next = withStyle(edits, id, { width: percent, ...(inline && { inline: true as const }) })
      paint(next)
      position()
      return next
    }
  })
  gesture(move, (event) => {
    const node = blockOf(chosen)
    if (!node) return
    const id = node.dataset.cfBlock!
    const key = node.dataset.cfGroup!
    const { ids, nodes } = groups.get(key)!
    const rest = orderOf(key)
      .filter((item) => item !== id)
      .map((item) => nodes.get(item)!)
    const [a, b] = orderOf(key).map((item) => nodes.get(item)!.getBoundingClientRect())
    const across = b.left >= a.right - 1
    const point = { x: event.clientX, y: event.clientY }
    let index = orderOf(key).indexOf(id)
    const place = () => {
      index = rest.filter((item) => {
        const box = item.getBoundingClientRect()
        return across ? point.x > box.left + box.width / 2 : point.y > box.top + box.height / 2
      }).length
      for (const item of rest) item.removeAttribute('data-cf-drop')
      const target = rest[index] ?? rest.at(-1)
      if (target) target.dataset.cfDrop = index === rest.length ? 'after' : 'before'
    }
    const scroll = () => {
      const step = point.y < 40 ? -12 : point.y > win.innerHeight - 40 ? 12 : 0
      if (step) {
        win.scrollBy(0, step)
        place()
      }
      frame = win.requestAnimationFrame(scroll)
    }
    let scrolling = false
    return (moved) => {
      // Wait for a real drag, because the grip often starts beside the top edge.
      if (!scrolling) frame = win.requestAnimationFrame(scroll)
      scrolling = true
      point.x = moved.clientX
      point.y = moved.clientY
      place()
      return withMove(edits, key, ids, id, index)
    }
  })

  const observer = new ResizeObserver(position)
  observer.observe(doc.body)
  win.addEventListener('scroll', position, { signal, passive: true, capture: true })
  win.addEventListener('resize', () => (chosen ? report() : position()), { signal })
  paint(edits)

  return {
    /** Shows edits made in the side panel, or by undo and redo. */
    update(next: BundleEdits) {
      if (next === edits) return
      edits = next
      paint(edits)
      if (chosen) report()
    },
    originalText: (id: string) => texts.get(id)?.value ?? '',
    move(id: string, group: string, to: number) {
      commit(withMove(edits, group, groups.get(group)!.ids, id, to))
      groups.get(group)!.nodes.get(id)!.scrollIntoView({ block: 'center' })
    },
    /** Sections around the selection, or the largest movable group on the page. */
    sections(group?: string): { group: string; list: CanvasSection[] } | undefined {
      const key = group ?? [...groups].sort((a, b) => b[1].ids.length - a[1].ids.length)[0]?.[0]
      if (!key || !groups.has(key)) return
      return {
        group: key,
        list: orderOf(key).map((id) => ({ id, name: label(groups.get(key)!.nodes.get(id)!) })),
      }
    },
    selectElement(id: string) {
      const node = styled.get(id)?.nodes[0]
      if (!node) return
      select(node)
      node.scrollIntoView({ block: 'nearest' })
    },
    selectParent() {
      const parent = styleTarget(styleTarget(chosen)?.parentElement ?? undefined)
      if (parent) select(parent)
    },
    reveal(on: boolean) {
      doc.documentElement.toggleAttribute('data-cf-reveal', on)
      position()
    },
    destroy() {
      destroyed = true
      abort.abort()
      win.cancelAnimationFrame(frame)
      observer.disconnect()
      tools.remove()
      resize.remove()
      move.remove()
    },
  }
}
export type BundleCanvas = ReturnType<typeof mountBundleCanvas>
