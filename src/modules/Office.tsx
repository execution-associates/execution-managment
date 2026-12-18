import { useEffect, useMemo, useRef, useState } from 'react'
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
} from 'lucide-react'
import { Modal } from '../ui'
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

type Session = { name: string; data: OfficeData; existing: boolean }
type Props = { session: Session; onClose: () => void; onSave: (file: File, shared: boolean) => Promise<void> }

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
  const [size, resize] = useState(() => dimensions(cells))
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
                <th scope="col" key={c}>
                  {String.fromCharCode(65 + c)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: size.rows }, (_, r) => (
              <tr key={r}>
                <th scope="row">{r + 1}</th>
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
                          if (e.key === 'Enter' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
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

export default function Office({ session, onClose, onSave }: Props) {
  const doc = session.data.kind === 'docx'
  const body = useRef<HTMLDivElement>(null)
  const [name, rename] = useState(session.name)
  const [cells, setCells] = useState<Cells>(() => (session.data.kind === 'xlsx' ? session.data.cells : {}))
  const [dirty, mark] = useState(false)
  const [shared, share] = useState(false)
  const [busy, working] = useState(false)
  const [confirm, ask] = useState(false)
  const [error, fail] = useState('')
  const [words, count] = useState(0)
  function updateCount() {
    count(body.current?.innerText.match(/\S+/g)?.length || 0)
  }
  useEffect(() => {
    if (body.current && session.data.kind === 'docx') {
      fill(body.current, session.data.paragraphs)
      updateCount()
    }
  }, [session])
  useEffect(() => {
    if (!dirty) return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])
  function changed() {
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
  const base = name
    .trim()
    .replace(/\.(docx|xlsx)$/i, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .trim()
  async function save(download = false) {
    if (busy) return
    if (!base) return fail('Enter a file name.')
    try {
      working(true)
      fail('')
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
        await onSave(file, shared)
        onClose()
      }
    } catch (error) {
      fail(error instanceof Error ? error.message : 'Save failed. Download a copy before closing.')
    } finally {
      working(false)
    }
  }
  return (
    <Modal title={doc ? 'Document' : 'Spreadsheet'} onClose={close} wide>
      <div
        className="office-app"
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
            e.preventDefault()
            void save()
          }
        }}
      >
        <div className="office-heading">
          {doc ? <FileText size={21} /> : <Sheet size={21} />}
          <input
            aria-label="File name"
            maxLength={150}
            placeholder="File name"
            disabled={busy}
            value={name}
            onChange={(e) => {
              rename(e.target.value)
              changed()
            }}
          />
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
        </div>
        <fieldset disabled={busy} className="office-work">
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
                  contentEditable={!busy}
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
    </Modal>
  )
}
