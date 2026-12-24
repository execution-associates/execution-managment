import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import Collections from '../src/Collections'
import RecordEditor from '../src/collections-ui/RecordEditor'
import { visibleLinkChanges, valueLabel } from '../src/collections-ui/record-display'
import { defaultRowAccess, type FieldDef, type ObjectDef } from '../src/collections-model'
import type { PageProps } from '../src/model'

afterEach(() => vi.unstubAllGlobals())

it('renders guidance locally without fetching workspace objects in Sample mode', () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const html = renderToStaticMarkup(<Collections {...({ demo: true } as PageProps)} />)
  expect(html).toContain('Custom objects are available in your workspace')
  expect(html).not.toContain('New object')
  expect(fetch).not.toHaveBeenCalled()
})

it('blocks the hosted demo hostname independently of sample mode', () => {
  vi.stubGlobal('location', { hostname: 'crm-demo.execution.associates' })
  const html = renderToStaticMarkup(<Collections {...({ demo: false } as PageProps)} />)
  expect(html).toContain('Custom objects are available in your workspace')
  expect(html).not.toContain('New object')
})

it('sends only changed visible link IDs', () => {
  const keep = { id: 'keep', label: 'Same name' }
  const remove = { id: 'remove', label: 'Same name' }
  const add = { id: 'add', label: 'Same name' }
  expect(visibleLinkChanges([keep, remove], [keep, add, add])).toEqual({
    add: ['add'],
    remove: ['remove'],
  })
  expect(visibleLinkChanges([keep], [{ ...keep, label: 'Renamed' }])).toEqual({
    add: [],
    remove: [],
  })
})

it('retains false and zero and uses choice labels in view rows', () => {
  const field: FieldDef = {
    key: 'status',
    name: 'Status',
    type: 'multiSelect',
    editable: true,
    archived: false,
    required: false,
    help: '',
    options: [{ value: 'in_progress', label: 'In progress' }],
  }
  expect(valueLabel(false, undefined, [])).toBe('No')
  expect(valueLabel(0, undefined, [])).toBe('0')
  expect(valueLabel(['in_progress', 'unknown'], field, [])).toBe('In progress, unknown')
})

it('renders typed inputs when the definition allows entry', () => {
  const field = { editable: true, archived: false, required: false, help: '' }
  const object: ObjectDef = {
    key: 'leases',
    name: 'Lease',
    plural: 'Leases',
    description: '',
    icon: '',
    nameLabel: 'Address',
    revision: 1,
    archived: false,
    can: { ...defaultRowAccess.member, manage: false },
    fields: [
      { ...field, key: 'amount', name: 'Amount', type: 'currency', currency: 'USD' },
      { ...field, key: 'starts', name: 'Starts', type: 'date' },
      { ...field, key: 'tenant', name: 'Tenant', type: 'link', target: 'contacts' },
      { ...field, key: 'balance', name: 'Read-only balance', type: 'number', editable: false },
      { ...field, key: 'archived', name: 'Archived field', type: 'text', archived: true },
    ],
  }
  const html = renderToStaticMarkup(
    <RecordEditor object={object} members={[]} memberId="test-member" close={vi.fn()} save={vi.fn()} />,
  )
  expect(html).toContain('Address')
  expect(html).toContain('Amount (USD)')
  expect(html).toContain('type="number"')
  expect(html).toContain('type="date"')
  expect(html).toContain('Find a record to link')
  expect(html).not.toContain('Read-only balance')
  expect(html).not.toContain('Archived field')
})
