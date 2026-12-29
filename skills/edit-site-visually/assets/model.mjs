// SPDX-License-Identifier: Apache-2.0
// Runs in Workers, Node and browsers. Build the manifest from the trusted template.
function check(ok, message) {
  if (!ok) throw new TypeError(message)
}
function object(value) {
  return (
    !!value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
}
function fields(value, allowed) {
  check(object(value) && Object.keys(value).every((k) => allowed.includes(k)), 'Unexpected edit fields')
}
const safeId = (id) =>
  typeof id === 'string' && /^[a-zA-Z][a-zA-Z0-9_.-]{0,95}$/.test(id) && !Object.hasOwn(Object.prototype, id)
export function validateManifest(manifest) {
  fields(manifest, ['text', 'styles', 'order'])
  const { text, styles, order } = manifest
  check(object(text), 'Text limits required')
  for (const [id, limit] of Object.entries(text))
    check(safeId(id) && Number.isInteger(limit) && limit > 0 && limit <= 10000, 'Invalid field or limit')
  for (const list of [styles, order])
    check(
      Array.isArray(list) && list.every(safeId) && new Set(list).size === list.length,
      'Invalid or repeated id',
    )
  return manifest
}
const integer = (value, low, high) => Number.isInteger(value) && value >= low && value <= high
const hex = (value) => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
const rules = {
  fontSize: (v) => integer(v, 10, 144),
  width: (v) => integer(v, 20, 100),
  color: hex,
  background: hex,
  align: (v) => ['left', 'center', 'right'].includes(v),
}
export function validateDraft(manifest, draft) {
  const { text, styles, order } = validateManifest(manifest)
  fields(draft, ['copy', 'styles', 'order'])
  fields(draft.copy, Object.keys(text))
  fields(draft.styles, styles)
  check(
    Array.isArray(draft.order) &&
      draft.order.length === order.length &&
      new Set(draft.order).size === order.length &&
      order.every((id) => draft.order.includes(id)),
    'Expected each section exactly once',
  )
  for (const [id, str] of Object.entries(draft.copy))
    check(
      typeof str === 'string' && str.length <= text[id] && !str.includes('\0'),
      'Invalid text for ' + id + ' (limit ' + text[id] + ')',
    )
  for (const [id, style] of Object.entries(draft.styles)) {
    fields(style, Object.keys(rules))
    for (const [key, value] of Object.entries(style))
      check(rules[key](value), 'Invalid ' + key + ' for ' + id)
  }
  return structuredClone(draft)
}

// The server selects the target from its authorized context. Model output cannot retarget.
export function propose(manifest, draft, id, patch) {
  fields(patch, ['text', 'style'])
  check(safeId(id) && Object.keys(patch).length, 'Select a target and request a change')
  const next = validateDraft(manifest, draft)
  if (Object.hasOwn(patch, 'text')) next.copy[id] = patch.text
  if (Object.hasOwn(patch, 'style')) {
    fields(patch.style, Object.keys(rules))
    next.styles[id] = { ...next.styles[id], ...patch.style }
  }
  return validateDraft(manifest, next)
}

export function move(manifest, draft, id, index) {
  const next = validateDraft(manifest, draft)
  const from = next.order.indexOf(id)
  check(from >= 0 && integer(index, 0, next.order.length - 1), 'Invalid section move')
  next.order.splice(from, 1)
  next.order.splice(index, 0, id)
  return next
}
