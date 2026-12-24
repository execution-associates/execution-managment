import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  calendarWeeks,
  cell,
  dateKey,
  groupRows,
  sumColumn,
  type Column,
  type Layout,
  type Row,
} from './record-views'
import { recordTitle, recordTone } from './record-views-settings'

type DisplayProps = {
  rows: Row[]
  layout: Layout
  columns: Column[]
  byKey: Map<string, Column>
  onOpen: (id: string) => void
}

const formatTotal = new Intl.NumberFormat(undefined, { maximumFractionDigits: 12 })

export function RecordTotals({ rows, layout, byKey }: Pick<DisplayProps, 'rows' | 'layout' | 'byKey'>) {
  if (!layout.totals.length) return null
  return (
    <dl className="record-views-totals" aria-label="Totals for filtered records">
      {layout.totals.map((key) => {
        const sum = sumColumn(rows, key)
        return (
          <div key={key}>
            <dt>{byKey.get(key)?.label}</dt>
            <dd>{sum === null ? '—' : formatTotal.format(sum)}</dd>
          </div>
        )
      })}
    </dl>
  )
}

function openLabel(row: Row, columns: Column[]) {
  return `Open ${recordTitle(row, columns)}`
}

function Subtotals({ rows, layout, byKey }: Pick<DisplayProps, 'rows' | 'layout' | 'byKey'>) {
  if (!layout.group || !layout.totals.length) return null
  return (
    <span className="record-views-subtotals">
      {layout.totals.map((key) => {
        const value = sumColumn(rows, key)
        return (
          <span key={key}>
            {byKey.get(key)?.label} · {value === null ? '—' : formatTotal.format(value)}
          </span>
        )
      })}
    </span>
  )
}

