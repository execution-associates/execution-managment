import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Bold,
  Italic,
  Underline,
  Heading1,
  Heading2,
  Pilcrow,
  Download,
  Save,
  Sheet,
  FileText,
  Plus,
  Undo2,
  Redo2,
  Sigma,
  CopyPlus,
  History,
  Link2,
  LockKeyhole,
  Users,
  ChevronLeft,
} from 'lucide-react'
import type { FileEntry } from '../model'
import { Modal } from '../ui'
import FileRecovery from './FileRecovery'
import {
  address,
  calculate,
  dimensions,
  maxCell,
  maxColumns,
  maxRows,
  paste,
  position,
  type Cells,
} from './office-sheet'
import { officeFile, type Paragraph, type OfficeData, type Run } from './office-format'

export type Session = { name: string; data: OfficeData; existing: boolean }
type Props = {
  session: Session
  onClose: () => void
  onSave: (file: File, shared: boolean, copy?: boolean) => Promise<string | void>
  page?: { file?: FileEntry; owner: boolean; demo: boolean }
}

function extract(body: HTMLElement) {
  const paragraphs: Paragraph[] = []
  let current: Paragraph | undefined
  function start(style: Paragraph['style']) {
    current = { style, runs: [] }
    paragraphs.push(current)
  }
  function walk(node: Node, format: Omit<Run, 'text'>, depth: number) {
    if (depth > 80) throw Error('Too many nested styles. Paste the text into a new document.')
    if (node.nodeType === Node.TEXT_NODE) {
      if (!node.textContent) return
      if (!current) start('p')
      current!.runs.push({ ...format, text: node.textContent })
      return
    }
    if (!(node instanceof HTMLElement)) return
    const tag = node.tagName
    if (tag === 'BR') {
      if (!current) start('p')
      if (node.parentElement?.childNodes.length !== 1) current!.runs.push({ text: '\n' })
      return
    }
    const block = ['DIV', 'P', 'H1', 'H2'].includes(tag)
    if (block) start(tag === 'H1' ? 'h1' : tag === 'H2' ? 'h2' : 'p')
    const marks = {
      bold: format.bold || tag === 'STRONG' || tag === 'B' || node.style.fontWeight === 'bold',
      italic: format.italic || tag === 'I' || tag === 'EM' || node.style.fontStyle === 'italic',
      underline: format.underline || tag === 'U' || node.style.textDecoration.includes('underline'),
    }
    for (const child of node.childNodes) walk(child, marks, depth + 1)
    if (block) current = undefined
  }
  for (const node of body.childNodes) walk(node, {}, 0)
  if (paragraphs.length > 5000) throw Error('Use up to 5,000 paragraphs per document.')
  return paragraphs.length ? paragraphs : [{ style: 'p' as const, runs: [] }]
}

function fill(body: HTMLElement, paragraphs: Paragraph[]) {
  body.replaceChildren(
    ...paragraphs.map((p) => {
      const block = document.createElement(p.style)
      for (const run of p.runs) {
        let node: Node = document.createTextNode(run.text)
        for (const tag of [run.bold && 'b', run.italic && 'i', run.underline && 'u']) {
          if (!tag) continue
          const wrap = document.createElement(tag)
          wrap.appendChild(node)
          node = wrap
        }
        block.appendChild(node)
      }
      if (!block.textContent) block.appendChild(document.createElement('br'))
      return block
    }),
  )
}

const tools = [
  ['Title', Heading1, 'formatBlock', 'h1'],
  ['Heading', Heading2, 'formatBlock', 'h2'],
  ['Paragraph', Pilcrow, 'formatBlock', 'p'],
  ['Bold', Bold, 'bold'],
  ['Italic', Italic, 'italic'],
  ['Underline', Underline, 'underline'],
  ['Undo', Undo2, 'undo'],
  ['Redo', Redo2, 'redo'],
] as const

const budget: Cells = {
  A1: 'Project',
  B1: 'Budget',
  C1: 'Spent',
  D1: 'Remaining',
  A2: 'Website',
  B2: '3500',
  C2: '2100',
  D2: '=B2-C2',
  A3: 'Photography',
  B3: '1200',
  C3: '950',
  D3: '=B3-C3',
  A4: 'Launch event',
  B4: '2800',
  C4: '1600',
  D4: '=B4-C4',
  A5: 'Total',
  B5: '=SUM(B2:B4)',
  C5: '=SUM(C2:C4)',
  D5: '=SUM(D2:D4)',
}

