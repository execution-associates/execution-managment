import { useState } from 'react'
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowUp,
  GripVertical,
  MousePointer2,
  RotateCcw,
} from 'lucide-react'
import { textLimit, type BundleEdits, type BundleStyle } from './bundle-editor-model'
import type { CanvasSection, CanvasSelection } from './bundle-editor-canvas'

interface Props {
  edits: BundleEdits
  selection?: CanvasSelection
  sections?: { group: string; list: CanvasSection[] }
  setText: (id: string, text: string) => void
  setStyle: (id: string, patch?: BundleStyle, key?: string) => void
  select: (id: string) => void
  selectParent: () => void
  move: (id: string, group: string, to: number) => void
}

const alignments = [
  ['left', AlignLeft],
  ['center', AlignCenter],
  ['right', AlignRight],
] as const

export default function BundleEditorPanel(props: Props) {
  const { edits, selection, sections, setText, setStyle, select, selectParent, move } = props
  const [drag, setDrag] = useState('')
  const [over, setOver] = useState('')
  const element = selection?.element
  const style = element && edits.styles[element.id]
  const patch = (values: BundleStyle) =>
    element && setStyle(element.id, values, element.id + Object.keys(values)[0])
  const size = style?.fontSize ?? selection?.size ?? 16
  const width = style?.width ?? selection?.width ?? 100
  const image = element?.tag === 'img' || element?.tag === 'video'
  return (
    <div className="site-inspector">
      <section className="website-builder-section">
        <div className="design-heading">
          <span>
            <MousePointer2 size={15} /> {selection ? selection.name : 'Click the page to edit'}
          </span>
          {element?.hasParent && (
            <button type="button" className="btn small" onClick={selectParent}>
              Select container
            </button>
          )}
        </div>
        {!selection && (
          <p>
            Click any text to change it in place. Drag the arrow to resize, or the grip to move a section.
          </p>
        )}
        {selection?.text && (
          <label className="design-copy">
            Text
            <textarea
              aria-label="Selected text"
              maxLength={textLimit}
              rows={selection.text.value.length > 70 ? 5 : 2}
              value={selection.text.value}
              onChange={(event) => setText(selection.text!.id, event.target.value)}
            />
          </label>
        )}
        {selection && !element && <p>The style of this element is fixed. You can still change its text.</p>}
        {element && !image && (
          <>
            <div className="design-row">
              <label>
                Font size
                <span className="design-units">
                  <input
                    aria-label="Font size in pixels"
                    type="number"
                    min={10}
                    max={144}
                    key={element.id + size}
                    defaultValue={size}
                    onBlur={(event) => {
                      const next = event.target.valueAsNumber
                      if (Number.isInteger(next) && next >= 10 && next <= 144) {
                        if (next !== size) patch({ fontSize: next })
                      } else event.target.value = String(size)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') event.currentTarget.blur()
                    }}
                  />
                  px
                </span>
              </label>
              <div role="group" aria-label="Text alignment">
                {alignments.map(([align, Icon]) => (
                  <button
                    key={align}
                    type="button"
                    className="icon-btn"
                    aria-label={'Align ' + align}
                    aria-pressed={(style?.align ?? selection.align) === align}
                    onClick={() => patch({ align })}
                  >
                    <Icon size={16} />
                  </button>
                ))}
              </div>
            </div>
            <div className="design-colors">
              {(['color', 'background'] as const).map((key) => {
                const value = style?.[key] ?? selection[key]
                return (
                  <label key={key}>
                    {key === 'color' ? 'Text color' : 'Background'}
                    <span>
                      <input
                        type="color"
                        aria-label={key === 'color' ? 'Element text color' : 'Element background'}
                        value={value}
                        onChange={(event) =>
                          patch({
                            [key]: event.target.value,
                            ...(key === 'background' && element.gradient && { flat: true as const }),
                          })
                        }
                      />
                      {value.toUpperCase()}
                    </span>
                  </label>
                )
              })}
            </div>
          </>
        )}
        {element && (
          <>
            <label className="design-width">
              Width
              <input
                type="range"
                min="20"
                max="100"
                aria-label="Element width"
                value={width}
                onChange={(event) =>
                  patch({ width: +event.target.value, ...(element.inline && { inline: true as const }) })
                }
              />
              <output>{width}%</output>
            </label>
            <div className="design-row">
              <button
                type="button"
                className="btn small"
                disabled={!style}
                onClick={() => setStyle(element.id)}
              >
                <RotateCcw size={13} /> Reset style
              </button>
            </div>
          </>
        )}
      </section>
      <section className="website-builder-section">
        <div className="design-heading">Page sections</div>
        {!sections && <p>This page has no sections that can be moved safely.</p>}
        {sections && (
          <div className="design-layers">
            {sections.list.map(({ id, name }, index) => (
              <div
                key={id}
                draggable
                data-active={id === selection?.block?.id}
                data-over={over === id}
                onDragStart={(event) => {
                  event.dataTransfer.setData('text/plain', id)
                  setDrag(id)
                }}
                onDragOver={(event) => {
                  if (!drag) return
                  event.preventDefault()
                  setOver(id)
                }}
                onDrop={(event) => {
                  event.preventDefault()
                  if (drag) move(drag, sections.group, index)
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
                  onClick={() => select(id)}
                >
                  <GripVertical size={15} />
                  <span>{name}</span>
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={'Move ' + name + ' up'}
                  disabled={index === 0}
                  onClick={() => move(id, sections.group, index - 1)}
                >
                  <ArrowUp size={14} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={'Move ' + name + ' down'}
                  disabled={index === sections.list.length - 1}
                  onClick={() => move(id, sections.group, index + 1)}
                >
                  <ArrowDown size={14} />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
