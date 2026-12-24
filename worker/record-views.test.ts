import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import RecordViews from '../src/RecordViews'
import { describe, expect, it } from 'vitest'
import {
  calendarWeeks,
  cell,
  dateKey,
  defaultLayout,
  groupRows,
  matches,
  normalizeLayout,
  parseLayout,
  readViews,
  serializeLayout,
  sumColumn,
  visibleRows,
  type Column,
  type Row,
} from '../src/record-views'

const columns: Column[] = [
  { key: 'name', label: 'Name' },
  { key: 'stage', label: 'Stage' },
  { key: 'amount', label: 'Amount', type: 'currency' },
  { key: 'due', label: 'Due', type: 'date' },
]

const rows: Row[] = [
  { id: 'record-a', values: { name: 'Example 10', stage: 'Open', amount: '$1,200.25', due: '2028-02-29' } },
  { id: 'record-b', values: { name: 'Example 2', stage: 'Open', amount: '20', due: '2028-02-01T02:00:00Z' } },
  { id: 'record-c', values: { name: 'Example 1', stage: 'Done', amount: '', due: '2026-02-29' } },
  { id: 'record-d', values: { name: 'Example 2', amount: 'invalid', due: '' } },
]

describe('record view layouts', () => {
  it('renders optional edit and team controls with caller permissions', () => {
    const base = { storageKey: 'test', columns, rows, onOpen: () => {} }
    const personal = renderToStaticMarkup(createElement(RecordViews, base))
    expect(personal).toContain('aria-label="Open Example 10"')
    expect(personal).not.toContain('Team views')
    expect(personal).not.toContain('aria-label="Edit Name')
    const editable = renderToStaticMarkup(
      createElement(RecordViews, {
        ...base,
        editableKeys: ['name'],
        onEdit: async () => {},
        shared: { area: 'projects', publish: false },
      }),
    )
    expect(editable).toContain('Team views')
    expect(editable).toContain('aria-label="Edit Name: Example 10"')
    expect(editable).not.toContain('aria-label="Edit Stage')
    expect(editable).not.toContain('Publish current view')
  })

  it('validates version, strips unknown fields and reconciles changes to the available columns', () => {
    const layout = parseLayout(
      JSON.stringify({
        version: 1,
        layout: {
          name: ' Team layout ',
          mode: 'kanban',
          order: ['amount', 'missing', 'amount'],
          hidden: ['missing', 'name'],
          sort: { key: 'amount', direction: 'desc' },
          group: 'stage',
          date: 'missing',
          filters: [
            { key: 'stage', operator: 'equals', value: 'Open', id: 'record-a' },
            { key: 'name', operator: 'unknown', value: 'Example' },
          ],
          rules: [{ key: 'due', operator: 'empty', tone: 'bad' }],
          totals: ['name', 'amount'],
          rows,
        },
      }),
      columns,
    )
    expect(layout).toEqual({
      name: 'Team layout',
      mode: 'kanban',
      order: ['amount', 'name', 'stage', 'due'],
      hidden: ['name'],
      sort: { key: 'amount', direction: 'desc' },
      group: 'stage',
      date: 'due',
      filters: [{ key: 'stage', operator: 'equals', value: 'Open' }],
      rules: [],
      totals: ['amount'],
    })
    if (!layout) throw new Error('Expected a valid layout')
    const serialized = serializeLayout(layout, columns)
    expect(serialized).not.toContain('record-a')
    expect(serialized).not.toContain('$1,200.25')
    expect(parseLayout(serialized, columns)).toEqual(layout)
    expect(parseLayout(serialized, [{ key: 'other', label: 'Other' }])).toBeNull()
    expect(parseLayout(serialized.replace('"version": 1', '"version": 2'), columns)).toBeNull()
    expect(parseLayout('{broken', columns)).toBeNull()
    expect(parseLayout(' '.repeat(500001), columns)).toBeNull()
  })

  it('recovers the active view safely and keeps at least one column visible', () => {
    const defaults = defaultLayout(columns)
    expect(readViews('[]', columns)).toEqual({ active: 0, views: [defaults] })
    const loaded = readViews(
      JSON.stringify({
        version: 1,
        active: 9,
        views: [
          {
            ...defaults,
            hidden: defaults.order,
            sort: { key: '__proto__', direction: 'desc' },
          },
        ],
      }),
      columns,
    )
    expect(loaded.active).toBe(0)
    expect(loaded.views[0].hidden).toHaveLength(3)
    expect(loaded.views[0].sort).toBeNull()
    expect(cell(rows[0], 'constructor')).toBe('')
    expect(normalizeLayout({}, []).hidden).toEqual([])
  })
})

describe('record view results', () => {
  it('combines filters and sorts normalized numbers with empty or invalid values last', () => {
    const layout = normalizeLayout(
      {
        filters: [
          { key: 'stage', operator: 'contains', value: 'oP' },
          { key: 'due', operator: 'not empty' },
        ],
        sort: { key: 'amount', direction: 'asc' },
      },
      columns,
    )
    expect(visibleRows(rows, columns, layout).map(({ id }) => id)).toEqual(['record-b', 'record-a'])
    expect(
      visibleRows(rows, columns, { ...layout, filters: [], sort: { key: 'amount', direction: 'desc' } }).map(
        ({ id }) => id,
      ),
    ).toEqual(['record-a', 'record-b', 'record-c', 'record-d'])
    expect(
      visibleRows(rows, columns, { ...layout, filters: [], sort: { key: 'name', direction: 'asc' } }).map(
        ({ id }) => id,
      ),
    ).toEqual(['record-c', 'record-b', 'record-d', 'record-a'])
    expect(matches(rows[0], { key: 'due', operator: 'greater than', value: '2028-02-15' }, columns[3])).toBe(
      true,
    )
    expect(matches(rows[0], { key: 'amount', operator: 'less than', value: '1200' }, columns[2])).toBe(false)
    expect(sumColumn(rows, 'amount')).toBe(1220.25)
    expect(sumColumn(rows.slice(2), 'amount')).toBeNull()
  })

  it('groups blank values and handles date-only and timestamp values without shifting days', () => {
    expect([...groupRows(rows, 'stage')].map(([name, group]) => [name, group.length])).toEqual([
      ['Open', 2],
      ['Done', 1],
      ['', 1],
    ])
    expect(dateKey('2028-02-01T23:00:00-08:00')).toBe('2028-02-01')
    expect(dateKey('2026-02-29')).toBeNull()
    expect(dateKey('2028-02-29')).toBe('2028-02-29')
    expect(calendarWeeks('2028-02').flat()).toHaveLength(35)
    expect(calendarWeeks('2028-02')[0][0]).toBe('2028-01-30')
    expect(calendarWeeks('2028-02').flat()).toContain('2028-02-29')
  })
})
