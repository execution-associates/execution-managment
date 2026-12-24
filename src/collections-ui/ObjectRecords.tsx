import { useState } from 'react'
import { Plus, Search } from 'lucide-react'
import RecordViews from '../RecordViews'
import type { ObjectDef, RecordPage } from '../collections-model'
import type { PageProps } from '../model'
import { api } from '../ui'
import { CollectionFeedback, EmptyCollection } from './Feedback'
import RecordEditor from './RecordEditor'
import { memberLabel, recordValue } from './record-display'
import { useCollectionResource } from './use-collection-resource'

const pageSize = 50

export default function ObjectRecords({
  object,
  props,
  open,
  refreshKey,
}: {
  object: ObjectDef
  props: PageProps
  open: (id: string) => void
  refreshKey: number
}) {
  const { id: memberId } = props.me
  const members = props.data.members
  const [input, setInput] = useState('')
  const [query, setQuery] = useState('')
  const [offset, setOffset] = useState(0)
  const [deleted, setDeleted] = useState(false)
  const [adding, setAdding] = useState(false)
  const path = 'collections/' + encodeURIComponent(object.key) + '/records'
  const params = new URLSearchParams({ q: query, offset: String(offset), limit: String(pageSize) })
  if (deleted) params.set('deleted', 'true')
  const list = useCollectionResource<RecordPage>(path + '?' + params, refreshKey)
  const fields = object.fields.filter(({ archived }) => !archived)
  const columns = [
    { key: 'name', label: object.nameLabel, type: 'text' },
    ...fields.map(({ key, name, type, currency }) => ({
      key,
      label: currency ? name + ' (' + currency + ')' : name,
      type,
    })),
    { key: 'ownerId', label: 'Owner', type: 'text' },
    { key: 'updatedAt', label: 'Updated', type: 'datetime' },
  ]
  const rows = (list.data?.records ?? []).map((record) => ({
    id: record.id,
    values: {
      ...Object.fromEntries(fields.map((field) => [field.key, recordValue(record, field, members)])),
      name: record.name,
      ownerId: record.ownerId ? memberLabel(record.ownerId, members) : '',
      updatedAt: record.updatedAt,
    },
  }))
  const total = list.data?.total ?? 0
  const canDelete = object.can.delete !== 'none'
  const inline = fields.filter(
    (field) =>
      field.editable && ['text', 'email', 'phone', 'url', 'number', 'currency', 'date'].includes(field.type),
  )
  async function editCell(id: string, key: string, text: string) {
    const record = list.data?.records.find((row) => row.id === id)
    if (deleted || !record?.can.update) throw new Error('Reload this record to check access.')
    const field = inline.find((f) => f.key === key)
    if (!field && key !== 'name') throw new Error('Open the record to edit this field.')
    const value = text.trim()
    const number = field?.type === 'number' || field?.type === 'currency'
    if (number && value && !Number.isFinite(Number(value))) throw new Error('Enter a number.')
    const patch =
      key === 'name' ? { name: value } : { values: { [key]: !value ? null : number ? Number(value) : value } }
    await api(path + '/' + encodeURIComponent(id), { revision: record.revision, ...patch }, 'PATCH')
    list.reload()
  }

  return (
    <section className="work-panel">
      <div className="work-panel-head collections-wrap">
        <div>
          <h3>{deleted ? 'Deleted records' : 'Records'}</h3>
          {list.data && (
            <p>
              {total.toLocaleString()} {total === 1 ? 'record' : 'records'}
              {query ? ' found' : ''}
            </p>
          )}
        </div>
        <div className="work-inline work-inline-wrap">
          {canDelete && (
            <button
              type="button"
              className="work-button"
              onClick={() => {
                setDeleted(!deleted)
                setOffset(0)
              }}
            >
              {deleted ? 'Current records' : 'Deleted records'}
            </button>
          )}
          {object.can.create && !deleted && (
            <button type="button" className="btn primary" onClick={() => setAdding(true)}>
              <Plus size={16} aria-hidden="true" /> New {object.name}
            </button>
          )}
        </div>
      </div>
      <div className="work-panel-body collections-content">
        <form
          className="work-inline collections-search"
          onSubmit={(event) => {
            event.preventDefault()
            setOffset(0)
            setQuery(input.trim())
          }}
        >
          <input
            type="search"
            aria-label="Search records"
            placeholder="Search records"
            value={input}
            onChange={(event) => {
              setInput(event.target.value)
              if (!event.target.value) {
                setQuery('')
                setOffset(0)
              }
            }}
          />
          <button className="work-button" type="submit">
            <Search size={15} aria-hidden="true" /> Search
          </button>
        </form>
        <CollectionFeedback loading={list.loading} error={list.error} retry={list.reload} />
        {list.data && !rows.length && (
          <EmptyCollection
            title={query ? 'No matching records' : deleted ? 'No deleted records' : 'No records yet'}
            description={
              query
                ? 'Try a different search.'
                : deleted
                  ? 'Deleted records you can restore will appear here.'
                  : 'Records you can access will appear here.'
            }
          />
        )}
        {list.data && rows.length > 0 && (
          <RecordViews
            storageKey={'collections:' + memberId + ':' + object.key + (deleted ? ':deleted' : '')}
            columns={columns}
            rows={rows}
            onOpen={open}
            editableKeys={['name', ...inline.map((f) => f.key)]}
            canEditRow={(id) =>
              !deleted && !list.loading && !!list.data?.records.find((row) => row.id === id)?.can.update
            }
            onEdit={editCell}
          />
        )}
        {(offset > 0 || total > pageSize) && (
          <nav className="work-inline work-inline-wrap collections-between" aria-label="Record pages">
            <p className="collections-muted">
              {rows.length > 0
                ? 'Records ' + (offset + 1) + '–' + (offset + rows.length) + ' of ' + total + '. '
                : ''}
              Saved views apply to this page.
            </p>
            <div className="work-inline">
              <button
                className="work-button"
                type="button"
                disabled={!offset || list.loading}
                onClick={() => setOffset(Math.max(0, offset - pageSize))}
              >
                Previous
              </button>
              <button
                className="work-button"
                type="button"
                disabled={offset + pageSize >= total || list.loading}
                onClick={() => setOffset(offset + pageSize)}
              >
                Next
              </button>
            </div>
          </nav>
        )}
      </div>
      {adding && (
        <RecordEditor
          object={object}
          members={members}
          memberId={memberId}
          close={() => setAdding(false)}
          save={async (body) => {
            const result = await api<{ record: { id: string } }>(path, body)
            props.notify('Record created')
            list.reload()
            open(result.record.id)
          }}
        />
      )}
    </section>
  )
}
