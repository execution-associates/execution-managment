import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ExternalLink, Eye, Globe, Monitor, Redo2, Smartphone, Undo2, X } from 'lucide-react'
import { api } from './ui'
import {
  noEdits,
  sameEdits,
  withCopy,
  withStyle,
  type BundleDocument,
  type BundleEdits,
  type BundleState,
} from './bundle-editor-model'
import { mountBundleCanvas, type BundleCanvas, type CanvasSelection } from './bundle-editor-canvas'
import BundleEditorPanel from './bundle-editor-panel'
import './website-builder.css'
import './site-inspector.css'
import './bundle-editor.css'

type Action = 'save' | 'publish' | 'discard' | 'reset'
type History = { past: BundleEdits[]; now: BundleEdits; future: BundleEdits[]; key?: string }

export default function BundleEditor({
  path,
  onClose,
  back,
}: {
  path: string
  onClose: () => void
  back: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  const canvas = useRef<BundleCanvas | undefined>(undefined)
  const [page, setPage] = useState<BundleDocument>()
  const [history, setHistory] = useState<History>({ past: [], now: noEdits(), future: [] })
  const [selection, setSelection] = useState<CanvasSelection>()
  const [ready, setReady] = useState(0)
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop')
  const [reveal, setReveal] = useState(false)
  const [working, setWorking] = useState(true)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [confirmReset, setConfirmReset] = useState(false)
  const edits = history.now
  const latest = useRef(edits)
  const current = useRef(page)
  latest.current = edits
  current.current = page
  const dirty = Boolean(page && !sameEdits(edits, page.edits))
  const busy = working || !page

  const change = useCallback((next: BundleEdits, key?: string) => {
    setMessage('')
    setHistory((old) => {
      if (next === old.now) return old
      // Typing and dragging a slider make one undo step each.
      if (key && key === old.key) return { ...old, now: next, future: [] }
      return { past: [...old.past, old.now].slice(-50), now: next, future: [], key }
    })
  }, [])
  const step = useCallback((kind: 'undo' | 'redo') => {
    setMessage('')
    setHistory((old) => {
      const from = kind === 'undo' ? old.past : old.future
      const next = from.at(-1)
      if (!next) return old
      return kind === 'undo'
        ? { past: old.past.slice(0, -1), now: next, future: [...old.future, old.now] }
        : { past: [...old.past, old.now], now: next, future: old.future.slice(0, -1) }
    })
  }, [])

  const load = useCallback(
    async (keep: boolean, signal?: AbortSignal) => {
      setWorking(true)
      setError('')
      setMessage('')
      try {
        const next = await api<BundleDocument>(
          'website/bundle-editor?path=' + encodeURIComponent(path),
          undefined,
          'GET',
          signal,
        )
        // Unsaved changes only fit the release they were made on.
        const same = current.current?.release === next.release
        if (!keep || !same) {
          setHistory({ past: [], now: next.edits, future: [] })
          setSelection(undefined)
        }
        setPage(same ? { ...next, html: current.current!.html } : next)
      } catch (cause) {
        if (!signal?.aborted) setError((cause as Error).message)
      } finally {
        if (!signal?.aborted) setWorking(false)
      }
    },
    [path],
  )
  useEffect(() => {
    const controller = new AbortController()
    void load(false, controller.signal)
    return () => controller.abort()
  }, [load])
  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])
  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  // Mount once per loaded frame. Later edits are painted without a reload, which keeps the caret.
  useEffect(() => {
    const doc = frame.current?.contentDocument
    if (!ready || !doc?.documentElement?.hasAttribute('data-cf-preview')) return
    const mounted = mountBundleCanvas(doc, {
      edits: latest.current,
      onSelect: setSelection,
      onChange: change,
      onHistory: step,
    })
    canvas.current = mounted
    setSelection(undefined)
    return () => {
      canvas.current = undefined
      mounted.destroy()
    }
  }, [ready, change, step])
  // Before paint, so the panel never shows the previous size or color.
  useLayoutEffect(() => canvas.current?.update(edits), [edits])
  useEffect(() => canvas.current?.reveal(reveal), [reveal, ready])

  async function send(action: Action, base: BundleState) {
    const next = await api<BundleState>('website/bundle-editor', {
      action,
      path,
      release: base.release,
      revision: base.revision,
      ...(action === 'save' && { edits: latest.current }),
    })
    setPage((old) => old && { ...old, ...next })
    return next
  }
  async function run(action: Action) {
    if (!page || busy) return
    setWorking(true)
    setError('')
    setMessage('')
    try {
      let base: BundleState = page
      if (action === 'publish' && dirty) base = await send('save', base)
      // Saving can match the live page exactly, which leaves nothing to publish.
      if (action !== 'publish' || base.draft) base = await send(action, base)
      // Undo can bring back what a discard or restore removed.
      if (action !== 'save' && !sameEdits(latest.current, base.edits)) change(base.edits)
      setConfirmReset(false)
      setMessage(
        {
          save: 'Draft saved. The live page has not changed.',
          publish: 'Published. Refresh the live page to see your changes.',
          discard: 'Draft discarded.',
          reset: 'The original page is live again. Undo brings your edits back as an unsaved draft.',
        }[action],
      )
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setWorking(false)
    }
  }
  const leave = (go: () => void) => {
    if (working && page) return
    if (!dirty || window.confirm('Discard unsaved page changes?')) go()
  }
  const sections = canvas.current?.sections(selection?.block?.group)

  return (
    <dialog
      ref={dialog}
      className="modal website-builder bundle-editor"
      aria-labelledby="bundle-editor-title"
      onCancel={(event) => {
        event.preventDefault()
        leave(onClose)
      }}
    >
      <header className="website-builder-heading">
        <div className="website-builder-title">
          <span aria-hidden="true">
            <Globe size={21} />
          </span>
          <div>
            <h2 id="bundle-editor-title">Edit page</h2>
            <p>
              {path}
              {page && (dirty ? ' · Unsaved changes' : page.draft ? ' · Unpublished draft' : ' · Live')}
            </p>
          </div>
        </div>
        <div className="website-builder-actions">
          <button type="button" className="btn small" onClick={() => leave(back)}>
            All pages
          </button>
          {page && (
            <a className="btn" href={page.url} target="_blank" rel="noreferrer">
              <ExternalLink size={15} /> View page
            </a>
          )}
          <button type="button" className="btn" disabled={busy || !dirty} onClick={() => void run('save')}>
            Save draft
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={busy || !(dirty || page.draft)}
            onClick={() => void run('publish')}
          >
            Publish changes
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close website builder"
            onClick={() => leave(onClose)}
          >
            <X size={20} />
          </button>
        </div>
      </header>
      {error && (
        <div className="website-builder-alert" role="alert">
          <span>{error}</span>
          {dirty && (
            <button type="button" className="btn small" disabled={working} onClick={() => void load(true)}>
              Check again, keep my changes
            </button>
          )}
          <button
            type="button"
            className="btn small"
            disabled={working}
            onClick={() => {
              if (!dirty || window.confirm('Replace your unsaved changes with the latest version?'))
                void load(false)
            }}
          >
            Load latest
          </button>
        </div>
      )}
      {message && (
        <div className="website-builder-alert" role="status">
          <span>{message}</span>
        </div>
      )}
      {page?.notices.map((notice) => (
        <div className="website-builder-alert" role="note" key={notice}>
          <span>{notice}</span>
        </div>
      ))}
      <div className="website-builder-layout" inert={busy} aria-busy={working}>
        <div className="website-builder-left">
          <div className="website-builder-panel">
            <BundleEditorPanel
              edits={edits}
              selection={selection}
              sections={sections}
              setText={(id, text) =>
                change(withCopy(edits, id, text, canvas.current?.originalText(id) ?? ''), 'copy-' + id)
              }
              setStyle={(id, patch, key) => change(withStyle(edits, id, patch), key)}
              select={(id) => canvas.current?.selectElement(id)}
              selectParent={() => canvas.current?.selectParent()}
              move={(id, group, to) => canvas.current?.move(id, group, to)}
            />
            {page && (page.draft || page.edited) && (
              <section className="website-builder-section">
                <div className="bundle-editor-danger">
                  {page.draft && (
                    <button type="button" className="btn small" onClick={() => void run('discard')}>
                      Discard draft
                    </button>
                  )}
                  {page.edited && !confirmReset && (
                    <button type="button" className="btn small" onClick={() => setConfirmReset(true)}>
                      Restore original page
                    </button>
                  )}
                </div>
                {page.edited && confirmReset && (
                  <>
                    <p>This removes every published edit from the live page now.</p>
                    <div className="bundle-editor-danger">
                      <button type="button" className="btn small danger" onClick={() => void run('reset')}>
                        Restore the live page
                      </button>
                      <button type="button" className="btn small" onClick={() => setConfirmReset(false)}>
                        Cancel
                      </button>
                    </div>
                  </>
                )}
              </section>
            )}
          </div>
        </div>
        <div className="website-builder-preview">
          <header>
            <span>Page preview</span>
            <div className="design-tools">
              <button
                type="button"
                className="icon-btn"
                aria-label="Undo page change"
                title="Undo"
                disabled={!history.past.length}
                onClick={() => step('undo')}
              >
                <Undo2 size={16} />
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label="Redo page change"
                title="Redo"
                disabled={!history.future.length}
                onClick={() => step('redo')}
              >
                <Redo2 size={16} />
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label="Show content hidden by animations"
                title="Show content hidden by animations"
                aria-pressed={reveal}
                onClick={() => setReveal(!reveal)}
              >
                <Eye size={16} />
              </button>
              {(
                [
                  ['desktop', Monitor],
                  ['mobile', Smartphone],
                ] as const
              ).map(([size, Icon]) => (
                <button
                  key={size}
                  type="button"
                  className="icon-btn"
                  aria-label={size === 'desktop' ? 'Desktop preview' : 'Mobile preview'}
                  aria-pressed={viewport === size}
                  onClick={() => setViewport(size)}
                >
                  <Icon size={16} />
                </button>
              ))}
            </div>
          </header>
          <div className="website-preview-canvas" data-viewport={viewport}>
            {page ? (
              // No script, form, popup or top-level navigation permission. The parent reads the document
              // through allow-same-origin, and the server removes scripts and link targets first.
              <iframe
                key={page.release}
                ref={frame}
                title="Website page preview"
                srcDoc={page.html}
                sandbox="allow-same-origin"
                referrerPolicy="no-referrer"
                onLoad={() => setReady((count) => count + 1)}
              />
            ) : (
              <p className="bundle-editor-empty">{working ? 'Loading page…' : 'This page is unavailable.'}</p>
            )}
          </div>
        </div>
      </div>
    </dialog>
  )
}