function Spreadsheet({
  cells,
  change,
  fail,
}: {
  cells: Cells
  change: (cells: Cells) => void
  fail: (message: string) => void
}) {
  const [active, select] = useState('A1')
  const [editing, edit] = useState('')
  const [size, resize] = useState(() => {
    const bounds = dimensions(cells)
    return {
      rows: Math.max(bounds.rows, Math.min(maxRows, Math.ceil(window.innerHeight / 32))),
      cols: Math.max(bounds.cols, Math.min(maxColumns, Math.ceil(window.innerWidth / 120))),
    }
  })
  const grid = useRef<HTMLDivElement>(null)
  const computed = useMemo(() => calculate(cells), [cells])
  const current = computed[active]
  function input(key: string, value: string) {
    if (value.length > maxCell) return fail('Use up to 1,000 characters per cell.')
    change({ ...cells, [key]: value })
  }
  function focus(r: number, c: number) {
    if (r < 0 || c < 0 || r >= maxRows || c >= maxColumns) return
    resize({ rows: Math.max(size.rows, r + 1), cols: Math.max(size.cols, c + 1) })
    requestAnimationFrame(() =>
      grid.current?.querySelector<HTMLInputElement>('[aria-label="' + address(r, c) + '"]')?.focus(),
    )
  }
  const errorCount = Object.values(computed).filter((v) => v.error).length
  return (
    <>
      <div className="office-tools">
        <strong>{active}</strong>
        <Sigma size={15} />
        <input
          className="office-formula"
          aria-label="Formula bar"
          value={cells[active] || ''}
          maxLength={maxCell}
          placeholder="Value or formula, e.g. =SUM(B2:B6)"
          onChange={(e) => input(active, e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              const [r, c] = position(active)
              focus(r + 1, c)
            }
          }}
        />
        {!Object.keys(computed).length && (
          <button className="btn small" onClick={() => change({ ...budget })}>
            Example budget
          </button>
        )}
      </div>
      <div className="office-grid" ref={grid}>
        <table aria-label="Sheet 1">
          <thead>
            <tr>
              <th></th>
              {Array.from({ length: size.cols }, (_, c) => (
                <th scope="col" key={c} data-selected={active[0] === String.fromCharCode(65 + c)}>
                  {String.fromCharCode(65 + c)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: size.rows }, (_, r) => (
              <tr key={r}>
                <th scope="row" data-selected={Number(active.slice(1)) === r + 1}>
                  {r + 1}
                </th>
                {Array.from({ length: size.cols }, (_, c) => {
                  const key = address(r, c),
                    result = computed[key]
                  const numeric = typeof result?.value === 'number'
                  const display =
                    typeof result?.value === 'number'
                      ? String(Number(result.value.toPrecision(12)))
                      : result?.value || ''
                  return (
                    <td
                      key={key}
                      data-selected={active === key}
                      data-formula={!!result?.formula}
                      data-error={!!result?.error}
                    >
                      <input
                        aria-label={key}
                        spellCheck={false}
                        autoComplete="off"
                        inputMode="text"
                        maxLength={maxCell}
                        value={editing === key ? cells[key] || '' : display}
                        style={{ textAlign: numeric ? 'right' : 'left' }}
                        onFocus={(e) => {
                          edit(key)
                          select(key)
                          const element = e.currentTarget
                          requestAnimationFrame(() => {
                            if (document.activeElement === element) element.select()
                          })
                        }}
                        onBlur={() => edit('')}
                        onChange={(e) => input(key, e.target.value)}
                        onPaste={(e) => {
                          const text = e.clipboardData.getData('text/plain')
                          if (!/[\r\n\t]/.test(text)) return
                          e.preventDefault()
                          try {
                            if (text.length > 500000) throw Error('Paste up to 500,000 characters at a time.')
                            const next = paste(cells, key, text)
                            const bounds = dimensions(next)
                            resize({
                              rows: Math.max(size.rows, bounds.rows),
                              cols: Math.max(size.cols, bounds.cols),
                            })
                            change(next)
                          } catch (error) {
                            fail((error as Error).message)
                          }
                        }}
                        onKeyDown={(e) => {
                          if (
                            (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
                            e.currentTarget.selectionStart === 0 &&
                            e.currentTarget.selectionEnd === e.currentTarget.value.length
                          ) {
                            e.preventDefault()
                            focus(r, c + (e.key === 'ArrowLeft' ? -1 : 1))
                          } else if (e.key === 'Enter' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                            e.preventDefault()
                            focus(r + (e.key === 'ArrowUp' || (e.key === 'Enter' && e.shiftKey) ? -1 : 1), c)
                          }
                        }}
                      />
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="office-tools office-sheet-foot">
        <button
          className="btn small"
          disabled={size.rows === maxRows}
          onClick={() => resize({ ...size, rows: Math.min(maxRows, size.rows + 20) })}
        >
          <Plus />
          Rows
        </button>
        <button
          className="btn small"
          disabled={size.cols === maxColumns}
          onClick={() => resize({ ...size, cols: size.cols + 1 })}
        >
          <Plus />
          Column
        </button>
        <small>{current?.formula ? 'Result ' + current.value : 'SUM · AVERAGE · MIN · MAX · COUNT'}</small>
      </div>
      {errorCount > 0 && (
        <small className="office-warning">
          {errorCount} invalid {errorCount === 1 ? 'formula' : 'formulas'} will be saved as plain text. Check
          references, syntax and division by zero.
        </small>
      )}
    </>
  )
}

export default function Office({ session, onClose, onSave, page }: Props) {
  const doc = session.data.kind === 'docx'
  const body = useRef<HTMLDivElement>(null)
  const [name, rename] = useState(session.name)
  const [copyName, setCopyName] = useState<string>()
  const [cells, setCells] = useState<Cells>(() => (session.data.kind === 'xlsx' ? session.data.cells : {}))
  const [dirty, mark] = useState(false)
  const [autosave, setAutosave] = useState(true)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [, setEdit] = useState(0)
  const [shared, share] = useState(false)
  const [busy, working] = useState(false)
  const [confirm, ask] = useState(false)
  const [error, fail] = useState('')
  const [words, count] = useState(0)
  const [linkStatus, setLinkStatus] = useState('')
  const changes = useRef(0)
  const copyOnly = !!page?.file && !page.owner
  const kind = doc ? 'Document' : 'Spreadsheet'
  function updateCount() {
    count(body.current?.innerText.match(/\S+/g)?.length || 0)
  }
  useLayoutEffect(() => {
    if (body.current && session.data.kind === 'docx') {
      fill(body.current, session.data.paragraphs)
      updateCount()
    }
  }, [session])
  useLayoutEffect(() => {
    if (!dirty && !busy) return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    const here = location.href
    let leaving = false
    function guard(event: Event) {
      // A canceled popstate can still be followed by the original hashchange.
      // Letting the shell see it would remount a freshly saved editor.
      if (location.href === here) {
        event.preventDefault()
        return
      }
      if (leaving || (!busy && window.confirm('Discard unsaved changes?'))) {
        leaving = true
        return
      }
      history.replaceState(null, '', here)
      event.preventDefault()
    }
    if (page) window.addEventListener('office-before-navigate', guard)
    return () => {
      window.removeEventListener('beforeunload', warn)
      window.removeEventListener('office-before-navigate', guard)
    }
  }, [dirty, busy, page])
  useEffect(() => {
    if (!page) return
    const title = document.title
    document.title = (dirty ? '• ' : '') + (name || kind) + ' · Execution Managment'
    return () => {
      document.title = title
    }
  }, [name, kind, dirty, page])
  useEffect(() => {
    if (!linkStatus) return
    const timer = setTimeout(() => setLinkStatus(''), 3000)
    return () => clearTimeout(timer)
  }, [linkStatus])
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(location.origin + location.pathname + location.hash)
      setLinkStatus('Link copied. Access stays the same.')
    } catch {
      setLinkStatus('Copy the link from your address bar.')
    }
  }
  function changed() {
    changes.current++
    setEdit(changes.current)
    setLinkStatus('')
    mark(true)
    fail('')
    ask(false)
  }
  function close() {
    if (!busy) {
      if (dirty) ask(true)
      else onClose()
    }
  }
  const defaultCopyName = name.slice(0, 143) + ' (copy)'
  async function save(download = false, copy = !download && (copyOnly || copyName !== undefined)) {
    if (busy) return
    const base = (copy ? (copyName ?? defaultCopyName) : name)
      .trim()
      .replace(/\.(docx|xlsx)$/i, '')
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
      .trim()
    if (!base) return fail('Enter a file name.')
    try {
      working(true)
      fail('')
      const version = changes.current
      const file = officeFile(
        base,
        doc ? { kind: 'docx', paragraphs: extract(body.current!) } : { kind: 'xlsx', cells },
      )
      if (download) {
        const link = document.createElement('a')
        link.href = URL.createObjectURL(file)
        link.download = file.name
        link.click()
        setTimeout(() => URL.revokeObjectURL(link.href), 1000)
      } else {
        const savedName = await onSave(file, copy ? false : shared, copy)
        if (page) {
          if (savedName) rename(savedName.slice(0, -5))
          if (changes.current === version) mark(false)
          setCopyName(undefined)
          ask(false)
          setLinkStatus('')
        } else onClose()
      }
    } catch (error) {
      if (!download && !copy && page?.file) setAutosave(false)
      fail(error instanceof Error ? error.message : 'Save failed. Download a copy before closing.')
    } finally {
      working(false)
    }
  }
  useEffect(() => {
    // Re-arm on every edit, even when the document's word count stays the same.
    if (
      !autosave ||
      !page?.file ||
      page.demo ||
      !page.owner ||
      !dirty ||
      busy ||
      error ||
      confirm ||
      historyOpen ||
      copyName !== undefined
    )
      return
    const timer = setTimeout(() => void save(false, false), 3000)
    return () => clearTimeout(timer)
  })
  useEffect(() => {
    if (!page || historyOpen) return
    function shortcut(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (!page?.demo) void save()
        else void save(true)
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  })
  const editor = (
    <div
      className="office-app"
      onKeyDown={
        page
          ? undefined
          : (e) => {
              if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                e.preventDefault()
                void save()
              }
            }
      }
    >
      <div className="office-heading">
        {page && (
          <button className="office-home" onClick={close} disabled={busy} title="Return to Files">
            <ChevronLeft size={16} />
            <img width="31" src="/mark.png" alt="" />
            Files
          </button>
        )}
        {doc ? <FileText size={21} /> : <Sheet size={21} />}
        <input
          aria-label="File name"
          maxLength={150}
          placeholder="File name"
          disabled={busy}
          readOnly={!!page?.file}
          title={page?.file ? 'Use Save a copy to choose a different name.' : undefined}
          value={name}
          onChange={(e) => {
            rename(e.target.value)
            changed()
          }}
        />
        {page?.file ? (
          <span className="office-access">
            {page.file.shared ? <Users size={15} /> : <LockKeyhole size={15} />}
            {page.file.shared ? 'Team shared' : page.file.limited ? 'Selected people' : 'Private'}
          </span>
        ) : (
          !page?.demo && (
            <select
              aria-label="Save visibility"
              value={shared ? 'shared' : 'private'}
              disabled={busy}
              onChange={(e) => {
                share(e.target.value === 'shared')
                changed()
              }}
            >
              <option value="private">Private</option>
              <option value="shared">Team shared</option>
            </select>
          )
        )}
        {page && (
          <div className="office-actions">
            {page.file && page.owner && !page.demo && (
              <button
                className="icon-btn"
                title="Version history"
                aria-label="Version history"
                disabled={busy}
                onClick={() => setHistoryOpen(true)}
              >
                <History />
              </button>
            )}
            {page.file && !page.demo && (
              <button
                className="icon-btn"
                title="Copy link to saved file"
                aria-label="Copy link"
                onClick={copyLink}
              >
                <Link2 />
              </button>
            )}
            <button
              className="icon-btn"
              disabled={busy}
              title={'Download .' + session.data.kind}
              aria-label={'Download .' + session.data.kind}
              onClick={() => void save(true)}
            >
              <Download />
            </button>
            {page.file && page.owner && !page.demo && (
              <button
                className="btn small"
                title="Save as a private copy"
                aria-label="Save a copy"
                disabled={busy}
                onClick={() => setCopyName(defaultCopyName)}
              >
                <CopyPlus />
                <span>Save a copy</span>
              </button>
            )}
            {!page.demo && (
              <button
                className="btn primary small"
                onClick={() => (copyOnly ? setCopyName(defaultCopyName) : void save())}
                disabled={busy || copyName !== undefined}
              >
                <Save />
                {busy ? 'Saving…' : copyOnly ? 'Save a copy' : page.file ? 'Save' : 'Save to Files'}
              </button>
            )}
          </div>
        )}
      </div>
      <fieldset disabled={!page && busy} className="office-work">
        {doc ? (
          <>
            <div className="office-tools" role="toolbar" aria-label="Document formatting">
              {tools.map(([label, Icon, cmd, value]) => (
                <button
                  key={label}
                  className="icon-btn"
                  aria-label={label}
                  title={label}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    body.current?.focus()
                    document.execCommand(cmd, false, value)
                    changed()
                    updateCount()
                  }}
                >
                  <Icon size={17} />
                </button>
              ))}
              <small>
                {words.toLocaleString()} {words === 1 ? 'word' : 'words'}
              </small>
            </div>
            <div className="office-viewport">
              <div
                className="office-body"
                role="textbox"
                aria-label="Document body"
                aria-multiline="true"
                ref={body}
                contentEditable={!!page || !busy}
                onInput={() => {
                  changed()
                  updateCount()
                }}
                onPaste={(e) => {
                  e.preventDefault()
                  document.execCommand('insertText', false, e.clipboardData.getData('text/plain'))
                }}
                onDrop={(e) => e.preventDefault()}
              />
            </div>
          </>
        ) : (
          <Spreadsheet
            cells={cells}
            change={(next) => {
              setCells(next)
              changed()
            }}
            fail={fail}
          />
        )}
      </fieldset>
      {error && <p role="alert">{error}</p>}
      {confirm ? (
        <div className="office-footer">
          <small>Discard unsaved changes?</small>
          <button className="btn" onClick={() => ask(false)}>
            Keep editing
          </button>
          <button className="btn" onClick={onClose}>
            Discard
          </button>
        </div>
      ) : copyName !== undefined ? (
        <form
          className="office-footer office-copy"
          onSubmit={(event) => {
            event.preventDefault()
            void save(false, true)
          }}
        >
          <input
            autoFocus
            required
            aria-label="Copy name"
            maxLength={150}
            value={copyName}
            disabled={busy}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => setCopyName(event.target.value)}
          />
          <button type="button" disabled={busy} className="btn small" onClick={() => setCopyName(undefined)}>
            Cancel
          </button>
          <button disabled={busy} className="btn primary small">
            Create private copy
          </button>
        </form>
      ) : page ? (
        <div className="office-footer">
          <strong role="status">
            {linkStatus ||
              (busy
                ? 'Saving…'
                : dirty
                  ? 'Unsaved changes'
                  : page.file
                    ? 'Saved in Files'
                    : 'New ' + kind.toLowerCase())}
          </strong>
          {!page.demo && !copyOnly && (
            <label className="office-autosave">
              <input type="checkbox" checked={autosave} onChange={(e) => setAutosave(e.target.checked)} />
              Autosave{page.file ? '' : ' after first save'}
            </label>
          )}
          <small>
            {page.demo
              ? 'Sample workspace. Download to keep your work.'
              : copyOnly
                ? 'Your edits save as a private copy.'
                : page.file?.shared || (!page.file && shared)
                  ? 'Everyone with Files access can see saved changes.'
                  : page.file?.limited ? 'Selected teammates can see your saved changes.' : 'Only you can open this file.'}
          </small>
        </div>
      ) : (
        <div className="office-footer">
          <small>
            {session.existing
              ? 'Saves a new copy. The original stays in Files.'
              : shared
                ? 'Everyone with Files access can open this copy.'
                : 'Only you can open this file.'}
          </small>
          <button className="btn" disabled={busy} onClick={() => void save(true)}>
            <Download />
            Download .{session.data.kind}
          </button>
          <button className="btn primary" disabled={busy} onClick={() => void save()}>
            <Save />
            {busy ? 'Saving…' : 'Save to Files'}
          </button>
        </div>
      )}
    </div>
  )
  return page ? (
    <main className="office-page" aria-label={kind}>
      {editor}
      {historyOpen && page.file && (
        <FileRecovery fileId={page.file.id} onClose={() => setHistoryOpen(false)} />
      )}
    </main>
  ) : (
    <Modal title={kind} onClose={close} wide>
      {editor}
    </Modal>
  )
}
