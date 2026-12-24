import { useEffect, useState } from 'react'
import { compatibleLayout, normalizeLayout, type Column, type Layout } from './record-views'
import { api } from './ui'

type TeamView = { id: string; layout: Layout }

export function TeamRecordViews({
  area,
  publish,
  columns,
  layout,
  atLimit,
  onCopy,
}: {
  area: string
  publish: boolean
  columns: Column[]
  layout: Layout
  atLimit: boolean
  onCopy: (layout: Layout) => void
}) {
  const [views, setViews] = useState<TeamView[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [mutationError, setMutationError] = useState('')
  const [pending, setPending] = useState(false)
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setLoadError('')
    api<{ views: TeamView[] }>(
      'team-views?area=' + encodeURIComponent(area),
      undefined,
      'GET',
      controller.signal,
    )
      .then((response) => {
        if (!controller.signal.aborted) setViews(response.views)
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setLoadError(error instanceof Error ? error.message : 'Could not load team views.')
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [area, refresh])

  async function change(body: { layout: Layout } | { remove: string }) {
    setPending(true)
    setMutationError('')
    try {
      await api('team-views', { area, ...body })
      setLoading(true)
      setRefresh((version) => version + 1)
    } catch (error) {
      setMutationError(error instanceof Error ? error.message : 'Could not update team views.')
    } finally {
      setPending(false)
    }
  }

  const available = (Array.isArray(views) ? views : []).flatMap((view) => {
    if (!view || typeof view.id !== 'string' || !view.id) return []
    const compatible = compatibleLayout(view.layout, columns)
    return compatible ? [{ id: view.id, layout: compatible }] : []
  })

  return (
    <details className="record-views-customize">
      <summary>Team views</summary>
      <div className="record-views-team">
        {publish && (
          <p>
            Everyone with access to this page can see your view name, filters and highlighting rules. Check
            them for private information first.
          </p>
        )}
        {publish && (
          <button
            type="button"
            disabled={loading || pending}
            onClick={() => void change({ layout: normalizeLayout(layout, columns) })}
          >
            Publish current view
          </button>
        )}
        {loading && <p role="status">Loading team views…</p>}
        {loadError && (
          <div>
            <p role="alert">{loadError}</p>
            <button
              type="button"
              disabled={loading || pending}
              onClick={() => setRefresh((version) => version + 1)}
            >
              Retry
            </button>
          </div>
        )}
        {mutationError && <p role="alert">{mutationError}</p>}
        {!loading && !loadError && !available.length && <p>No compatible team views yet.</p>}
        {!!available.length && (
          <ul>
            {available.map(({ id, layout: view }) => (
              <li key={id}>
                <span>{view.name}</span>
                <button
                  type="button"
                  disabled={atLimit}
                  aria-label={`Copy ${view.name} to saved views`}
                  onClick={() => onCopy(view)}
                >
                  Use a copy
                </button>
                {publish && (
                  <button
                    type="button"
                    disabled={pending || loading}
                    aria-label={`Remove team view ${view.name}`}
                    onClick={() => void change({ remove: id })}
                  >
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {atLimit && <p>Delete a personal view to use a copy.</p>}
      </div>
    </details>
  )
}
