import { useState } from 'react'
import { useDetailLayout } from './DetailLayout'
import { History, Pencil, RotateCcw, Trash2 } from 'lucide-react'
import type { CollectionRecord, ObjectDef } from '../collections-model'
import type { Member } from '../model'
import { api, Modal } from '../ui'
import Editor from './Editor'
import { CollectionFeedback } from './Feedback'
import RecordEditor from './RecordEditor'
import RecordHistory from './RecordHistory'
import RelatedRecords from './RelatedRecords'
import { memberLabel, recordValue } from './record-display'
import { useCollectionResource } from './use-collection-resource'

export default function RecordDialog({
  id,
  object,
  members,
  memberId,
  canOpenLink,
  openLink,
  close,
  changed,
}: {
  id: string
  object: ObjectDef
  members: Member[]
  memberId: string
  canOpenLink: (target: string) => boolean
  openLink: (target: string, id: string) => void
  close: () => void
  changed: (feedback: string) => void
}) {
  const path = 'collections/' + encodeURIComponent(object.key) + '/records/' + encodeURIComponent(id)
  const detail = useCollectionResource<{ record: CollectionRecord }>(path)
  const [mode, setMode] = useState<'details' | 'history' | 'edit' | 'delete' | 'restore'>('details')
  const record = detail.data?.record
  const layout = useDetailLayout(memberId, object)
  const back = () => setMode('details')
  const updated = (feedback: string) => {
    changed(feedback)
    detail.reload()
  }

  if (record && mode === 'edit') {
    return (
      <RecordEditor
        object={object}
        initial={record}
        members={members}
        memberId={memberId}
        close={back}
        save={async (patch) => {
          await api(path, patch, 'PATCH')
          updated('Record updated')
        }}
      />
    )
  }
  if (record && (mode === 'delete' || mode === 'restore')) {
    const deleting = mode === 'delete'
    return (
      <Editor
        title={deleting ? 'Delete record' : 'Restore record'}
        submit={deleting ? 'Delete record' : 'Restore record'}
        close={back}
        save={async () => {
          if (deleting) await api(path + '?revision=' + record.revision, undefined, 'DELETE')
          else await api(path + '/restore', { revision: record.revision })
          changed(deleting ? 'Record moved to Deleted records' : 'Record restored')
          close()
        }}
      >
        <p>
          {deleting ? 'Delete ' : 'Restore '}
          <strong>{record.name}</strong>?
        </p>
        {deleting && <p>You can recover it from Deleted records.</p>}
      </Editor>
    )
  }

  return (
    <Modal title={record?.name ?? 'Record'} onClose={close} wide>
      <div className="collections-content">
        <CollectionFeedback loading={detail.loading} error={detail.error} retry={detail.reload} />
        {record && (
          <>
            <div className="work-inline work-inline-wrap">
              <button className="work-button" type="button" aria-pressed={mode === 'details'} onClick={back}>
                Details
              </button>
              <button
                className="work-button"
                type="button"
                aria-pressed={mode === 'history'}
                onClick={() => setMode('history')}
              >
                <History size={15} aria-hidden="true" /> History
              </button>
              <button className="work-button" type="button" disabled={detail.loading} onClick={detail.reload}>
                Refresh record
              </button>
              {record.can.update && !record.deletedAt && (
                <button
                  className="work-button"
                  type="button"
                  disabled={detail.loading || !!detail.error}
                  onClick={() => setMode('edit')}
                >
                  <Pencil size={15} aria-hidden="true" /> Edit record
                </button>
              )}
              {record.can.delete && (
                <button
                  className="work-button"
                  type="button"
                  disabled={detail.loading || !!detail.error}
                  onClick={() => setMode(record.deletedAt ? 'restore' : 'delete')}
                >
                  {record.deletedAt ? (
                    <RotateCcw size={15} aria-hidden="true" />
                  ) : (
                    <Trash2 size={15} aria-hidden="true" />
                  )}
                  {record.deletedAt ? 'Restore record' : 'Delete record'}
                </button>
              )}
            </div>
            {mode === 'history' ? (
              <RecordHistory
                key={record.revision}
                record={record}
                path={path}
                object={object}
                members={members}
                onRestore={() => updated('Earlier record values restored')}
              />
            ) : (
              <>
                {layout.controls}
                <dl className="collections-values">
                  <div>
                    <dt>Owner</dt>
                    <dd>{record.ownerId ? memberLabel(record.ownerId, members) : 'Unassigned'}</dd>
                  </div>
                  <div>
                    <dt>Last updated</dt>
                    <dd>{new Date(record.updatedAt).toLocaleString()}</dd>
                  </div>
                  {record.deletedAt && (
                    <div>
                      <dt>Deleted</dt>
                      <dd>{new Date(record.deletedAt).toLocaleString()}</dd>
                    </div>
                  )}
                  {layout.fields.map((field) => {
                    const items = field.type === 'link' ? record.links[field.key]?.items : undefined
                    const target = field.target
                    return (
                      <div key={field.key}>
                        <dt>{field.name}</dt>
                        <dd>
                          {items?.length && target ? (
                            <ul className="collections-link-list">
                              {items.map(({ id, label }) => (
                                <li key={id}>
                                  {canOpenLink(target) ? (
                                    <button
                                      type="button"
                                      className="work-button"
                                      onClick={() => openLink(target, id)}
                                    >
                                      {label}
                                    </button>
                                  ) : (
                                    label
                                  )}
                                </li>
                              ))}
                            </ul>
                          ) : (
                            recordValue(record, field, members) || '—'
                          )}
                        </dd>
                      </div>
                    )
                  })}
                </dl>
                {!record.deletedAt && (
                  <RelatedRecords
                    key={record.revision}
                    objectKey={object.key}
                    id={record.id}
                    canOpen={canOpenLink}
                    onOpen={openLink}
                  />
                )}
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
