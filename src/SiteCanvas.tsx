import { useLayoutEffect, useRef, useState } from 'react'
import { renderWebsite, type WebsiteDraft } from './website-template'
import { isVisualId } from './site-visual'
import { designText, moveBlock, setText, styleEdit } from './site-design'

export type Sample = {
  id: string
  size: number
  width: number
  color: string
  background: string
  block?: string
}
type Props = {
  draft: WebsiteDraft
  selection: string
  enabled: boolean
  select: (id: string) => void
  sample: (value: Sample) => void
  change: (d: WebsiteDraft, key?: string) => void
  jump: number
}
const marked = '[data-edit],[data-style],[data-block]'
const keyOf = (e: HTMLElement) => e.dataset.edit || e.dataset.style || e.dataset.block || ''
const toolsCSS = [
  marked
    .split(',')
    .map((s) => s + ':hover:not(:has(:hover))')
    .join(',') + '{outline:2px dashed #8578ff;outline-offset:1px;cursor:pointer}',
  '[data-edit][contenteditable]{cursor:text;user-select:text}',
  '[data-chosen]{outline:2px solid #7454f5!important;outline-offset:2px}',
  '[data-drop]{box-shadow:inset 0 5px #7557ff!important}',
  '[data-drop="after"]{box-shadow:inset 0 -5px #7557ff!important}',
  '.design-handle{position:fixed;z-index:1000;border:1px solid #fff;padding:0;display:grid;place-items:center;width:26px;height:26px;font:700 17px/1 system-ui;background:#6443df;color:#fff;border-radius:8px;cursor:ew-resize;user-select:none;touch-action:none;box-shadow:0 1px 5px #26126155}',
  '.design-handle[hidden]{display:none}.design-handle[data-move]{cursor:grab;width:34px;font-size:19px}',
].join('\n')
function hex(rgb: string) {
  const parts = rgb.match(/\d+/g) ?? []
  return parts.length >= 3
    ? '#' +
        parts
          .slice(0, 3)
          .map((c) => Number(c).toString(16).padStart(2, '0'))
          .join('')
    : '#ffffff'
}
function inspect(node: HTMLElement): Sample {
  const win = node.ownerDocument.defaultView!
  const style = win.getComputedStyle(node)
  let bg = style.backgroundColor
  for (let p = node.parentElement; p && bg === 'rgba(0, 0, 0, 0)'; p = p.parentElement)
    bg = win.getComputedStyle(p).backgroundColor
  return {
    id: keyOf(node),
    size: Math.round(parseFloat(style.fontSize)),
    width: Math.min(
      100,
      Math.round((100 * node.offsetWidth) / (node.parentElement?.clientWidth || node.offsetWidth || 1)),
    ),
    color: hex(style.color),
    background: hex(bg),
    block: node.closest<HTMLElement>('[data-block]')?.dataset.block,
  }
}

