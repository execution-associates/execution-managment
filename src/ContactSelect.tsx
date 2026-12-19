import { useEffect, useMemo, useState } from 'react'
import { type Contact, type Workspace } from './model'
import { contactMatches, contactsUrl, mergeById, type CrmContact } from './crm-data'
import { ContactDetail, ContactPage } from './protocol'
import { http, run } from './client'
import { Field } from './ui'
import './crm.css'

// Workspaces with fewer contacts than this carry every contact in the snapshot, so a dropdown is enough.
const SEARCH_FROM = 25

interface Props {
  data: Pick<Workspace, 'contacts'>
  demo: boolean
  value: string
  onChange: (id: string, contact?: Contact) => void
  label?: string
  empty?: string
  /** The selected contact when the caller already has it (for example from GET deals/:id). */
  contact?: Contact
  disabled?: boolean
}

interface Remote {
  q: string
  rows: CrmContact[]
  total: number
  loading: boolean
  error: string
}

export default function ContactSelect({
  data,
  demo,
  value,
  onChange,
  label = 'Contact',
  empty = 'Unassigned',
  contact,
  disabled,
}: Props) {
  const [typed, setTyped] = useState('')
  const [q, setQ] = useState('')
  const [remote, setRemote] = useState<Remote | null>(null)
  const [fetched, setFetched] = useState<CrmContact>()
  const term = q.trim()
  const showSearch = data.contacts.length >= SEARCH_FROM || Boolean(term)

  // Debounce typing so a remote search starts only when the person pauses.
  useEffect(() => {
    const timer = setTimeout(() => setQ(typed), 250)
    return () => clearTimeout(timer)
  }, [typed])

  // Remote search is lazy: it runs only for a typed term in a workspace that can have unloaded contacts.
  useEffect(() => {
    if (demo || !term) {
      setRemote(null)
      return
    }
    const controller = new AbortController()
    setRemote({ q: term, rows: [], total: 0, loading: true, error: '' })
    void run(http.get(ContactPage, contactsUrl(term, 0), controller.signal)).then(
      (page) => setRemote({ q: term, rows: page.contacts, total: page.total, loading: false, error: '' }),
      (e) => {
        if (!controller.signal.aborted)
          setRemote({
            q: term,
            rows: [],
            total: 0,
            loading: false,
            error: e instanceof Error ? e.message : 'Search failed.',
          })
      },
    )
    return () => controller.abort()
  }, [term, demo])

  async function loadMore() {
    if (!remote || remote.loading) return
    const current = remote
    setRemote({ ...current, loading: true, error: '' })
    try {
      const page = await run(http.get(ContactPage, contactsUrl(current.q, current.rows.length)))
      setRemote((now) =>
        now && now.q === current.q
          ? { ...now, rows: mergeById(now.rows, page.contacts), total: page.total, loading: false }
          : now,
      )
    } catch (e) {
      setRemote((now) =>
        now && now.q === current.q
          ? { ...now, loading: false, error: e instanceof Error ? e.message : 'Unable to load more.' }
          : now,
      )
    }
  }

  const known = useMemo(
    () =>
      mergeById<CrmContact>(
        data.contacts,
        contact ? [contact] : [],
        fetched ? [fetched] : [],
        remote?.rows ?? [],
      ),
    [data.contacts, contact, fetched, remote?.rows],
  )
  const selected = value ? known.find((c) => c.id === value) : undefined

  // An existing link can point at a contact outside the loaded snapshot; fetch just that one.
  useEffect(() => {
    if (!value || selected || demo) return
    const controller = new AbortController()
    void run(
      http.get(ContactDetail, 'contacts/' + encodeURIComponent(value), controller.signal),
    ).then(
      (result) => result.contact && setFetched(result.contact),
      () => undefined,
    )
    return () => controller.abort()
  }, [value, selected, demo])

  const options = useMemo(() => {
    const base = term
      ? mergeById(
          data.contacts.filter((c) => contactMatches(c, term)),
          remote?.q === term ? remote.rows : [],
        )
      : data.contacts
    return selected && !base.some((c) => c.id === selected.id) ? [selected, ...base] : base
  }, [data.contacts, term, remote, selected])

  const more = Boolean(remote && remote.q === term && remote.rows.length < remote.total)
  return (
    <div className="contact-select">
      <Field label={label}>
        <select
          disabled={disabled}
          value={value}
          onChange={(e) =>
            onChange(
              e.target.value,
              known.find((c) => c.id === e.target.value),
            )
          }
        >
          <option value="">{empty}</option>
          {value && !selected && <option value={value}>Linked contact</option>}
          {options.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
              {options.some((other) => other.id !== c.id && other.name === c.name)
                ? ' · ' + (c.email || c.company || c.phone || c.id)
                : ''}
            </option>
          ))}
        </select>
      </Field>
      {showSearch && !disabled && (
        <div className="contact-select-find">
          <input
            type="search"
            aria-label={'Find ' + label.toLowerCase()}
            placeholder={'Find ' + label.toLowerCase() + ' by name, company or email'}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
          <small role="status" aria-live="polite">
            {remote?.loading
              ? 'Searching…'
              : remote?.error
                ? remote.error
                : term && !options.length
                  ? 'No contacts match.'
                  : term && remote
                    ? `Showing ${options.length}${remote.total > options.length ? ' of ' + remote.total : ''}`
                    : ''}
          </small>
          {more && (
            <button
              type="button"
              className="btn small"
              disabled={remote?.loading}
              onClick={() => void loadMore()}
            >
              Load more
            </button>
          )}
        </div>
      )}
    </div>
  )
}
