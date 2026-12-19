import { useEffect, useState } from 'react'
import { http, run } from './client'
import { mergeById } from './crm-data'
import { DealPage } from './protocol'
import type { PageProps, Deal } from './model'

// Keep the selection available when the user refines a search. Each request is scoped on the server.
export function useDealPicker(
  { data, demo, dealTotals }: Pick<PageProps, 'data' | 'demo' | 'dealTotals'>,
  enabled: boolean,
  contactId?: string,
) {
  const [q, setQ] = useState('')
  const [matches, setMatches] = useState<Deal[]>([])
  const [message, setMessage] = useState('')
  const partial =
    !demo && !!dealTotals && Object.values(dealTotals).reduce((n, s) => n + s.count, 0) > data.deals.length
  useEffect(() => {
    if (!enabled) {
      setMatches([])
      setQ('')
      return
    }
    if (!partial || (!q.trim() && !contactId)) {
      setMessage('')
      return
    }
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      const params = new URLSearchParams({ q: q.trim(), limit: '50', contactId: contactId || '' })
      try {
        const page = await run(http.get(DealPage, 'deals?' + params, controller.signal))
        if (!controller.signal.aborted) {
          setMatches((prev) => mergeById(page.deals, prev).slice(0, 200))
          setMessage(
            page.total > 50
              ? 'Showing the first 50 results. Refine your search.'
              : page.total
                ? ''
                : 'No matches.',
          )
        }
      } catch {
        if (!controller.signal.aborted) setMessage('Could not search deals. Try again.')
      }
    }, 220)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [partial, q, enabled, contactId])
  const deals = mergeById(data.deals, matches).filter(
    (d) => contactId === undefined || d.contactId === contactId,
  )
  const term = q.trim().toLowerCase()
  const options = (selected: string) =>
    term ? deals.filter((d) => d.id === selected || d.title.toLowerCase().includes(term)) : deals
  const search =
    partial && enabled ? (
      <label className="field">
        <span>Find deal</span>
        <input
          type="search"
          placeholder="Search all deal titles"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        {message && <small role="status">{message}</small>}
      </label>
    ) : null
  return { search, options, deals }
}
