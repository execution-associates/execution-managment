import { useEffect, useState } from 'react'
import { api, Avatar, Field, Modal } from '../ui'
import type { FileEntry } from '../model'
import { hostedDemo } from '../AIConnections'
import FileLink from './FileLink'

type Audience = { revision: number; team: boolean; people: { id: string; name: string; selected: boolean }[] }
type Access = 'private' | 'people' | 'team'

export default function FileSharing({
  file,
  close,
  saved,
  notify,
}: {
  file: FileEntry
  close: () => void
  saved: (notice: string) => void
  notify: (notice: string) => void
}) {
  const endpoint = 'files/' + encodeURIComponent(file.id) + '/sharing'
  const [audience, load] = useState<Audience>()
  const [mode, change] = useState<Access>('private')
  const [selection, set] = useState<string[]>([])
  const [q, search] = useState('')
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const nameCounts = new Map<string, number>()
  for (const p of audience?.people ?? []) {
    const name = p.name.trim().toLowerCase()
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1)
  }
  useEffect(() => {
    const ac = new AbortController()
    api<Audience>(endpoint, undefined, 'GET', ac.signal)
      .then((a) => {
        if (ac.signal.aborted) return
        const ids = a.people.filter((p) => p.selected).map((p) => p.id)
        load(a)
        set(ids)
        change(a.team ? 'team' : ids.length ? 'people' : 'private')
      })
      .catch((e) => {
        if (!ac.signal.aborted) fail(e.message)
      })
    return () => ac.abort()
  }, [endpoint])
  const people =
    audience?.people
      .filter((p) => p.name.toLowerCase().includes(q.trim().toLowerCase()))
      .sort((a, b) => Number(b.selected) - Number(a.selected) || a.name.localeCompare(b.name)) ?? []
  async function save() {
    if (!audience || busy) return
    wait(true)
    fail('')
    const ids = mode === 'people' ? selection : []
    try {
      await api(endpoint, { revision: audience.revision, team: mode === 'team', ids })
      saved(
        mode === 'team'
          ? 'Shared with the team'
          : ids.length
            ? 'Shared with ' + ids.length + (ids.length === 1 ? ' person' : ' people')
            : 'File is private',
      )
    } catch (e) {
      fail((e as Error).message)
      wait(false)
    }
  }
  return (
    <Modal
      title="Share file"
      onClose={() => {
        if (!busy) close()
      }}
    >
      <div className="stack">
        <strong className="work-prewrap">{file.name}</strong>
        {!audience && !error && <p>Loading access…</p>}
        {audience && (
          <>
            <Field label="File access">
              <select value={mode} onChange={(e) => change(e.target.value as Access)} disabled={busy}>
                <option value="private">Private · only me</option>
                <option value="people">Selected people</option>
                <option value="team">Team · everyone with Files access</option>
              </select>
            </Field>
            {mode === 'people' && (
              <>
                <input
                  type="search"
                  aria-label="Find teammates"
                  placeholder="Find teammates by name"
                  value={q}
                  onChange={(e) => search(e.target.value)}
                />
                <div className="file-share-people">
                  {people.map((p) => (
                    <label key={p.id}>
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={selection.includes(p.id)}
                        onChange={(e) =>
                          set(e.target.checked ? [...selection, p.id] : selection.filter((id) => id !== p.id))
                        }
                      />
                      <Avatar name={p.name} />
                      <span>
                        {p.name}
                        {(nameCounts.get(p.name.trim().toLowerCase()) ?? 0) > 1 && (
                          <small className="work-muted"> · ID {p.id}</small>
                        )}
                      </span>
                    </label>
                  ))}
                  {!people.length && <p className="work-small">No matching teammates with Files access.</p>}
                </div>
                <strong className="work-small" aria-live="polite">
                  {selection.length} selected
                </strong>
              </>
            )}
            <p className="work-muted work-small">
              {mode === 'private'
                ? 'No teammate can open the original. Copies already downloaded stay with their recipients.'
                : mode === 'team'
                  ? 'Everyone with Files access can open and download this file, including future teammates.'
                  : 'Selected people will see this file in Shared with me. They can open, download and save a copy. Only you can edit the original.'}
            </p>
            {audience.team && mode !== 'team' && (
              <p className="work-small">
                This removes team-wide access and takes the file out of Team folders.
              </p>
            )}
          </>
        )}
        {error && (
          <p className="work-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="modal-actions">
        <button className="btn" disabled={busy} onClick={close}>
          Cancel
        </button>
        <button className="btn primary" disabled={!audience || busy} onClick={() => void save()}>
          {busy
            ? 'Saving…'
            : mode === 'private' || (mode === 'people' && !selection.length)
              ? 'Make private'
              : 'Save access'}
        </button>
      </div>
      {!hostedDemo && <FileLink fileId={file.id} notify={notify} />}
    </Modal>
  )
}
