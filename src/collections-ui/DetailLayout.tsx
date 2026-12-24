import { useState } from 'react'
import type { ObjectDef } from '../collections-model'

type Layout = { order: string[]; hidden: string[] }
export function detailLayout(saved: unknown, available: string[]): Layout {
  const ordered = (value: unknown) =>
    Array.isArray(value)
      ? value.filter((key): key is string => typeof key === 'string' && available.includes(key))
      : []
  const layout = saved && typeof saved === 'object' ? (saved as Partial<Layout>) : {}
  const order = [...new Set([...ordered(layout.order), ...available])]
  return { order, hidden: [...new Set(ordered(layout.hidden))] }
}
export function useDetailLayout(memberId: string, object: ObjectDef) {
  const key = 'crm-detail:v1:' + memberId + ':' + object.key
  const active = object.fields.filter((f) => !f.archived)
  const available = active.map((f) => f.key)
  const [saved, set] = useState<unknown>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? 'null')
    } catch {
      return null
    }
  })
  const [warning, warn] = useState(false)
  const { order, hidden } = detailLayout(saved, available)
  const fields = order.map((id) => active.find((f) => f.key === id)!)
  function update(layout: Layout) {
    set(layout)
    try {
      localStorage.setItem(key, JSON.stringify(layout))
      warn(false)
    } catch {
      warn(true)
    }
  }
  function move(index: number, to: number) {
    const items = order.slice()
    items.splice(to, 0, ...items.splice(index, 1))
    update({ order: items, hidden })
  }
  const controls = fields.length > 0 && (
    <details className="collections-detail-order">
      <summary>Customize details</summary>
      <p>
        Choose what appears when you open a {object.name.toLowerCase()} on this device. Hidden fields remain
        available in Edit.
      </p>
      {fields.map(({ key, name }, index) => (
        <div key={key} className="work-inline">
          <label>
            <input
              type="checkbox"
              checked={!hidden.includes(key)}
              onChange={(e) =>
                update({
                  order,
                  hidden: e.target.checked ? hidden.filter((id) => id !== key) : [...hidden, key],
                })
              }
            />{' '}
            {name}
          </label>
          <button
            className="work-button"
            type="button"
            aria-label={'Move ' + name + ' up'}
            disabled={!index}
            onClick={() => move(index, index - 1)}
          >
            ↑
          </button>
          <button
            className="work-button"
            type="button"
            aria-label={'Move ' + name + ' down'}
            disabled={index === fields.length - 1}
            onClick={() => move(index, index + 1)}
          >
            ↓
          </button>
        </div>
      ))}
      <button className="link" type="button" onClick={() => update({ order: available, hidden: [] })}>
        Restore default layout
      </button>
      {warning && <p role="alert">Storage unavailable. This layout lasts until you close the record.</p>}
    </details>
  )
  return { controls, fields: fields.filter((f) => !hidden.includes(f.key)) }
}
