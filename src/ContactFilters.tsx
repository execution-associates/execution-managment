import { useEffect, useState } from 'react'
import { ListPlus, Plus, Search, SlidersHorizontal, Trash2, X } from 'lucide-react'
import { api, Field, Modal } from './ui'
import { tagList } from './crm-data'
import {
  emptyFilters,
  fields,
  operators,
  labels,
  importedName,
  takesValue,
  usable,
  type Criteria,
  type FieldKey,
  type Rule,
  type FilterCatalog,
} from './contact-filters'
import type { Contact } from './model'
import './contact-filters.css'

const fieldKeys = Object.keys(fields) as FieldKey[]
type Props = {
  campaign?: React.ReactNode
  criteria: Criteria
  change: (f: Criteria) => void
  rows: Contact[]
  demo: boolean
  selected: string[]
  clearSelected: () => void
  total?: number
  loading: boolean
  refresh: () => void
  version: number
  notify: (text: string) => void
}
export default function ContactFilters({
  campaign,
  criteria: f,
  change,
  rows,
  demo,
  selected,
  clearSelected,
  total,
  loading,
  refresh,
  version,
  notify,
}: Props) {
  const [catalog, catalogue] = useState<FilterCatalog>({ lists: [], tags: [] })
  const [open, setOpen] = useState<'create' | 'delete' | null>(null)
  const [name, setName] = useState('')
  const [kind, setKind] = useState('empty')
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [issue, setIssue] = useState(false)
  const [reload, again] = useState(0)
  const [destination, choose] = useState('')
  useEffect(() => {
    if (demo) return
    const ac = new AbortController()
    api<FilterCatalog>('contact-lists', undefined, 'GET', ac.signal).then(
      (res) => {
        if (!ac.signal.aborted) {
          catalogue(res)
          setIssue(false)
        }
      },
      () => {
        if (!ac.signal.aborted) setIssue(true)
      },
    )
    return () => ac.abort()
  }, [demo, version, reload])
  const tags = demo ? [...new Set(rows.flatMap((c) => tagList(c.tags)))].sort() : catalog.tags
  const imports = tags.filter((t) => t.toLowerCase().startsWith('list:'))
  const active = catalog.lists.find((l) => l.id === f.list)
  const available = catalog.lists.filter((l) => !l.smart && l.editable && l.id !== f.list)
  const rule = (r: Rule, index: number) =>
    change({ ...f, rules: f.rules.map((old, i) => (i === index ? r : old)) })
  const add = (r: Rule) => change({ ...f, rules: [...f.rules, r] })
  const incomplete = f.rules.some((r) => !usable(r))
  const smart =
    !!(f.q.trim() || f.rules.length || f.list) &&
    !incomplete &&
    (!f.list || f.list.toLowerCase().startsWith('list:'))
  const count = total?.toLocaleString()
  const reset = () => {
    clearSelected()
    choose('')
    fail('')
    setOpen(null)
  }
  async function save(action: string) {
    fail('')
    wait(true)
    try {
      const result = await api<{ id?: string; changed?: number }>('contact-lists', {
        action,
        id: action === 'add' ? destination : f.list,
        filters:
          action === 'create' && (kind === 'smart' || kind === 'snapshot')
            ? { ...f, q: f.q.trim() }
            : emptyFilters,
        name,
        kind,
        ids: action === 'create' && kind !== 'selected' ? [] : selected,
      })
      if (action === 'create' || action === 'delete') {
        const list = await api<Pick<FilterCatalog, 'lists'>>('contact-lists?listsOnly=1')
        catalogue((old) => ({ ...old, lists: list.lists }))
        change({ ...emptyFilters, list: result.id || '' })
        notify(action === 'create' ? 'List created' : 'List deleted. Contacts kept.')
      } else {
        notify(
          (result.changed || 0).toLocaleString() +
            (action === 'add' ? ' added to list' : ' removed from list'),
        )
        if (action === 'remove') refresh()
      }
      reset()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  const listOptions = (smart: boolean) =>
    catalog.lists
      .filter((l) => l.smart === smart)
      .map((l) => (
        <option key={l.id} value={l.id}>
          {l.name}
        </option>
      ))
  const tagOptions = tags.map((t) => (
    <option key={t} value={t}>
      {t}
    </option>
  ))
  return (
    <div className="contact-filters">
      <div className="cf-bar">
        <label className="cf-search">
          <Search size={16} />
          <input
            type="search"
            maxLength={200}
            aria-label="Search contacts"
            placeholder="Search name, company, tag or phone"
            value={f.q}
            onChange={(e) => change({ ...f, q: e.target.value })}
          />
        </label>
        <select
          aria-label="Filter by list"
          value={f.list}
          onChange={(e) => change({ ...f, list: e.target.value })}
        >
          <option value="">All lists</option>
          {imports.length > 0 && (
            <optgroup label="Imported lists">
              {imports.map((t) => (
                <option key={t} value={t}>
                  {importedName(t)}
                </option>
              ))}
            </optgroup>
          )}
          {catalog.lists.some((l) => !l.smart) && (
            <optgroup label="Manual lists">{listOptions(false)}</optgroup>
          )}
          {catalog.lists.some((l) => l.smart) && <optgroup label="Smart lists">{listOptions(true)}</optgroup>}
        </select>
        <select
          aria-label="Filter by tag"
          value=""
          disabled={f.rules.length >= 12}
          onChange={(e) => {
            if (e.target.value) add({ field: 'tag', op: 'equals', value: e.target.value })
          }}
        >
          <option value="">{f.rules.some((r) => r.field === 'tag') ? 'Add tag' : 'All tags'}</option>
          {tagOptions}
        </select>
        <button
          className="btn small"
          disabled={f.rules.length >= 12}
          onClick={() => add({ field: 'phone', op: 'present', value: '' })}
        >
          <SlidersHorizontal size={15} />
          Add condition
        </button>
        {!demo && (
          <button
            className="btn small"
            onClick={() => {
              setName('')
              setKind(selected.length ? 'selected' : smart ? 'smart' : 'empty')
              fail('')
              setOpen('create')
            }}
          >
            <ListPlus size={16} />
            New list
          </button>
        )}
      </div>
      {!!f.rules.length && (
        <div className="cf-rules">
          <div className="cf-line">
            <select
              aria-label="Combine conditions"
              value={f.mode}
              onChange={(e) => change({ ...f, mode: e.target.value === 'all' ? 'all' : 'any' })}
            >
              <option value="all">Match all (AND)</option>
              <option value="any">Match any (OR)</option>
            </select>
            <small>Within the selected list and search</small>
          </div>
          {f.rules.map((r, i) => (
            <div className="cf-rule" key={i}>
              <select
                aria-label={'Field ' + (i + 1)}
                value={r.field}
                onChange={(e) => {
                  const field = e.target.value as FieldKey
                  rule({ field, op: operators(field)[0], value: '' }, i)
                }}
              >
                {fieldKeys.map((k) => (
                  <option key={k} value={k}>
                    {fields[k]}
                  </option>
                ))}
              </select>
              <select
                aria-label={'Operator ' + (i + 1)}
                value={r.op}
                onChange={(e) => rule({ ...r, op: e.target.value as Rule['op'] }, i)}
              >
                {operators(r.field).map((k) => (
                  <option key={k} value={k}>
                    {labels[k]}
                  </option>
                ))}
              </select>
              {takesValue(r.op) &&
                (r.field === 'tag' ? (
                  <select
                    aria-label={'Value ' + (i + 1)}
                    value={r.value}
                    onChange={(e) => rule({ ...r, value: e.target.value }, i)}
                  >
                    <option value="">Choose tag</option>
                    {tagOptions}
                  </select>
                ) : (
                  <input
                    aria-label={'Value ' + (i + 1)}
                    maxLength={256}
                    inputMode={r.field === 'phone' ? 'tel' : 'text'}
                    placeholder={r.field === 'phone' ? 'e.g. 949 or +1 949' : 'Enter value'}
                    value={r.value}
                    onChange={(e) => rule({ ...r, value: e.target.value }, i)}
                  />
                ))}
              <button
                className="icon-btn"
                aria-label={'Remove condition ' + (i + 1)}
                onClick={() => change({ ...f, rules: f.rules.filter((_, j) => i !== j) })}
              >
                <X size={16} />
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="cf-line cf-status">
        <strong aria-live="polite">
          {incomplete
            ? 'Complete the filter value'
            : loading && total === undefined
              ? 'Searching…'
              : total === undefined
                ? 'Results unavailable'
                : count + (total === 1 ? ' contact' : ' contacts')}
        </strong>
        {active && <small>{active.smart ? 'Smart list · updates automatically' : 'Manual list'}</small>}
        {(f.list || f.q || !!f.rules.length) && (
          <button className="sub-link" onClick={() => change(emptyFilters)}>
            Clear filters
          </button>
        )}
        {campaign}
        {active?.editable && (
          <button
            className="cf-delete"
            onClick={() => {
              fail('')
              setOpen('delete')
            }}
          >
            <Trash2 size={14} />
            Delete list
          </button>
        )}
      </div>
      {active && !active.smart && !total && !loading && !f.q && !f.rules.length && (
        <p>To add people, choose All lists, select contacts and add them to this list.</p>
      )}
      {issue && (
        <p role="alert">
          Couldn’t load lists and tags.{' '}
          <button className="sub-link" onClick={() => again((n) => n + 1)}>
            Retry
          </button>
        </p>
      )}
      {!!selected.length && (
        <div className="cf-line cf-selected">
          <strong>{selected.length} selected</strong>
          {!!available.length && (
            <>
              <select
                aria-label="Destination list"
                value={destination}
                onChange={(e) => choose(e.target.value)}
              >
                <option value="">Choose a manual list</option>
                {available.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
              <button className="btn small" disabled={busy || !destination} onClick={() => void save('add')}>
                <Plus size={15} />
                Add to list
              </button>
            </>
          )}
          {active?.editable && !active.smart && (
            <button className="btn small" disabled={busy} onClick={() => void save('remove')}>
              Remove from list
            </button>
          )}
          <button className="sub-link" onClick={reset}>
            Clear selection
          </button>
        </div>
      )}
      {error && !open && <p role="alert">{error}</p>}
      {open && (
        <Modal
          title={open === 'delete' ? 'Delete list' : 'New contact list'}
          onClose={() => {
            if (!busy) {
              setOpen(null)
              fail('')
            }
          }}
        >
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              if (!busy) void save(open)
            }}
          >
            {open === 'delete' ? (
              <p>Delete “{active?.name}” for everyone? All contacts will stay in the address book.</p>
            ) : (
              <>
                <Field label="List name">
                  <input
                    required
                    autoFocus
                    maxLength={80}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </Field>
                <Field label="List membership">
                  <select aria-label="List membership" value={kind} onChange={(e) => setKind(e.target.value)}>
                    <option value="empty">Empty manual list</option>
                    {!!selected.length && (
                      <option value="selected">Selected contacts ({selected.length})</option>
                    )}
                    <option value="snapshot" disabled={loading || incomplete || !total}>
                      All matching contacts ({count || 0})
                    </option>
                    <option value="smart" disabled={!smart}>
                      Smart list · follow these filters
                    </option>
                  </select>
                </Field>
                <p>
                  {kind === 'smart'
                    ? 'Contacts enter or leave this list automatically when their details change.'
                    : kind === 'empty'
                      ? 'Add contacts later using the checkboxes in Contacts.'
                      : 'Membership stays fixed until you add or remove people.'}
                </p>
                {!smart && (
                  <small>
                    For a smart list, filter by search, tags, imported lists or conditions without selecting
                    another saved list.
                  </small>
                )}
                <small>
                  Visible to team members with Contacts access. Creating a list doesn’t send messages or
                  change consent.
                </small>
              </>
            )}
            {error && <p role="alert">{error}</p>}
            <div className="modal-actions">
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => {
                  setOpen(null)
                  fail('')
                }}
              >
                Cancel
              </button>
              <button
                className="btn primary"
                disabled={
                  busy ||
                  (open === 'create' && (!name.trim() || (kind === 'snapshot' && (loading || !total))))
                }
              >
                {open === 'delete' ? 'Delete list' : 'Create list'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  )
}
