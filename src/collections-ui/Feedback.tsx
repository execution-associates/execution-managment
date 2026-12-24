import { Database } from 'lucide-react'
import type { ReactNode } from 'react'

export function EmptyCollection({
  title,
  description,
  action,
}: {
  title: string
  description: string
  action?: ReactNode
}) {
  return (
    <section className="collections-empty">
      <Database size={26} aria-hidden="true" />
      <h2>{title}</h2>
      <p>{description}</p>
      {action}
    </section>
  )
}

export function CollectionFeedback({
  loading,
  error,
  retry,
}: {
  loading: boolean
  error?: string
  retry: () => void
}) {
  if (error) {
    return (
      <div className="collections-notice work-inline work-inline-wrap">
        <p role="alert">{error}</p>
        <button className="work-button" type="button" onClick={retry}>
          Retry
        </button>
      </div>
    )
  }
  return loading ? (
    <p className="collections-notice" role="status">
      Loading…
    </p>
  ) : null
}
