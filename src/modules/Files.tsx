import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import {
  Download,
  File,
  FileArchive,
  FileImage,
  FileText,
  Film,
  HardDrive,
  LockKeyhole,
  Search,
  Sheet,
  Trash2,
  Upload,
  Users,
} from 'lucide-react'
import { newId, type FileEntry, type PageProps } from '../model'
import { api, Modal, PageHeader, sessionFetch } from '../ui'
import type { OfficeData } from './office-format'
import './work.css'
import './office.css'

const Office = lazy(() => import('./Office'))
const maxFileBytes = 20 * 1024 * 1024
const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
const demoFiles = new Map<string, File>()

export function demoFile(id: string) {
  return demoFiles.get(id)
}

export function downloadDemoFile(id: string) {
  const file = demoFile(id)
  if (!file) return false
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.href = url
  link.download = file.name
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000)
  return true
}

function bytesLabel(bytes: number) {
  if (bytes < 1024) return bytes.toLocaleString() + ' B'
  if (bytes < 1024 ** 2)
    return (bytes / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' KiB'
  if (bytes < 1024 ** 3)
    return (bytes / 1024 ** 2).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' MiB'
  return (bytes / 1024 ** 3).toLocaleString(undefined, { maximumFractionDigits: 2 }) + ' GiB'
}

function fileKind(file: FileEntry) {
  const extension = file.name.match(/\.([a-z0-9]{1,9})$/i)?.[1]?.toUpperCase()
  if (extension === 'XLSX') return { label: extension, Icon: Sheet }
  if (file.type.startsWith('image/')) return { label: extension || 'Image', Icon: FileImage }
  if (file.type.startsWith('video/')) return { label: extension || 'Video', Icon: Film }
  if (/zip|compressed|archive/.test(file.type)) return { label: extension || 'Archive', Icon: FileArchive }
  if (/pdf|text|message|document/.test(file.type)) return { label: extension || 'Document', Icon: FileText }
  return { label: extension || 'File', Icon: File }
}

async function requestError(response: Response, fallback: string) {
  const body: unknown = await response.json().catch(() => null)
  if (body && typeof body === 'object' && 'error' in body && typeof body.error === 'string') return body.error
  return fallback
}

function blankFile(kind: 'docx' | 'xlsx'): { name: string; data: OfficeData; existing: boolean } {
  return kind === 'docx'
    ? { name: 'Untitled document', data: { kind, paragraphs: [{ style: 'p', runs: [] }] }, existing: false }
    : { name: 'Untitled spreadsheet', data: { kind, cells: {} }, existing: false }
}
export default function Files({
  data,
  me,
  save,
  refresh,
  notify,
  demo,
  openId,
}: PageProps & { openId?: string }) {
  const picker = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState('all')
  const [shared, setShared] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const [removing, setRemoving] = useState<FileEntry | null>(null)
  const [storedUsage, setStoredUsage] = useState<number>()
  const [editor, setEditor] = useState<ReturnType<typeof blankFile> | undefined>(() =>
    openId === 'docx' || openId === 'xlsx' ? blankFile(openId) : undefined,
  )

  useEffect(() => {
    if (demo) return
    let current = true
    void api<{ usedBytes: number }>('files')
      .then(({ usedBytes }) => {
        if (current) setStoredUsage(usedBytes)
      })
      .catch(() => {
        if (current) setStoredUsage(undefined)
      })
    return () => {
      current = false
    }
  }, [data.files, demo, me.id])

  const normalized = query.trim().toLowerCase()
  const files = data.files
    .filter((file) => {
      if (scope === 'mine' && file.ownerId !== me.id) return false
      if (scope === 'shared' && !file.shared) return false
      return [file.name, file.type].some((value) => value.toLowerCase().includes(normalized))
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const demoUsage = data.files.reduce((sum, file) => (file.ownerId === me.id ? sum + file.size : sum), 0)
  const used = demo ? demoUsage : storedUsage
  const quota = me.quotaGB.toLocaleString() + ' GiB'

  async function openOffice(entry: FileEntry) {
    if (working) return
    setWorking(true)
    setError('')
    try {
      const { officeLimit, reopenOffice } = await import('./office-format')
      if (entry.size > officeLimit)
        throw Error('This editor supports files up to 2 MB. Download to open in another application.')
      const source = demo
        ? demoFile(entry.id)
        : await sessionFetch('/api/files/' + encodeURIComponent(entry.id), {})
      if (!source) throw Error('Demo files are available only until reload.')
      if (source instanceof Response && !source.ok)
        throw Error(await requestError(source, 'Could not open this file.'))
      const kind = entry.name.toLowerCase().endsWith('.xlsx') ? 'xlsx' : 'docx'
      const data = reopenOffice(await source.arrayBuffer(), kind)
      setEditor({ name: entry.name.slice(0, -5).slice(0, 150), data, existing: true })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not open this file.')
    } finally {
      setWorking(false)
    }
  }
  async function upload(selection: File[], visibility = shared) {
    if (!selection.length || working) return 'Wait until the current upload finishes.'
    setWorking(true)
    setError('')
    const failures: string[] = []
    let uploaded = 0
    const uploadedDemo: { entry: FileEntry; file: File }[] = []
    let nextDemoUsage = demoUsage
    try {
      for (const file of selection) {
        if (file.size > maxFileBytes) {
          failures.push(file.name + ' exceeds 20 MiB.')
          continue
        }
        if (demo) {
          if (nextDemoUsage + file.size > me.quotaGB * 1024 ** 3) {
            failures.push(file.name + ' exceeds your storage quota.')
            continue
          }
          nextDemoUsage += file.size
          uploadedDemo.push({
            file,
            entry: {
              id: newId(),
              name: file.name,
              size: file.size,
              type: file.type || 'application/octet-stream',
              ownerId: me.id,
              shared: visibility,
              createdAt: new Date().toISOString(),
            },
          })
          continue
        }
        try {
          const form = new FormData()
          form.append('file', file)
          form.append('shared', String(visibility))
          const response = await sessionFetch('/api/files', { method: 'POST', body: form })
          if (!response.ok) throw new Error(await requestError(response, 'Upload failed.'))
          uploaded++
        } catch (failure) {
          failures.push(file.name + ' · ' + (failure instanceof Error ? failure.message : 'Upload failed.'))
        }
      }

      if (uploadedDemo.length) {
        const newEntries = uploadedDemo.map((item) => item.entry)
        if (await save({ files: [...data.files, ...newEntries] })) {
          for (const item of uploadedDemo) demoFiles.set(item.entry.id, item.file)
          uploaded += uploadedDemo.length
        }
      }
      if (uploaded) {
        if (!demo) await refresh()
        setScope('all')
        setQuery('')
        notify(uploaded === 1 ? 'File uploaded' : uploaded + ' files uploaded')
      }
      return uploaded ? '' : failures[0] || 'Could not save the file.'
    } finally {
      setError(
        failures.slice(0, 2).join(' ') +
          (failures.length > 2 ? ' ' + (failures.length - 2) + ' more uploads failed.' : ''),
      )
      setWorking(false)
    }
  }

  async function remove() {
    if (!removing || working) return
    setError('')
    setWorking(true)
    try {
      if (demo) {
        if (!(await save({ files: data.files.filter((file) => file.id !== removing.id) }))) return
        demoFiles.delete(removing.id)
      } else {
        const response = await sessionFetch('/api/files/' + encodeURIComponent(removing.id), {
          method: 'DELETE',
        })
        if (!response.ok) throw new Error(await requestError(response, 'The file could not be removed.'))
        await refresh()
      }
      setRemoving(null)
      notify('File removed')
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The file could not be removed.')
    } finally {
      setWorking(false)
    }
  }

  return (
    <div className="work-page">
      <PageHeader
        title="Files"
        description="Create documents and spreadsheets, share files and export to Word (.docx) or Excel (.xlsx)."
        actions={
          <>
            <button className="btn" disabled={working} onClick={() => setEditor(blankFile('docx'))}>
              <FileText size={16} /> New document
            </button>
            <button className="btn" disabled={working} onClick={() => setEditor(blankFile('xlsx'))}>
              <Sheet size={16} /> New spreadsheet
            </button>
            <button className="btn primary" disabled={working} onClick={() => picker.current?.click()}>
              <Upload size={16} /> {working && !removing ? 'Working…' : 'Upload files'}
            </button>
          </>
        }
      />
      <input
        ref={picker}
        hidden
        type="file"
        aria-label="Choose files to upload"
        multiple
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? [])
          event.currentTarget.value = ''
          void upload(files)
        }}
      />

      <div
        className="work-file-drop"
        data-active={dragging}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes('Files')) return
          event.preventDefault()
          event.dataTransfer.dropEffect = working ? 'none' : 'copy'
          if (!working) setDragging(true)
        }}
        onDragLeave={(event) => {
          if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget))
            setDragging(false)
        }}
        onDrop={(event) => {
          if (!event.dataTransfer.types.includes('Files')) return
          event.preventDefault()
          setDragging(false)
          void upload(Array.from(event.dataTransfer.files))
        }}
      >
        <span className="work-file-drop-text">
          <Upload size={17} aria-hidden="true" /> Drop files here · 20 MiB per file
        </span>
        <label className="work-inline work-small">
          Upload as
          <select
            className="work-select"
            value={shared ? 'shared' : 'private'}
            disabled={working}
            onChange={(event) => setShared(event.target.value === 'shared')}
          >
            <option value="private">Private</option>
            <option value="shared">Team shared</option>
          </select>
        </label>
      </div>

      {demo && (
        <p className="work-muted work-small">Demo uploads can be downloaded until you reload the page.</p>
      )}
      {error && !removing && (
        <p className="work-error" role="alert">
          {error}
        </p>
      )}

      <div className="work-toolbar">
        <div className="work-inline work-inline-wrap">
          <label className="work-search">
            <Search size={15} aria-hidden="true" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              type="search"
              aria-label="Search files"
              placeholder="Search files"
            />
          </label>
          <select
            className="work-select"
            value={scope}
            onChange={(event) => setScope(event.target.value)}
            aria-label="Filter files by visibility"
          >
            <option value="all">All files</option>
            <option value="mine">My files</option>
            <option value="shared">Team shared</option>
          </select>
        </div>
        <span className="work-inline work-muted work-small">
          <HardDrive size={15} aria-hidden="true" />{' '}
          {used === undefined ? quota + ' storage quota' : bytesLabel(used) + ' of ' + quota + ' used'}
        </span>
      </div>

      <section className="work-panel" aria-label="Files">
        {!files.length ? (
          <div className="work-empty">
            <File size={23} />
            <strong>{data.files.length ? 'No matching files' : 'No files yet'}</strong>
            <p>
              {data.files.length
                ? 'Try a different name or filter.'
                : 'Create a document or spreadsheet above, or upload an existing file.'}
            </p>
          </div>
        ) : (
          <table className="work-file-table">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col" className="work-file-type">
                  Type
                </th>
                <th scope="col">Access</th>
                <th scope="col" className="work-file-date">
                  Added
                </th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {files.map((file) => {
                const { label, Icon } = fileKind(file)
                const date = new Date(file.createdAt)
                const owner = data.members.find((member) => member.id === file.ownerId)
                return (
                  <tr key={file.id}>
                    <td>
                      <div className="work-file-name">
                        <span className="work-file-icon">
                          <Icon size={17} aria-hidden="true" />
                        </span>
                        <div>
                          <div className="work-truncate" title={file.name}>
                            {/\.(docx|xlsx)$/i.test(file.name) ? (
                              <button
                                className="office-open"
                                aria-label={'Open ' + file.name}
                                disabled={working}
                                onClick={() => void openOffice(file)}
                              >
                                <strong>{file.name}</strong>
                              </button>
                            ) : (
                              <strong>{file.name}</strong>
                            )}
                          </div>
                          <div className="work-muted work-micro work-truncate">
                            {bytesLabel(file.size)}
                            {owner && file.ownerId !== me.id ? ' · ' + owner.name : ''}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="work-file-type">{label}</td>
                    <td>
                      <span className="work-badge" data-tone={file.shared ? 'blue' : undefined}>
                        {file.shared ? (
                          <Users size={12} aria-hidden="true" />
                        ) : (
                          <LockKeyhole size={12} aria-hidden="true" />
                        )}
                        {file.shared ? 'Shared' : 'Private'}
                      </span>
                    </td>
                    <td className="work-file-date work-muted">
                      {Number.isNaN(date.getTime()) ? '—' : dateFormat.format(date)}
                    </td>
                    <td>
                      <div className="work-inline">
                        {demo ? (
                          <button
                            className="work-icon-button"
                            aria-label={'Download ' + file.name}
                            onClick={() => {
                              if (!downloadDemoFile(file.id))
                                notify('Download is available for files uploaded during this demo session.')
                            }}
                          >
                            <Download size={15} />
                          </button>
                        ) : (
                          <a
                            className="work-icon-button"
                            aria-label={'Download ' + file.name}
                            href={'/api/files/' + encodeURIComponent(file.id) + '?download=1'}
                            download={file.name}
                          >
                            <Download size={15} />
                          </a>
                        )}
                        {file.ownerId === me.id && (
                          <button
                            className="work-icon-button"
                            aria-label={'Remove ' + file.name}
                            disabled={working}
                            onClick={() => {
                              setError('')
                              setRemoving(file)
                            }}
                          >
                            <Trash2 size={15} />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </section>
      {editor && (
        <Suspense fallback={<p role="status">Opening editor…</p>}>
          <Office
            session={editor}
            onClose={() => setEditor(undefined)}
            onSave={async (file, visibility) => {
              const failure = await upload([file], visibility)
              if (failure) throw Error(failure)
            }}
          />
        </Suspense>
      )}

      {removing && (
        <Modal
          title="Remove file"
          onClose={() => {
            if (!working) setRemoving(null)
          }}
        >
          <p className="work-small">
            Remove <strong>{removing.name}</strong> from storage?
          </p>
          {error && (
            <p className="work-error" role="alert">
              {error}
            </p>
          )}
          <div className="modal-actions">
            <button className="btn" disabled={working} onClick={() => setRemoving(null)}>
              Cancel
            </button>
            <button className="btn primary" disabled={working} onClick={() => void remove()}>
              {working ? 'Removing…' : 'Remove'}
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}
