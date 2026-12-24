import { useEffect, useState } from 'react'
import { Plus, X } from 'lucide-react'
import type { FieldDef, LinkedItem, RecordPage } from '../collections-model'
import type { ContactPage, DealPage } from '../crm-data'
import { api } from '../ui'
import { CollectionFeedback } from './Feedback'
import { collectionError } from './use-collection-resource'

export default function LinkPicker({
  field,
  items,
  excludeId,
  onChange,
}: {
  field: FieldDef
  items: LinkedItem[]
  excludeId?: string
  onChange: (items: LinkedItem[]) => void
}) {
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState<{ term: string }>()
  const [result, setResult] = useState<{
    search: typeof search
    items?: LinkedItem[]
    error?: string
    total?: number
  }>()
  const target = field.target
  useEffect(() => {
    if (!target || !search) return
    const controller = new AbortController()
    const params = new URLSearchParams({ q: search.term, limit: '25' })
    const get = async () => {
      const request = <T,>(path: string) => api<T>(path + '?' + params, undefined, 'GET', controller.signal)
      if (target === 'contacts') {
        const page = await request<ContactPage>('contacts')
        return {
          items: page.contacts.map(({ id, name, email }) => ({ id, label: name || email || id })),
          total: page.total,
        }
      }
      if (target === 'deals') {
        const page = await request<DealPage>('deals')
        return { items: page.deals.map(({ id, title }) => ({ id, label: title })), total: page.total }
      }
      const page = await request<RecordPage>('collections/' + encodeURIComponent(target) + '/records')
      return { items: page.records.map(({ id, name }) => ({ id, label: name })), total: page.total }
    }
    get().then(
      (matches) => {
        if (!controller.signal.aborted) setResult({ search, ...matches })
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setResult({ search, error: collectionError(error) })
      },
    )
    return () => controller.abort()
  }, [target, search])

  const current = result?.search === search ? result : undefined
  const candidates = current?.items?.filter(
    (item) => item.id !== excludeId && !items.some(({ id }) => id === item.id),
  )
  const runSearch = () => setSearch({ term: query.trim() })

  return (
    <fieldset>
      <legend>
        {field.name}
        {field.required ? ' *' : ''}
      </legend>
      {field.help && <small>{field.help}</small>}
      {items.length > 0 && (
        <ul className="collections-link-list">
          {items.map((item) => (
            <li key={item.id}>
              <button
                className="work-button"
                type="button"
                onClick={() => onChange(items.filter(({ id }) => id !== item.id))}
                aria-label={'Remove ' + item.label}
              >
                {item.label} <X size={14} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="work-inline">
        <label className="collections-search-label">
          Find a record to link
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return
              event.preventDefault()
              runSearch()
            }}
          />
        </label>
        <button type="button" className="work-button collections-search-button" onClick={runSearch}>
          {query.trim() ? 'Search' : 'Browse'}
        </button>
      </div>
      <CollectionFeedback
        loading={!!search && !current}
        error={current?.error}
        retry={() => search && setSearch({ ...search })}
      />
      {candidates &&
        (candidates.length ? (
          <ul className="collections-link-list">
            {candidates.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className="work-button"
                  onClick={() => onChange(field.multiple === false ? [item] : [...items, item])}
                >
                  <Plus size={14} aria-hidden="true" /> {item.label}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="collections-muted">No additional matches.</p>
        ))}
      {(current?.total ?? 0) > 25 && (
        <small>Showing the first 25 matches. Refine your search to see others.</small>
      )}
    </fieldset>
  )
}
