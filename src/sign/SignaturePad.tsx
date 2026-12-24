import { useRef, useState, type PointerEvent } from 'react'
import { Ink } from '../pdf-pages'
import { maxPoints, validMark, type Mark } from '../signing'
import { Modal } from '../ui'

// The pad is 900 by 300 units whatever its size on screen.
const [padWidth, padHeight] = [900, 300]
export default function SignaturePad({
  name,
  initial,
  onDone,
  onClose,
}: {
  name: string
  initial?: Mark
  onDone: (mark: Mark) => void
  onClose: () => void
}) {
  const [mode, setMode] = useState<Mark['kind']>(initial?.kind ?? 'typed')
  const [text, setText] = useState(initial?.kind === 'typed' ? initial.text : name)
  const [strokes, setStrokes] = useState<number[][]>(initial?.kind === 'drawn' ? initial.strokes : [])
  const drawing = useRef(false)
  const mark = validMark(mode === 'typed' ? { kind: 'typed', text } : { kind: 'drawn', strokes })
  const count = strokes.reduce((n, s) => n + s.length / 2, 0)
  function point(e: PointerEvent<SVGSVGElement>) {
    const box = e.currentTarget.getBoundingClientRect()
    const limit = (n: number, max: number) => Math.round(Math.max(0, Math.min(max, n)))
    return [
      limit(((e.clientX - box.left) / box.width) * padWidth, padWidth),
      limit(((e.clientY - box.top) / box.height) * padHeight, padHeight),
    ]
  }
  return (
    <Modal title="Your signature" onClose={onClose}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          if (mark) onDone(mark)
        }}
      >
        <div className="sign-modes" role="group" aria-label="How to sign">
          <button
            type="button"
            className="btn"
            aria-pressed={mode === 'typed'}
            onClick={() => setMode('typed')}
          >
            Type
          </button>
          <button
            type="button"
            className="btn"
            aria-pressed={mode === 'drawn'}
            onClick={() => setMode('drawn')}
          >
            Draw
          </button>
        </div>
        {mode === 'typed' ? (
          <>
            <label className="field">
              <span>Type your name</span>
              <input value={text} maxLength={120} autoFocus onChange={(e) => setText(e.target.value)} />
            </label>
            <div className="sign-preview">{mark && <Ink mark={mark} w={240} h={56} />}</div>
          </>
        ) : (
          <>
            <svg
              className="sign-pad"
              viewBox={`0 0 ${padWidth} ${padHeight}`}
              role="img"
              aria-label="Signature drawing area. Choose Type if you cannot draw."
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId)
                drawing.current = true
                const at = point(e)
                setStrokes((all) => [...all, at])
              }}
              onPointerMove={(e) => {
                if (!drawing.current || count >= maxPoints) return
                const at = point(e)
                setStrokes((all) => {
                  const last = all[all.length - 1]
                  if (!last || Math.hypot(last[last.length - 2] - at[0], last[last.length - 1] - at[1]) < 3)
                    return all
                  return [...all.slice(0, -1), [...last, ...at]]
                })
              }}
              onPointerUp={() => (drawing.current = false)}
              onPointerCancel={() => (drawing.current = false)}
            >
              <line x1={40} x2={padWidth - 40} y1={230} y2={230} />
              {strokes.map((s, i) => (
                <polyline key={i} points={s.length === 2 ? `${s} ${s[0] + 1},${s[1]}` : s.join(' ')} />
              ))}
            </svg>
            <button type="button" className="link" disabled={!strokes.length} onClick={() => setStrokes([])}>
              Clear and start again
            </button>
          </>
        )}
        <div className="modal-actions">
          <button className="btn primary" disabled={!mark}>
            Use this signature
          </button>
        </div>
      </form>
    </Modal>
  )
}
