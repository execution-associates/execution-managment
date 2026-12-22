import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Maximize2, Minimize2, Minus } from 'lucide-react'

/** Keep a single form mounted, including native file inputs, in both modes. */
export function MailEditor({
  title,
  inline,
  minimized,
  onMinimize,
  children,
}: {
  title: string
  inline: boolean
  minimized: boolean
  onMinimize: () => void
  children: ReactNode
}) {
  const editor = useRef<HTMLDialogElement>(null)
  const [popped, pop] = useState(false)
  useLayoutEffect(() => {
    const el = editor.current!
    if (minimized) return
    if (popped) el.showModal()
    else el.show()
    const field = el.querySelector<HTMLElement>(
      inline && title === 'Reply to message' ? '[name="body"]' : '[name="to"]',
    )
    field?.focus({ preventScroll: true })
    if (!popped) {
      const reader = el.closest<HTMLElement>('.work-inbox-message')
      if (reader)
        reader.scrollTop = inline
          ? el.getBoundingClientRect().top - reader.getBoundingClientRect().top + reader.scrollTop - 90
          : 0
    }
    return () => el.close()
  }, [popped, minimized, inline, title])

  const action = popped ? 'Return to Inbox pane' : 'Pop out'
  return (
    <dialog
      ref={editor}
      className={popped ? 'modal wide mail-editor' : 'mail-editor mail-docked'}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        pop(false)
      }}
    >
      <div className="modal-body">
        <div className="modal-heading">
          <h2>{title}</h2>
          <div className="actions">
            <button
              type="button"
              className="mail-tool"
              title="Minimize draft"
              aria-label="Minimize draft"
              onClick={() => {
                pop(false)
                onMinimize()
              }}
            >
              <Minus />
            </button>
            <button
              type="button"
              className="mail-tool"
              title={action}
              aria-label={action}
              onClick={() => pop(!popped)}
            >
              {popped ? <Minimize2 /> : <Maximize2 />}
            </button>
          </div>
        </div>
        {children}
      </div>
    </dialog>
  )
}
