import { useEffect, useState } from 'react'
import { api } from './ui'
import type { RelatedGroup } from './collections-model'

export default function RelatedRecords({ type, id }: { type: 'contacts' | 'deals'; id: string }) {
  const [groups, set] = useState<RelatedGroup[]>([])
  const [failed, fail] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    set([])
    fail(false)
    api<{ groups: RelatedGroup[] }>(
      'collections/related?type=' + type + '&id=' + encodeURIComponent(id),
      undefined,
      'GET',
      controller.signal,
    )
      .then((res) => {
        if (!controller.signal.aborted) set(res.groups)
      })
      .catch(() => {
        if (!controller.signal.aborted) fail(true)
      })
    return () => controller.abort()
  }, [type, id])
  if (failed) return <p role="status">Related objects are unavailable.</p>
  return groups.length ? (
    <details className="card inset">
      <summary>Related records</summary>
      {groups.map((group) => (
        <section key={group.object.key + ':' + group.field.key}>
          <strong>
            {group.object.plural} · {group.field.name} ({group.total})
          </strong>
          <ul>
            {group.records.map((item) => (
              <li key={item.id}>{item.label}</li>
            ))}
          </ul>
          {group.total > group.records.length && (
            <p>Showing the first {group.records.length}. Open Custom objects to find more.</p>
          )}
        </section>
      ))}
    </details>
  ) : null
}
