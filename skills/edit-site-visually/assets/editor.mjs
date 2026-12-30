// SPDX-License-Identifier: Apache-2.0
import { validateDraft, propose, move } from './model.mjs'

const selector = '[data-edit],[data-style],[data-block]'
const properties = ['font-size', 'width', 'color', 'background-color', 'text-align', 'display', 'box-sizing']
const idOf = (el) => el.dataset.edit ?? el.dataset.style ?? el.dataset.block
const hex = (str) => {
  const values = str.match(/\d+/g)
  return values?.length >= 3
    ? '#' +
        values
          .slice(0, 3)
          .map((n) => Number(n).toString(16).padStart(2, '0'))
          .join('')
    : '#000000'
}

export function mountEditor({ root, panel, manifest, initial, canEdit, onDraft, suggest }) {
  if (canEdit !== true) throw Error('An authenticated editor session is required')
  if (!root || !panel || root.contains(panel) || panel.contains(root) || panel.childNodes.length)
    throw Error('Provide separate preview and empty inspector elements')
  const blank = { copy: {}, styles: {}, order: manifest.order }
  let draft = validateDraft(manifest, initial ?? blank)
  const nodes = [...root.querySelectorAll(selector)]
  const blocks = [...root.querySelectorAll('[data-block]')]
  const ids = new Set(nodes.map(idOf))
  const blockMap = new Map(blocks.map((el) => [el.dataset.block, el]))
  const parent = blocks[0]?.parentElement
  if (
    !nodes.length ||
    nodes.some(
      (el) =>
        ![el.dataset.edit, el.dataset.style, el.dataset.block]
          .filter((x) => x !== undefined)
          .every((id) => id === idOf(el)) ||
        !(
          manifest.styles.includes(idOf(el)) ||
          el.hasAttribute('data-edit') ||
          el.hasAttribute('data-block')
        ) ||
        (el.hasAttribute('data-edit') &&
          (el.children.length ||
            !Object.hasOwn(manifest.text, idOf(el)) ||
            !/^(P|DIV|SPAN|H[1-6]|A|STRONG|B|EM|SMALL|LABEL|LI|BLOCKQUOTE|FIGCAPTION|SUMMARY|BUTTON|TD|TH|TIME)$/.test(
              el.tagName,
            ))) ||
        el.closest('script,style,template,iframe,svg,math,noscript,[contenteditable]'),
    ) ||
    ![...Object.keys(manifest.text), ...manifest.styles].every((id) => ids.has(id)) ||
    Object.keys(manifest.text).some((id) => !nodes.some((el) => el.dataset.edit === id)) ||
    blocks.length !== manifest.order.length ||
    !manifest.order.every((id) => blockMap.has(id)) ||
    blocks.some(
      (el, i) =>
        el.parentElement !== parent ||
        el.dataset.block !== manifest.order[i] ||
        (i && blocks[i - 1].nextElementSibling !== el),
    )
  )
    throw Error('Preview elements do not match this page manifest')
  const original = nodes.map((el) => ({
    el,
    text: el.textContent,
    tab: el.getAttribute('tabindex'),
    css: properties.map((key) => [key, el.style.getPropertyValue(key), el.style.getPropertyPriority(key)]),
    inline: getComputedStyle(el).display === 'inline',
  }))
  const anchor = blocks.length ? blocks.at(-1).nextSibling : null
  function paint(state) {
    for (const { el, text, css, inline } of original) {
      const id = idOf(el)
      if (el.hasAttribute('data-edit')) el.textContent = state.copy[id] ?? text
      for (const [key, value, priority] of css) el.style.setProperty(key, value, priority)
      const style = state.styles[id] || {}
      if (style.fontSize) el.style.fontSize = style.fontSize + 'px'
      if (style.width) {
        el.style.width = style.width + '%'
        el.style.boxSizing = 'border-box'
        if (inline) el.style.display = 'inline-block'
      }
      if (style.color) el.style.color = style.color
      if (style.background) el.style.backgroundColor = style.background
      if (style.align) el.style.textAlign = style.align
    }
    if (state.order.some((id, i) => blocks[i]?.dataset.block !== id))
      for (const id of state.order) parent.insertBefore(blockMap.get(id), anchor)
    blocks.splice(0, blocks.length, ...state.order.map((id) => blockMap.get(id)))
  }

  const controller = new AbortController()
  const listen = (el, type, fn, options = {}) =>
    el.addEventListener(type, fn, { ...options, signal: controller.signal })
  const make = (parent, tag, text, attrs = {}) => {
    const el = document.createElement(tag)
    Object.assign(el, attrs)
    el.textContent = text
    parent.append(el)
    return el
  }
  const button = (parent, label, fn) => {
    const el = make(parent, 'button', label, { type: 'button' })
    listen(el, 'click', fn)
    return el
  }
  const row = () => make(panel, 'div', '', { className: 've-row' })
  const field = (parent, label, type, attrs = {}) => {
    const wrap = make(parent, 'label', label)
    return make(wrap, 'input', '', { type, ...attrs })
  }
  let current,
    editing,
    originalText,
    gesture,
    candidate,
    generation = 0,
    destroyed = false
  const past = [],
    future = []
  root.classList.add('ve-site')
  panel.classList.add('ve-panel')
  const tools = row()
  const undo = button(tools, 'Undo', () => step(past, future))
  const redo = button(tools, 'Redo', () => step(future, past))
  const name = make(panel, 'strong', '')
  const status = make(panel, 'div', '', { role: 'status', className: 've-status' })
  const pick = row()
  const section = button(pick, 'Select section', () => select(current.closest('[data-block]')))
  const up = button(pick, 'Move up', () => shift(-1))
  const down = button(pick, 'Move down', () => shift(1))
  const styleFields = row()
  const size = field(styleFields, 'Text size (px)', 'number', { min: '10', max: '144' })
  const width = field(styleFields, 'Width (%)', 'number', { min: '20', max: '100' })
  const ink = field(styleFields, 'Text', 'color')
  const bg = field(styleFields, 'Fill', 'color')
  const alignment = make(make(styleFields, 'label', 'Align'), 'select', '')
  for (const option of ['left', 'center', 'right']) make(alignment, 'option', option, { value: option })
  for (const [control, key] of [
    [size, 'fontSize'],
    [width, 'width'],
    [ink, 'color'],
    [bg, 'background'],
    [alignment, 'align'],
  ])
    listen(control, 'change', () =>
      attempt(() =>
        commit(
          propose(manifest, draft, idOf(current), {
            style: { [key]: control.type === 'number' ? control.valueAsNumber : control.value },
          }),
        ),
      ),
    )
  button(styleFields, 'Reset style', () => {
    const next = structuredClone(draft)
    delete next.styles[idOf(current)]
    commit(next)
  })
  const ai = row()
  const prompt = field(ai, 'Ask AI about this selection', 'text', {
    maxLength: 1200,
    placeholder: 'Make this headline shorter',
  })
  const ask = button(ai, 'Suggest', async () => {
    if (!suggest || !prompt.value.trim()) return
    const id = idOf(current)
    const turn = ++generation
    status.textContent = 'Preparing a suggestion…'
    ask.disabled = true
    try {
      const patch = await suggest({
        id,
        prompt: prompt.value.trim(),
        ...(current.hasAttribute('data-edit') && { text: current.textContent }),
        style: { ...draft.styles[id] },
      })
      if (turn !== generation) return
      candidate = propose(manifest, draft, id, patch)
      paint(candidate)
      status.textContent = 'Private preview. Apply to the draft or discard.'
      sync()
    } catch {
      if (turn === generation) status.textContent = 'Suggestion unavailable. Try another instruction.'
    } finally {
      if (turn === generation) ask.disabled = false
    }
  })
  const confirm = row()
  button(confirm, 'Apply suggestion', () => commit(candidate))
  button(confirm, 'Discard', () => {
    cancel()
    paint(draft)
    sync()
  })
  const drag = make(panel, 'button', '↕', {
    type: 'button',
    title: 'Drag section',
    className: 've-grip ve-drag',
  })
  const resize = make(panel, 'button', '↔', {
    type: 'button',
    title: 'Resize width',
    className: 've-grip ve-resize',
  })
  for (const el of [drag, resize]) {
    el.setAttribute('aria-label', el.title)
    el.tabIndex = -1
  }
  function cancel() {
    generation++
    ask.disabled = false
    candidate = undefined
    status.textContent = ''
  }
  function position() {
    const block = current.closest('[data-block]')
    for (const [handle, target] of [
      [drag, block],
      [resize, current],
    ]) {
      const box = target?.getBoundingClientRect()
      handle.hidden =
        !!candidate ||
        !box ||
        box.bottom < 0 ||
        box.top > innerHeight ||
        (handle === resize ? !manifest.styles.includes(idOf(current)) : blocks.length < 2)
      if (handle.hidden) continue
      if (box.bottom < 34 || box.top > innerHeight - 34) {
        handle.hidden = true
        continue
      }
      const right = handle === resize
      handle.style.left = Math.max(2, Math.min(innerWidth - 36, right ? box.right - 18 : box.left + 3)) + 'px'
      handle.style.top =
        Math.max(2, Math.min(innerHeight - 36, right ? box.top + box.height / 2 - 17 : box.top + 3)) + 'px'
    }
  }
  function sync() {
    const id = idOf(current)
    const style = getComputedStyle(current)
    const block = current.closest('[data-block]')
    const index = blocks.indexOf(block)
    name.textContent = current.dataset.label || id
    undo.disabled = !past.length || !!candidate
    redo.disabled = !future.length || !!candidate
    pick.hidden = !block || !!candidate
    section.hidden = block === current
    up.disabled = index < 1
    down.disabled = index === blocks.length - 1
    styleFields.hidden = !manifest.styles.includes(id) || !!candidate
    size.value = Math.round(parseFloat(style.fontSize))
    width.value =
      draft.styles[id]?.width ??
      Math.round(
        (100 * current.getBoundingClientRect().width) / Math.max(1, current.parentElement.clientWidth),
      )
    ink.value = hex(style.color)
    bg.value = hex(style.backgroundColor)
    alignment.value = draft.styles[id]?.align || style.textAlign
    ai.hidden = !suggest || !!candidate
    confirm.hidden = !candidate
    position()
  }
  function select(el) {
    if (!el || candidate || gesture) return
    cancel()
    current?.removeAttribute('data-ve-selected')
    if (current !== el) prompt.value = ''
    current = el
    current.setAttribute('data-ve-selected', '')
    sync()
  }
  function emit() {
    paint(draft)
    sync()
    onDraft?.(structuredClone(draft))
  }
  function commit(next) {
    next = validateDraft(manifest, next)
    cancel()
    if (JSON.stringify(next) === JSON.stringify(draft)) {
      paint(draft)
      sync()
      return
    }
    past.push(draft)
    if (past.length > 50) past.shift()
    future.length = 0
    draft = next
    emit()
  }
  function step(from, to) {
    if (!from.length || candidate || editing || gesture) return
    cancel()
    to.push(draft)
    draft = from.pop()
    emit()
  }
  function shift(delta) {
    const block = current.closest('[data-block]')
    commit(move(manifest, draft, block.dataset.block, blocks.indexOf(block) + delta))
  }
  function attempt(fn) {
    try {
      fn()
    } catch (e) {
      paint(draft)
      sync()
      status.textContent = e.message
    }
  }
  function endTyping(save) {
    if (!editing) return
    const el = editing
    const text = el.innerText.replace(/\r\n/g, '\n')
    editing = undefined
    el.removeAttribute('contenteditable')
    if (save && text !== originalText) attempt(() => commit(propose(manifest, draft, idOf(el), { text })))
    else {
      paint(draft)
      sync()
    }
  }
  function begin(el) {
    if (!el || candidate || editing === el || gesture) return
    endTyping(true)
    select(el)
    if (el.hasAttribute('data-edit')) {
      editing = el
      el.setAttribute('contenteditable', 'plaintext-only')
      if (el.contentEditable !== 'plaintext-only') {
        endTyping(false)
        status.textContent = 'Use a browser that supports plain text editing.'
        return
      }
      originalText = el.innerText
      el.focus({ preventScroll: true })
      const range = document.createRange()
      range.selectNodeContents(el)
      const selection = window.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
    }
  }
  for (const el of nodes) el.tabIndex = 0
  listen(
    root,
    'click',
    (event) => {
      event.preventDefault()
      event.stopImmediatePropagation()
      const el = event.target.closest(selector)
      if (el && root.contains(el)) begin(el)
    },
    { capture: true },
  )
  listen(root, 'submit', (event) => event.preventDefault(), { capture: true })
  listen(root, 'focusout', (event) => {
    if (event.target === editing) endTyping(true)
  })
  listen(root, 'keydown', (event) => {
    if (event.isComposing) return
    if (editing && ['Enter', 'Escape'].includes(event.key)) {
      event.preventDefault()
      event.stopPropagation()
      endTyping(event.key === 'Enter')
    } else if (event.key === 'Enter' && nodes.includes(event.target)) {
      event.preventDefault()
      begin(event.target)
    }
  })
  listen(root, 'dragover', (event) => event.preventDefault())
  listen(root, 'drop', (event) => event.preventDefault())
  for (const handle of [drag, resize]) {
    listen(handle, 'pointerdown', (event) => {
      if (gesture || candidate || event.button !== 0) return
      event.preventDefault()
      endTyping(true)
      const el = handle === resize ? current : current.closest('[data-block]')
      if (!el) return
      const rect = el.getBoundingClientRect()
      const parent = el.parentElement
      const style = getComputedStyle(parent)
      const basis = parent.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      gesture = { handle, el, basis, rect, x: event.clientX, pointer: event.pointerId }
      handle.setPointerCapture(event.pointerId)
      cancel()
    })
    listen(handle, 'pointermove', (event) => {
      if (gesture?.pointer !== event.pointerId) return
      const { el, basis, rect, x } = gesture
      if (handle === resize) {
        if (basis <= 0) return
        const width = Math.max(
          20,
          Math.min(100, Math.round(((rect.width + event.clientX - x) * 100) / basis)),
        )
        gesture.next = propose(manifest, draft, idOf(el), { style: { width } })
        paint(gesture.next)
        status.textContent = 'Width ' + width + '%'
        position()
      } else {
        const rest = blocks.filter((b) => b !== el)
        const before = rest.find((b) => {
          const box = b.getBoundingClientRect()
          return event.clientY < box.top + box.height / 2
        })
        for (const block of blocks) block.removeAttribute('data-ve-drop')
        ;(before || rest.at(-1)).dataset.veDrop = before ? 'before' : 'after'
        gesture.next = move(manifest, draft, idOf(el), before ? rest.indexOf(before) : rest.length)
      }
    })
    const finish = (event) => {
      if (gesture?.pointer !== event.pointerId) return
      const next = gesture.next
      gesture = undefined
      for (const block of blocks) block.removeAttribute('data-ve-drop')
      if (next && event.type === 'pointerup') commit(next)
      else {
        paint(draft)
        sync()
      }
    }
    for (const name of ['pointercancel', 'lostpointercapture', 'pointerup']) listen(handle, name, finish)
  }
  listen(window, 'resize', position)
  listen(window, 'scroll', position, { capture: true, passive: true })
  paint(draft)
  select(nodes[0])
  return {
    snapshot() {
      endTyping(true)
      return structuredClone(draft)
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      controller.abort()
      cancel()
      endTyping(false)
      paint(blank)
      for (const { el, tab } of original) {
        el.removeAttribute('data-ve-selected')
        el.removeAttribute('data-ve-drop')
        if (tab === null) el.removeAttribute('tabindex')
        else el.setAttribute('tabindex', tab)
      }
      root.classList.remove('ve-site')
      panel.classList.remove('ve-panel')
      panel.replaceChildren()
    },
  }
}