export function RecordTable({
  rows,
  layout,
  columns,
  byKey,
  onOpen,
  onSort,
  onMove,
  editableKeys,
  canEditRow,
  onEdit,
}: DisplayProps & {
  onMove: (source: string, target: string) => void
  onSort: (key: string) => void
  editableKeys?: string[]
  canEditRow?: (id: string) => boolean
  onEdit?: (id: string, key: string, value: string) => Promise<void>
}) {
  const groups = groupRows(rows, layout.group)
  const source = useRef('')
  return (
    <div className="record-views-scroll" tabIndex={0} role="region" aria-label="Record table">
      <table>
        <thead>
          <tr>
            {columns.map(({ key, label }) => {
              const direction = layout.sort?.key === key ? layout.sort.direction : null
              return (
                <th
                  scope="col"
                  key={key}
                  draggable
                  title="Drag to move this column, or use Customize view"
                  onDragStart={(event) => {
                    source.current = key
                    event.dataTransfer.effectAllowed = 'move'
                    event.dataTransfer.setData('application/x-crm-column', key)
                  }}
                  onDragOver={(event) => {
                    if (source.current) event.preventDefault()
                  }}
                  onDrop={(event) => {
                    if (!source.current) return
                    event.preventDefault()
                    onMove(source.current, key)
                    source.current = ''
                  }}
                  onDragEnd={() => {
                    source.current = ''
                  }}
                  aria-sort={direction ? (direction === 'asc' ? 'ascending' : 'descending') : undefined}
                >
                  <button type="button" onClick={() => onSort(key)}>
                    {label}
                    {direction && <span aria-hidden="true"> {direction === 'asc' ? '↑' : '↓'}</span>}
                  </button>
                </th>
              )
            })}
            <th scope="col">Action</th>
          </tr>
        </thead>
        {[...groups].map(([name, entries]) => (
          <tbody key={name}>
            {layout.group !== null && (
              <tr className="record-views-group">
                <th scope="rowgroup" colSpan={columns.length + 1}>
                  {name || 'Unassigned'} <span>({entries.length})</span>
                  <Subtotals rows={entries} layout={layout} byKey={byKey} />
                </th>
              </tr>
            )}
            {entries.map((row) => (
              <tr key={row.id} data-tone={recordTone(row, layout, byKey)}>
                {columns.map(({ key, label }) => (
                  <td key={key}>
                    {onEdit && editableKeys?.includes(key) && (!canEditRow || canEditRow(row.id)) ? (
                      <EditableCell
                        label={label}
                        value={cell(row, key)}
                        onSave={(value) => onEdit(row.id, key, value)}
                      />
                    ) : (
                      cell(row, key) || '—'
                    )}
                  </td>
                ))}
                <td>
                  <button type="button" aria-label={openLabel(row, columns)} onClick={() => onOpen(row.id)}>
                    Open
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  )
}

function EditableCell({
  label,
  value,
  onSave,
}: {
  label: string
  value: string
  onSave: (value: string) => Promise<void>
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const edit = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  const editing = draft !== null

  useEffect(() => {
    if (editing) input.current?.focus()
    else if (restoreFocus.current) {
      restoreFocus.current = false
      edit.current?.focus()
    }
  }, [editing])

  function close() {
    restoreFocus.current = true
    setDraft(null)
    setError('')
  }

  async function submit() {
    if (draft === null || pending) return
    if (draft === value) {
      close()
      return
    }
    setPending(true)
    setError('')
    try {
      await onSave(draft)
      close()
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : typeof failure === 'string'
            ? failure
            : 'Could not save this change.',
      )
      input.current?.focus()
    } finally {
      setPending(false)
    }
  }

  if (draft === null)
    return (
      <button
        ref={edit}
        type="button"
        className="record-views-edit"
        aria-label={`Edit ${label}: ${value || 'empty'}`}
        onClick={() => setDraft(value)}
      >
        {value || '—'} <span aria-hidden="true">✎</span>
      </button>
    )

  return (
    <div className="record-views-cell-editor" aria-busy={pending}>
      <input
        ref={input}
        aria-label={label}
        aria-invalid={!!error}
        value={draft}
        readOnly={pending}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault()
            void submit()
          } else if (event.key === 'Escape' && !pending) {
            event.preventDefault()
            event.stopPropagation()
            close()
          }
        }}
      />
      <div className="record-views-actions">
        <button type="button" disabled={pending} onClick={() => void submit()}>
          {pending ? 'Saving…' : 'Save'}
        </button>
        <button type="button" disabled={pending} onClick={close}>
          Cancel
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  )
}

function RecordCard({
  row,
  columns,
  layout,
  byKey,
  onOpen,
  compact = false,
}: Omit<DisplayProps, 'rows'> & {
  row: Row
  compact?: boolean
}) {
  const titleColumn = columns.find(({ key }) => cell(row, key).trim())?.key
  const fields = columns.filter(({ key }) => key !== titleColumn && cell(row, key).trim())
  return (
    <button
      type="button"
      className="record-views-card"
      data-tone={recordTone(row, layout, byKey)}
      aria-label={openLabel(row, columns)}
      onClick={() => onOpen(row.id)}
    >
      <strong>{titleColumn === undefined ? 'Untitled record' : cell(row, titleColumn)}</strong>
      {!compact && fields.length > 0 && (
        <span className="record-views-card-fields">
          {fields.map(({ label, key }) => (
            <span key={key}>
              <span>{label}</span> {cell(row, key)}
            </span>
          ))}
        </span>
      )}
    </button>
  )
}

export function RecordBoard({ rows, ...props }: DisplayProps) {
  return (
    <div className="record-views-board" role="region" aria-label="Kanban board" tabIndex={0}>
      {[...groupRows(rows, props.layout.group)].map(([name, entries]) => (
        <section key={name} className="record-views-lane">
          <h3>
            {props.layout.group === null ? 'All records' : name || 'Unassigned'} <span>{entries.length}</span>
          </h3>
          <Subtotals rows={entries} layout={props.layout} byKey={props.byKey} />
          <ul>
            {entries.map((row) => (
              <li key={row.id}>
                <RecordCard {...props} row={row} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

const monthFormat = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'long', timeZone: 'UTC' })
const dayFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeZone: 'UTC' })
const weekdayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short', timeZone: 'UTC' })
const weekdays = Array.from({ length: 7 }, (_, day) =>
  weekdayFormat.format(new Date(Date.UTC(2024, 0, 7 + day))),
)

export function RecordCalendar({ rows, ...props }: DisplayProps) {
  const monthId = useId()
  const [month, setMonth] = useState(() => {
    const today = new Date()
    return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`
  })
  const dateColumn = props.layout.date
  const byDay = useMemo(() => {
    const days = new Map<string | null, Row[]>()
    for (const row of rows) {
      const day = dateColumn === null ? null : dateKey(cell(row, dateColumn))
      const entries = days.get(day)
      if (entries) entries.push(row)
      else days.set(day, [row])
    }
    return days
  }, [rows, dateColumn])

  function shift(offset: number) {
    const date = new Date(month + '-01T00:00:00Z')
    date.setUTCMonth(date.getUTCMonth() + offset)
    setMonth(date.toISOString().slice(0, 7))
  }

  if (dateColumn === null)
    return <p className="record-views-empty">Choose a date field under Customize view.</p>
  const undated = byDay.get(null) ?? []
  const weeks = calendarWeeks(month)
  const hasRecords = weeks.some((week) => week.some((day) => day.startsWith(month) && byDay.has(day)))
  return (
    <div className="record-views-calendar">
      <div className="record-views-month">
        <button
          type="button"
          aria-label="Previous month"
          disabled={month === '0001-01'}
          onClick={() => shift(-1)}
        >
          ←
        </button>
        <h3 id={monthId} aria-live="polite">
          {monthFormat.format(new Date(month + '-01T00:00:00Z'))}
        </h3>
        <button type="button" aria-label="Next month" disabled={month === '9998-12'} onClick={() => shift(1)}>
          →
        </button>
      </div>
      {!hasRecords && <p className="record-views-empty">No records for this month.</p>}
      <div className="record-views-weekdays" aria-hidden="true">
        {weekdays.map((day, index) => (
          <span key={index}>{day}</span>
        ))}
      </div>
      <ol className="record-views-days" aria-labelledby={monthId}>
        {weeks.flat().map((day) => {
          const inMonth = day.startsWith(month)
          const entries = inMonth ? (byDay.get(day) ?? []) : []
          return (
            <li
              key={day}
              data-empty={!entries.length}
              className={inMonth ? '' : 'record-views-outside'}
              aria-hidden={!inMonth || undefined}
            >
              {inMonth && (
                <>
                  <time dateTime={day} aria-label={dayFormat.format(new Date(day + 'T00:00:00Z'))}>
                    <span className="record-views-day-number" aria-hidden="true">
                      {Number(day.slice(-2))}
                    </span>
                    <span className="record-views-day-agenda" aria-hidden="true">
                      {dayFormat.format(new Date(day + 'T00:00:00Z'))}
                    </span>
                  </time>
                  {entries.map((row) => (
                    <RecordCard key={row.id} {...props} row={row} compact />
                  ))}
                </>
              )}
            </li>
          )
        })}
      </ol>
      {undated.length > 0 && (
        <details className="record-views-undated">
          <summary>Without a valid date ({undated.length})</summary>
          <ul>
            {undated.map((row) => (
              <li key={row.id}>
                <RecordCard {...props} row={row} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}
