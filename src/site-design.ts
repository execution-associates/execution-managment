import { useState } from 'react'
import { visualOrder, labelDefaults, isVisualId, type VisualStyle } from './site-visual'
import { websiteLimits, type WebsiteDraft as Draft } from './website-template'

export function useDraftHistory(initial: Draft) {
  type State = { draft: Draft; past: Draft[]; future: Draft[]; key?: string; at?: number }
  const [state, set] = useState<State>({ draft: initial, past: [], future: [] })
  function edit(next: Draft | ((d: Draft) => Draft), key?: string) {
    const at = Date.now()
    set((s) => {
      const draft = typeof next === 'function' ? next(s.draft) : next
      if (JSON.stringify(draft) === JSON.stringify(s.draft)) return s
      const same = key && s.key === key && at - (s.at ?? 0) < 1200
      return { draft, at, key, past: same ? s.past : [...s.past.slice(-39), s.draft], future: [] }
    })
  }
  return {
    draft: state.draft,
    edit,
    replace: (draft: Draft, reset = false) =>
      set((s) => ({ draft, past: reset ? [] : s.past, future: reset ? [] : s.future })),
    undo: state.past.length
      ? () =>
          set((s) =>
            s.past.length
              ? { draft: s.past.at(-1)!, past: s.past.slice(0, -1), future: [s.draft, ...s.future] }
              : s,
          )
      : undefined,
    redo: state.future.length
      ? () =>
          set((s) =>
            s.future.length
              ? { draft: s.future[0], past: [...s.past, s.draft], future: s.future.slice(1) }
              : s,
          )
      : undefined,
  }
}

export function designText(d: Draft, id: string) {
  if (!isVisualId(id)) return
  const [area, n, field] = id.split('.')
  if (area === 'labels') {
    const fallback = n === 'contactTitle' ? d.action : n === 'footerCompany' ? d.company : ''
    return { value: d.visual?.labels?.[n] ?? (fallback || labelDefaults[n]), limit: 120 }
  }
  if (area === 'sections' && field && d.sections?.[+n])
    return { value: d.sections[+n][field as 'heading' | 'body'], limit: field === 'heading' ? 100 : 1600 }
  if (area === 'services' && field && d.services[+n])
    return {
      value: d.services[+n][field as 'name' | 'description'],
      limit: field === 'name' ? websiteLimits.serviceName : websiteLimits.serviceDescription,
    }
  if (Object.hasOwn(websiteLimits, id) && typeof d[id as keyof Draft] === 'string')
    return { value: d[id as keyof Draft] as string, limit: websiteLimits[id as keyof typeof websiteLimits] }
}

export function setText(d: Draft, id: string, raw: string): Draft {
  const text = designText(d, id)
  if (!text) return d
  const value = raw.slice(0, text.limit)
  const [area, n, field] = id.split('.')
  if (area === 'labels') {
    const labels = { ...d.visual?.labels }
    if (value.trim()) labels[n] = value
    else delete labels[n]
    return { ...d, visual: { ...d.visual, labels } }
  }
  if (area === 'sections' || area === 'services')
    return { ...d, [area]: d[area]?.map((item, i) => (i === +n ? { ...item, [field]: value } : item)) }
  return { ...d, [id]: value }
}
export function styleEdit(d: Draft, id: string, patch?: VisualStyle): Draft {
  if (!isVisualId(id)) return d
  const styles = { ...d.visual?.styles }
  const style = patch ? { ...styles[id], ...patch } : {}
  if (Object.keys(style).length) styles[id] = style
  else delete styles[id]
  return { ...d, visual: { ...d.visual, styles } }
}
export function moveBlock(d: Draft, id: string, to: number): Draft {
  const order = visualOrder(d)
  const from = order.indexOf(id)
  if (from === -1 || to === from || to < 0 || to >= order.length) return d
  order.splice(from, 1)
  order.splice(to, 0, id)
  return { ...d, visual: { ...d.visual, order } }
}
// Array positions form part of the public page format. Keep styling attached to the item when indices shift.
export function removeItem(d: Draft, area: 'sections' | 'services', index: number): Draft {
  const list = d[area]
  if (!list?.[index]) return d
  const next = { ...d, [area]: list.filter((_, i) => i !== index) }
  if (!d.visual) return next
  const reindex = (id: string) => {
    const [kind, num, field] = id.split('.')
    if (!num || !(kind === area || kind === area.slice(0, -1))) return id
    if (+num === index) return ''
    return [kind, +num > index ? +num - 1 : num, ...(field ? [field] : [])].join('.')
  }
  const styles = Object.fromEntries(
    Object.entries(d.visual.styles ?? {})
      .map(([id, s]) => [reindex(id), s])
      .filter(([id]) => id),
  )
  return { ...next, visual: { ...d.visual, styles, order: d.visual.order?.map(reindex).filter(Boolean) } }
}

export function elementName(id: string, d: Draft) {
  const [area, n, field] = id.split('.')
  if (area === 'section') return d.sections?.[+n]?.heading || 'Section ' + (+n + 1)
  if (area === 'service') return d.services[+n]?.name || 'Service ' + (+n + 1)
  const name = area === 'labels' ? n : field || area
  return (
    ({ aboutBlock: 'About', action: 'Call to action', about: 'About text' } as Record<string, string>)[
      name
    ] || name[0].toUpperCase() + name.slice(1).replace(/[A-Z]/g, (c) => ' ' + c.toLowerCase())
  )
}
