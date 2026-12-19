import { useEffect, useState } from 'react'
import { Download, RotateCcw, Trash2 } from 'lucide-react'
import { http, run } from '../client'
import { FileRestoreResult, Ok, RecoveryList } from '../contracts'
import { Modal } from '../ui'
import { officeHref } from '../drive'
import type { FileEntry } from '../model'
import './file-recovery.css'

type Item = { id: string; name: string; size: number; archivedAt: number; expiresAt: number }
const route = 'drive?space=recovery'
export default function FileRecovery({
  fileId,
  onClose,
  onChanged,
}: {
  fileId?: string
  onClose: () => void
  onChanged?: () => void
}) {
  const [items, setItems] = useState<Item[]>()
  const [deleting, confirmDelete] = useState('')
  const [restored, setRestored] = useState<FileEntry>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [page, setPage] = useState(1)
  const [more, setMore] = useState(false)
  function goTo(next: number) {
    confirmDelete('')
    setItems(undefined)
    setError('')
    setPage(next)
  }
  useEffect(() => {
    const controller = new AbortController()
    void run(
      http.get(
        RecoveryList,
        route + (fileId ? '&file=' + encodeURIComponent(fileId) : '&page=' + page),
        controller.signal,
      ),
    )
      .then(({ items, more }) => {
        if (controller.signal.aborted) return
        if (!items.length && page > 1) {
          goTo(page - 1)
          return
        }
        setMore(more)
        setItems(items)
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message)
      })
    return () => controller.abort()
  }, [fileId, reload, page])
  async function update(action: 'purge' | 'restore', id: string) {
    setError('')
    setBusy(true)
    setRestored(undefined)
    try {
      if (action === 'restore') {
        const result = await run(http.post(FileRestoreResult, route, { id, action }))
        setRestored(result.file)
      } else await run(http.post(Ok, route, { id, action }))
      setItems((list) => list?.filter((item) => item.id !== id))
      confirmDelete('')
      setReload((n) => n + 1)
      onChanged?.()
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Try again.')
    } finally {
      setBusy(false)
    }
  }
  const kind = restored?.name.toLowerCase().endsWith('.docx')
    ? 'docx'
    : restored?.name.toLowerCase().endsWith('.xlsx')
      ? 'xlsx'
      : null
  return (
    <Modal
      title={fileId ? 'Version history' : 'Trash'}
      onClose={() => {
        if (!busy) onClose()
      }}
    >
      <div className="drive-recovery stack">
        <p>
          {fileId
            ? 'The last 20 versions are kept for up to 30 days. Recovering a version moves it into My Drive as a private copy. The current file stays unchanged.'
            : 'Files stay here for 30 days. Restoring makes a file private, even if it was shared.'}{' '}
          These files count toward your storage limit.
        </p>
        {error && <p role="alert">{error}</p>}
        {restored && (
          <p role="status">
            Restored <strong>{restored.name}</strong> privately in Files.{' '}
            {kind && (
              <a href={officeHref(kind, restored.id)} target="_blank" rel="noopener">
                Open in new tab
              </a>
            )}
          </p>
        )}
        {!items && !error && <p>Loading…</p>}
        {items?.length === 0 && <p>{fileId ? 'No previous versions yet.' : 'Trash is empty.'}</p>}
        {items && (more || page > 1) && (
          <nav aria-label="Trash pages">
            <button className="btn small" disabled={busy || page === 1} onClick={() => goTo(page - 1)}>
              Newer
            </button>{' '}
            Page {page}{' '}
            <button className="btn small" disabled={busy || !more} onClick={() => goTo(page + 1)}>
              Older
            </button>
          </nav>
        )}
        {items?.map((item) => (
          <article key={item.id}>
            <strong>{item.name}</strong>
            <small>
              {fileId ? 'Replaced' : 'Removed'} {new Date(item.archivedAt).toLocaleString()} ·{' '}
              {Math.ceil(item.size / 1024)} KB · Expires {new Date(item.expiresAt).toLocaleDateString()}
            </small>
            {deleting === item.id ? (
              <>
                <p>
                  {fileId
                    ? 'Permanently delete this version?'
                    : 'Permanently delete this file and all previous versions?'}
                </p>
                <div>
                  <button className="btn small" disabled={busy} onClick={() => confirmDelete('')}>
                    Cancel
                  </button>
                  <button className="btn small" disabled={busy} onClick={() => void update('purge', item.id)}>
                    Delete forever
                  </button>
                </div>
              </>
            ) : (
              <div>
                <button className="btn small" disabled={busy} onClick={() => void update('restore', item.id)}>
                  <RotateCcw size={14} />
                  {fileId ? 'Recover as copy' : 'Restore'}
                </button>
                <a
                  className="btn small"
                  href={'/api/' + route + '&download=' + encodeURIComponent(item.id)}
                  download={item.name}
                >
                  <Download size={14} />
                  Download
                </a>
                <button
                  className="icon-btn"
                  aria-label={'Delete permanently ' + item.name}
                  title="Delete permanently"
                  disabled={busy}
                  onClick={() => confirmDelete(item.id)}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            )}
          </article>
        ))}
      </div>
    </Modal>
  )
}