// Only the first-party, escaped template belongs in this frame. It has no script or form capability.
export default function SiteCanvas(props: Props) {
  const frame = useRef<HTMLIFrameElement>(null)
  const latest = useRef(props)
  const scroll = useRef(0)
  const jumped = useRef(0)
  const inline = useRef<WebsiteDraft | undefined>(undefined)
  const [frameDoc, setDoc] = useState<Document>()
  const [html, render] = useState(() => renderWebsite(props.draft, { editable: true }))
  useLayoutEffect(() => {
    latest.current = props
  }, [props])
  useLayoutEffect(() => {
    // Preserve the caret while the preview itself is the source of each keystroke.
    if (inline.current !== props.draft) {
      inline.current = undefined
      render(renderWebsite(props.draft, { editable: true }))
    }
  }, [props.draft])
  useLayoutEffect(() => {
    const doc = frameDoc!
    if (!doc || !doc.defaultView || !doc.body) return
    const win = doc.defaultView
    const style = doc.createElement('style')
    style.textContent = toolsCSS
    doc.head.appendChild(style)
    const nodes = Array.from(doc.querySelectorAll<HTMLElement>(marked))
    const enabled = () => latest.current.enabled
    function handle(title: string, text: string) {
      const el = doc.createElement('button')
      el.type = 'button'
      el.className = 'design-handle'
      el.hidden = true
      el.title = title
      el.setAttribute('aria-label', title)
      el.textContent = text
      el.tabIndex = -1
      doc.body.appendChild(el)
      return el
    }
    const resize = handle('Drag to resize', '↔')
    const move = handle('Drag section', '⠿')
    move.dataset.move = ''
    const selected = () => doc.querySelector<HTMLElement>('[data-chosen]')
    function pin(button: HTMLElement, box: DOMRect, left: boolean) {
      button.hidden = box.bottom < 0 || box.top > win.innerHeight
      button.style.left =
        Math.max(1, Math.min(win.innerWidth - (left ? 37 : 29), left ? box.left : box.right - 12)) + 'px'
      button.style.top =
        Math.max(1, Math.min(win.innerHeight - 28, left ? box.top : box.top + box.height / 2 - 13)) + 'px'
    }
    function position() {
      scroll.current = win.scrollY
      const node = selected()
      if (!enabled() || !node) {
        resize.hidden = move.hidden = true
        return
      }
      pin(resize, node.getBoundingClientRect(), false)
      const block = node.closest<HTMLElement>('[data-block]')
      if (block) pin(move, block.getBoundingClientRect(), true)
      else move.hidden = true
    }
    function redraw() {
      const { selection, sample } = latest.current
      selected()?.removeAttribute('data-chosen')
      const node = nodes.find((el) => keyOf(el) === selection)
      if (node && enabled()) {
        node.dataset.chosen = ''
        sample(inspect(node))
      }
      position()
    }
    const abort = new AbortController()
    const options = { signal: abort.signal }
    const blocked = (e: Event) => e.preventDefault()
    doc.addEventListener(
      'click',
      (e) => {
        const target = e.target as HTMLElement
        if (target.closest('a,button,label')) e.preventDefault()
        if (!enabled()) return
        const el = target.closest<HTMLElement>(marked)
        if (el && isVisualId(keyOf(el))) latest.current.select(keyOf(el))
      },
      options,
    )
    doc.addEventListener('drop', blocked, options)
    doc.addEventListener('dragstart', blocked, options)
    for (const node of nodes) {
      const id = node.dataset.edit
      if (!id || !isVisualId(id)) continue
      node.contentEditable = 'plaintext-only'
      node.addEventListener(
        'focus',
        () => {
          if (enabled()) latest.current.select(id)
        },
        options,
      )
      node.addEventListener(
        'keydown',
        (e) => {
          if (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey && !e.isComposing)) {
            e.preventDefault()
            node.blur()
          }
        },
        options,
      )
      node.addEventListener(
        'input',
        () => {
          const { draft, change } = latest.current
          const field = designText(draft, id)
          if (!enabled() || !field) return
          const raw = node.innerText.replace(/\r/g, '').replace(/\n$/, '')
          const next = setText(draft, id, raw)
          if (raw.length > field.limit) node.textContent = raw.slice(0, field.limit)
          inline.current = next
          change(next, 'inline-' + id)
          position()
        },
        options,
      )
      node.addEventListener(
        'blur',
        () => {
          if (inline.current) {
            inline.current = undefined
            const next = latest.current.draft
            win.requestAnimationFrame(() => {
              if (
                !inline.current &&
                latest.current.draft === next &&
                !doc.activeElement?.hasAttribute('data-edit')
              )
                render(renderWebsite(next, { editable: true }))
            })
          }
        },
        options,
      )
    }
    const observe = new ResizeObserver(position)
    observe.observe(doc.body)
    win.addEventListener('scroll', position, options)
    win.addEventListener('resize', position, options)
    doc.addEventListener('design-refresh', redraw, options)
    let raf = 0
    for (const button of [move, resize]) {
      button.addEventListener(
        'pointerdown',
        (e) => {
          const node = selected()
          if (!enabled() || !node || !e.isPrimary || e.button !== 0) return
          e.preventDefault()
          const { draft, change } = latest.current
          const block = node.closest<HTMLElement>('[data-block]')
          const id = keyOf(node)
          const list = Array.from(doc.querySelectorAll<HTMLElement>('main > [data-block]'))
          const width = node.parentElement?.clientWidth || 1
          const from = draft.visual?.styles?.[id]?.width ?? inspect(node).width
          const old = node.style.cssText
          let percent = from,
            index = -1,
            mark: HTMLElement | undefined,
            y = e.clientY
          button.setPointerCapture(e.pointerId)
          function track() {
            if (!block) return
            const rest = list.filter((el) => el !== block)
            index = rest.filter((el) => {
              const b = el.getBoundingClientRect()
              return y > b.top + b.height / 2
            }).length
            mark?.removeAttribute('data-drop')
            mark = rest[index] ?? rest.at(-1)
            if (mark) mark.dataset.drop = index === rest.length ? 'after' : 'before'
            const step = y < 40 ? -12 : y > win.innerHeight - 40 ? 12 : 0
            if (step) win.scrollBy(0, step)
            raf = win.requestAnimationFrame(track)
          }
          button.onpointermove = (ev) => {
            if (button === move) {
              y = ev.clientY
              if (!raf) track()
              return
            }
            percent = Math.min(100, Math.max(20, Math.round(from + (100 * (ev.clientX - e.clientX)) / width)))
            node.style.setProperty('width', percent + '%', 'important')
            node.style.setProperty('max-width', '100%', 'important')
            node.style.setProperty('display', 'block', 'important')
            position()
          }
          const finish = (commit: boolean) => {
            button.onpointermove = button.onpointerup = button.onlostpointercapture = null
            win.cancelAnimationFrame(raf)
            raf = 0
            mark?.removeAttribute('data-drop')
            node.style.cssText = old
            if (commit && enabled() && draft === latest.current.draft) {
              if (button === resize && percent !== from) change(styleEdit(draft, id, { width: percent }))
              if (button === move && block && index >= 0)
                change(moveBlock(draft, block.dataset.block!, index))
            }
            position()
          }
          button.onpointerup = () => finish(true)
          button.onlostpointercapture = () => finish(false)
        },
        options,
      )
    }
    win.scrollTo(0, scroll.current)
    redraw()
    return () => {
      win.cancelAnimationFrame(raf)
      abort.abort()
      observe.disconnect()
      style.remove()
      resize.remove()
      move.remove()
    }
  }, [frameDoc])
  useLayoutEffect(() => {
    if (!frameDoc) return
    frameDoc.dispatchEvent(new Event('design-refresh'))
  }, [props.selection, props.enabled, frameDoc])
  useLayoutEffect(() => {
    if (!frameDoc || jumped.current === props.jump) return
    const element = frameDoc.querySelector('[data-chosen]')
    if (element) {
      jumped.current = props.jump
      element.scrollIntoView({ block: 'center' })
    }
  }, [props.jump, frameDoc])
  return (
    <iframe
      ref={frame}
      title="Website draft preview"
      srcDoc={html}
      sandbox="allow-same-origin"
      inert={!props.enabled}
      onLoad={() => setDoc(frame.current?.contentDocument ?? undefined)}
    />
  )
}
