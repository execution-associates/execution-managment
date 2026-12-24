import { useEffect, useRef, useState } from 'react'
import type {
  CollectionRecord,
  HistoryChange,
  HistoryPage,
  ObjectDef,
  RevertResult,
} from '../collections-model'
import type { Member } from '../model'
import { api } from '../ui'
import { CollectionFeedback } from './Feedback'
import { historyChange, memberLabel } from './record-display'
import { collectionError, useCollectionResource } from './use-collection-resource'

const actionLabels = {
  create: 'Created',
  update: 'Edited',
  delete: 'Deleted',
  restore: 'Restored',
  revert: 'Reverted',
}

function Changes({
  changes,
  object,
  members,
}: {
  changes: HistoryChange[]
  object: ObjectDef
  members: Member[]
}) {
  return (
    <dl className="collections-values">
      {changes.map((change) => {
        const { label, text } = historyChange(change, object, members)
        return (
          <div key={change.field}>
            <dt>{label}</dt>
            <dd>{text}</dd>
          </div>
        )
      })}
    </dl>
  )
}

export default function RecordHistory({
  path,
  record,
  object,
  members,
  onRestore,
}: {
  path: string
  record: CollectionRecord
  object: ObjectDef
  members: Member[]
  onRestore: () => void
}) {
  const [cursors, setCursors] = useState<number[]>([])
  const cursor = cursors.at(-1)
  const history = useCollectionResource<HistoryPage>(
    path + '/history?limit=20' + (cursor ? '&before=' + cursor : ''),
  )
  const [preview, setPreview] = useState<{ to: number; result: RevertResult }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef<AbortController | null>(null)

  useEffect(() => () => pending.current?.abort(), [])

  async function revert(to: number, checking: boolean) {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setError('')
    try {
      const result = await api<RevertResult>(
        path + '/revert',
        {
          revision: record.revision,
          to,
          preview: checking,
        },
        'POST',
        checking ? controller.signal : undefined,
      )
      if (!checking) onRestore()
      if (controller.signal.aborted) return
      if (checking) setPreview({ to, result })
      else {
        setPreview(undefined)
        setCursors([])
        history.reload()
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError(collectionError(failure))
    } finally {
      pending.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return (
    <section className="collections-history-section" aria-label="Record history">
      <CollectionFeedback loading={history.loading} error={history.error} retry={history.reload} />
      {error && <p role="alert">{error}</p>}
      {preview && (
        <div className="work-panel collections-notice" role="region" aria-label="Restore preview">
          <h3>Restore revision {preview.to}</h3>
          {preview.result.changes.length ? (
            <Changes changes={preview.result.changes} object={object} members={members} />
          ) : (
            <p>No editable fields would change.</p>
          )}
          {preview.result.skipped.length > 0 && (
            <ul>
              {preview.result.skipped.map(({ field, reason }) => (
                <li key={field}>
                  {object.fields.find(({ key }) => key === field)?.name ?? field} · {reason}
                </li>
              ))}
            </ul>
          )}
          <div className="work-inline work-inline-wrap">
            <button className="btn" type="button" disabled={busy} onClick={() => setPreview(undefined)}>
              Cancel
            </button>
            <button
              className="btn primary"
              type="button"
              disabled={busy || !preview.result.changes.length}
              onClick={() => void revert(preview.to, false)}
            >
              {busy ? 'Working…' : 'Restore this version'}
            </button>
          </div>
        </div>
      )}
      {history.data && !history.data.entries.length && (
        <p className="collections-muted">No visible changes on this page.</p>
      )}
      <ol className="collections-history">
        {history.data?.entries.map((entry) => (
          <li key={entry.revision}>
            <details>
              <summary>
                <strong>{actionLabels[entry.action]}</strong> · Revision {entry.revision} ·{' '}
                {new Date(entry.at).toLocaleString()}
              </summary>
              <p className="collections-muted">{memberLabel(entry.by, members)}</p>
              <Changes changes={entry.changes} object={object} members={members} />
              {record.can.update && !record.deletedAt && entry.revision < record.revision && (
                <button
                  type="button"
                  className="work-button"
                  disabled={busy}
                  onClick={() => void revert(entry.revision, true)}
                >
                  Preview restore
                </button>
              )}
            </details>
          </li>
        ))}
      </ol>
      <div className="work-inline">
        {cursors.length > 0 && (
          <button
            className="work-button"
            type="button"
            disabled={busy}
            onClick={() => setCursors(cursors.slice(0, -1))}
          >
            Newer changes
          </button>
        )}
        {history.data?.next != null && (
          <button
            className="work-button"
            type="button"
            disabled={busy}
            onClick={() => {
              if (history.data?.next != null) setCursors([...cursors, history.data.next])
            }}
          >
            Older changes
          </button>
        )}
      </div>
    </section>
  )
}
