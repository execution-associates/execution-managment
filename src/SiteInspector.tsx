import { useState } from 'react'
import {
  AlignLeft,
  AlignCenter,
  AlignRight,
  ArrowUp,
  ArrowDown,
  GripVertical,
  MousePointer2,
  Sparkles,
  RotateCcw,
  Plus,
} from 'lucide-react'
import type { WebsiteDraft } from './website-template'
import { visualOrder, type VisualStyle } from './site-visual'
import { designText, elementName, moveBlock, setText, styleEdit } from './site-design'
import type { Sample } from './SiteCanvas'
import './site-inspector.css'

type Props = {
  draft: WebsiteDraft
  id: string
  sample?: Sample
  select: (id: string) => void
  change: (next: WebsiteDraft, key?: string) => void
  ask: () => void
}
export default function SiteInspector({ draft: d, id, sample, select, change, ask }: Props) {
  const [drag, setDrag] = useState('')
  const [over, setOver] = useState('')
  const order = visualOrder(d)
  const visual = d.visual?.styles?.[id]
  const seen = sample?.id === id ? sample : undefined
  const text = designText(d, id)
  const patch = (values: VisualStyle) => change(styleEdit(d, id, values), id + '-' + Object.keys(values)[0])
  const resize = (value: number) => patch({ width: value })
  const size = visual?.fontSize ?? seen?.size ?? 16
  const width = visual?.width ?? seen?.width ?? 100
  const block = seen?.block ?? id
  function add() {
    const index = d.sections?.length ?? 0
    const next = [...order]
    const start = next.indexOf(block)
    next.splice(start >= 0 ? start + 1 : next.indexOf('contact'), 0, 'section.' + index)
    change({
      ...d,
      sections: [...(d.sections ?? []), { heading: 'New section', body: 'Click here to write your story.' }],
      visual: { ...d.visual, order: next },
    })
    select('sections.' + index + '.heading')
  }
  return (
    <div className="site-inspector">
      <section className="website-builder-section">
        <div className="design-heading">
          <span>
            <MousePointer2 size={15} />
            {elementName(id, d)}
          </span>
          {id !== 'privacy' && (
            <button type="button" className="btn small" onClick={ask}>
              <Sparkles size={15} /> Ask AI
            </button>
          )}
        </div>
        {text ? (
          <label className="design-copy">
            Text
            <textarea
              aria-label="Selected text"
              maxLength={text.limit}
              rows={text.value.length > 70 ? 4 : 2}
              value={text.value}
              onChange={(e) => change(setText(d, id, e.target.value), 'inline-' + id)}
            />
          </label>
        ) : (
          <p>
            Click any text on the page to edit it in place. Drag the grip to move a section, or the arrow to
            resize.
          </p>
        )}
        {text && (
          <div className="design-row">
            <label>
              Font size{' '}
              <span className="design-units">
                <input
                  aria-label="Font size in pixels"
                  type="number"
                  min={10}
                  max={144}
                  key={id + size}
                  defaultValue={size}
                  onBlur={(e) => {
                    const n = e.target.valueAsNumber
                    if (Number.isInteger(n) && n >= 10 && n <= 144) patch({ fontSize: n })
                    else e.target.value = String(size)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur()
                  }}
                />
                px
              </span>
            </label>
            <div role="group" aria-label="Text alignment">
              {(
                [
                  ['left', AlignLeft],
                  ['center', AlignCenter],
                  ['right', AlignRight],
                ] as const
              ).map(([align, Icon]) => (
                <button
                  key={align}
                  type="button"
                  className="icon-btn"
                  aria-label={'Align ' + align}
                  aria-pressed={visual?.align === align}
                  onClick={() => patch({ align })}
                >
                  <Icon size={16} />
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="design-colors">
          {(['color', 'background'] as const).map((key) => {
            const value = visual?.[key] ?? seen?.[key] ?? (key === 'color' ? '#191522' : '#ffffff')
            return (
              <label key={key}>
                {key === 'color' ? 'Text color' : 'Background'}
                <span>
                  <input
                    type="color"
                    aria-label={key === 'color' ? 'Element text color' : 'Element background'}
                    value={value}
                    onChange={(e) => patch({ [key]: e.target.value })}
                  />
                  {value.toUpperCase()}
                </span>
              </label>
            )
          })}
        </div>
        <label className="design-width">
          Width{' '}
          <input type="range" min="20" max="100" value={width} onChange={(e) => resize(+e.target.value)} />
          <output>{width}%</output>
        </label>
        <div className="design-row">
          {block !== id && order.includes(block) && (
            <button className="link" type="button" onClick={() => select(block)}>
              Select section
            </button>
          )}
          <button
            type="button"
            className="btn small"
            disabled={!visual}
            onClick={() => change(styleEdit(d, id))}
          >
            <RotateCcw size={13} /> Reset style
          </button>
        </div>
      </section>
      <section className="website-builder-section">
        <div className="design-heading">
          Page order
          <button type="button" className="btn small" disabled={(d.sections?.length ?? 0) >= 8} onClick={add}>
            <Plus size={14} /> New section
          </button>
        </div>
        <div className="design-layers">
          {['header', ...order, 'footer'].map((key) => {
            const name = elementName(key, d)
            const i = order.indexOf(key)
            return (
              <div
                key={key}
                draggable={i >= 0}
                data-over={over === key}
                data-active={key === block || key === id}
                onDragStart={(e) => {
                  e.dataTransfer.setData('text/plain', key)
                  setDrag(key)
                }}
                onDragOver={(e) => {
                  if (drag && i >= 0) {
                    e.preventDefault()
                    setOver(key)
                  }
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  if (drag && i >= 0) {
                    change(moveBlock(d, drag, i))
                    select(drag)
                  }
                  setDrag('')
                  setOver('')
                }}
                onDragEnd={() => {
                  setDrag('')
                  setOver('')
                }}
              >
                <button
                  type="button"
                  className="design-layer"
                  aria-label={'Select ' + name}
                  onClick={() => select(key)}
                >
                  {i >= 0 && <GripVertical size={15} />}
                  <span>{name}</span>
                </button>
                {i >= 0 && (
                  <>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={'Move ' + name + ' up'}
                      disabled={i === 0}
                      onClick={() => change(moveBlock(d, key, i - 1))}
                    >
                      <ArrowUp size={14} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={'Move ' + name + ' down'}
                      disabled={i === order.length - 1}
                      onClick={() => change(moveBlock(d, key, i + 1))}
                    >
                      <ArrowDown size={14} />
                    </button>
                  </>
                )}
              </div>
            )
          })}
        </div>
      </section>
    </div>
  )
}
