import type { RelatedGroup } from '../collections-model'
import { CollectionFeedback } from './Feedback'
import { useCollectionResource } from './use-collection-resource'

export default function RelatedRecords({
  objectKey,
  id,
  onOpen,
  canOpen,
}: {
  objectKey: string
  id: string
  onOpen: (target: string, id: string) => void
  canOpen: (target: string) => boolean
}) {
  const params = new URLSearchParams({ type: objectKey, id })
  const related = useCollectionResource<{ groups: RelatedGroup[] }>('collections/related?' + params)
  const groups = related.data?.groups ?? []
  if (!groups.length && !related.loading && !related.error) return null

  return (
    <section aria-label="Related records" className="collections-content">
      <h3>Linked from</h3>
      <CollectionFeedback loading={related.loading} error={related.error} retry={related.reload} />
      <dl className="collections-values">
        {groups.map(({ object, field, records, total }) => (
          <div key={object.key + ':' + field.key}>
            <dt>
              {object.plural} · {field.name}
            </dt>
            <dd>
              <ul className="collections-link-list">
                {records.map(({ id, label }) => (
                  <li key={id}>
                    {canOpen(object.key) ? (
                      <button type="button" className="work-button" onClick={() => onOpen(object.key, id)}>
                        {label}
                      </button>
                    ) : (
                      label
                    )}
                  </li>
                ))}
              </ul>
              {total > records.length && (
                <small>
                  {records.length} of {total} shown
                </small>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
