import { useEffect, useId, useRef, useState } from 'react'
import type { Contact } from '../model'
import { api } from '../ui'
import { splitAddresses } from '../mail-compose'
import './mail.css'

const suggestionLimit = 6

function localMatches(contacts: Contact[], query: string) {
  const q = query.trim().toLowerCase()
  if (!q) return []
  return contacts
    .filter(
      (item) =>
        item.email && [item.name, item.email, item.company].some((field) => field?.toLowerCase().includes(q)),
    )
    .slice(0, suggestionLimit)
}

/**
 * Contacts with an email matching `query`. Uses the paged contacts endpoint when it is
 * available and falls back to the contacts already loaded (always in the sample workspace).
 */
export function useContactSearch(query: string, demo: boolean, loaded: Contact[]) {
  const [found, setFound] = useState<Contact[]>([])
  const remote = useRef(!demo)
  const q = query.trim()
  useEffect(() => {
    if (q.length < 2) {
      setFound([])
      return
    }
    if (!remote.current) {
      setFound(localMatches(loaded, q))
      return
    }
    const controller = new AbortController()
    const timer = setTimeout(() => {
      api<{ contacts?: Contact[] }>(
        'contacts?' + new URLSearchParams({ q }),
        undefined,
        'GET',
        controller.signal,
      )
        .then((result) => {
          if (controller.signal.aborted) return
          if (!Array.isArray(result.contacts)) {
            remote.current = false
            setFound(localMatches(loaded, q))
            return
          }
          setFound(result.contacts.filter((item) => item.email).slice(0, suggestionLimit))
        })
        .catch(() => {
          if (controller.signal.aborted) return
          remote.current = false
          setFound(localMatches(loaded, q))
        })
    }, 200)
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [q, loaded])
  return found
}

/** The contact whose email exactly matches `address`, if the member can see one. */
export function useContactMatch(address: string | undefined, demo: boolean, loaded: Contact[]) {
  const key = address?.trim().toLowerCase() ?? ''
  const local = key ? loaded.find((item) => item.email && item.email.trim().toLowerCase() === key) : undefined
  const [remote, setRemote] = useState<{ key: string; contact?: Contact }>()
  useEffect(() => {
    if (demo || !key || local) return
    const controller = new AbortController()
    api<{ contacts?: Contact[] }>(
      'contacts?' + new URLSearchParams({ q: key }),
      undefined,
      'GET',
      controller.signal,
    )
      .then((result) => {
        if (controller.signal.aborted || !Array.isArray(result.contacts)) return
        setRemote({
          key,
          contact: result.contacts.find((item) => item.email?.trim().toLowerCase() === key),
        })
      })
      .catch(() => {})
    return () => controller.abort()
  }, [demo, key, local])
  return local ?? (remote?.key === key ? remote.contact : undefined)
}

/**
 * An address field with contact suggestions. With `multiple`, separate addresses with
 * commas; choosing a suggestion completes the address being typed.
 */
export function RecipientInput({
  label,
  name,
  defaultValue = '',
  multiple = false,
  required = false,
  autoFocus = false,
  disabled = false,
  demo,
  contacts,
  hint,
}: {
  label: string
  name: string
  defaultValue?: string
  multiple?: boolean
  required?: boolean
  autoFocus?: boolean
  disabled?: boolean
  demo: boolean
  contacts: Contact[]
  hint?: string
}) {
  const [value, setValue] = useState(defaultValue)
  const [focused, setFocused] = useState(false)
  const listId = useId()
  const hintId = useId()
  const current = multiple ? (value.split(/[,;]/).at(-1) ?? '') : value
  const typed = new Set(splitAddresses(value).map((item) => item.toLowerCase()))
  const suggestions = useContactSearch(focused ? current : '', demo, contacts).filter(
    (item) => !typed.has(item.email.toLowerCase()),
  )

  function choose(contact: Contact) {
    if (!multiple) {
      setValue(contact.email)
      return
    }
    const parts = value.split(/[,;]/)
    parts[parts.length - 1] = ' ' + contact.email
    setValue(
      parts
        .map((part) => part.trim())
        .filter(Boolean)
        .join(', ') + ', ',
    )
  }

  return (
    <div
      className="mail-recipient"
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false)
      }}
    >
      <label className="field">
        <span>{label}</span>
        <input
          type={multiple ? 'text' : 'email'}
          name={name}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          maxLength={multiple ? 5_400 : 254}
          required={required}
          autoFocus={autoFocus}
          readOnly={disabled}
          autoComplete="off"
          spellCheck={false}
          aria-describedby={hint ? hintId : undefined}
          aria-controls={suggestions.length ? listId : undefined}
          aria-autocomplete="list"
        />
      </label>
      {hint && (
        <p className="work-small work-muted" id={hintId}>
          {hint}
        </p>
      )}
      {focused && suggestions.length > 0 && !disabled && (
        <ul className="mail-suggestions" id={listId} aria-label={label + ' suggestions'}>
          {suggestions.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                // Keep focus in the field so the list stays open while choosing.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(item)}
              >
                <strong>{item.name || item.email}</strong>
                <span className="work-muted">{item.email}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
