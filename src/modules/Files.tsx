import {
  lazy,
  Suspense,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
} from 'react'
import {
  ChevronRight,
  Clock,
  Download,
  ExternalLink,
  File,
  FileArchive,
  FileImage,
  FileText,
  Film,
  Folder,
  FolderInput,
  FolderPlus,
  HardDrive,
  History,
  LayoutGrid,
  Link2,
  List,
  LockKeyhole,
  MoreHorizontal,
  Pencil,
  Search,
  Sheet,
  Star,
  Trash2,
  Upload,
  Users,
  UserPlus,
} from 'lucide-react'
import { newId, type FileEntry, type PageProps } from '../model'
import { searchDestination } from '../workspace-search'
import { api, Modal, PageHeader, sessionFetch } from '../ui'
import { hostedDemo } from '../AIConnections'
import { uploadLarge, type UploadProgress } from '../file-upload'
import FileRecovery from './FileRecovery'
import FileSharing from './FileSharing'
import FileLink from './FileLink'
import FilePreview, { canPreview } from './FilePreview'
import {
  demoDrive,
  descendantIds,
  driveContents,
  emptyDrive,
  folderNameError,
  folderPath,
  itemFor,
  officeHref,
  officeKind,
  parseDrive,
  type DriveAction,
  type DriveFolder,
  type DriveListing,
  type DriveScope,
  type DriveView,
} from '../drive'
import type { OfficeData } from './office-format'
import './work.css'
import './office.css'
import './drive.css'

const Office = lazy(() => import('./Office'))
const maxFileBytes = 20 * 1024 * 1024
const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
const demoFiles = new Map<string, File>()
const layoutKey = 'crm-files-layout'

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

function storedLayout(): 'list' | 'grid' {
  try {
    return localStorage.getItem(layoutKey) === 'grid' ? 'grid' : 'list'
  } catch {
    return 'list'
  }
}

const views: { id: DriveView; label: string; Icon: typeof Folder }[] = [
  { id: 'drive', label: 'My Drive', Icon: HardDrive },
  { id: 'recent', label: 'Recent', Icon: Clock },
  { id: 'starred', label: 'Starred', Icon: Star },
  { id: 'received', label: 'Shared with me', Icon: UserPlus },
  { id: 'shared', label: 'Shared', Icon: Users },
]

type FolderDialog = { mode: 'create'; parentId: string } | { mode: 'rename'; folder: DriveFolder }
type MoveTarget = { kind: 'file'; file: FileEntry } | { kind: 'folder'; folder: DriveFolder }
const dragType = 'application/x-crm-drive'

export default function Files({
  data,
  storedUsage,
  catalogError,
  me,
  save,
  refresh,
  notify,
  demo,
  openId,
  revision,
}: PageProps & { openId?: string; revision: number; storedUsage?: number; catalogError?: boolean }) {
  const [progress, setProgress] = useState<UploadProgress>()
  const controller = useRef<AbortController | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<DriveScope>('all')
  const [view, setView] = useState<DriveView>('drive')
  const [recovery, setRecovery] = useState<string>()
  const team = !demo && view === 'shared'
  const folderView = team || view === 'drive'
  const manage = !team || me.role !== 'member'
  const destination = team ? 'shared' : 'drive'
  const endpoint = team ? 'drive?space=team' : 'drive'
  const rootName = team ? 'Team folders' : 'My Drive'
  const [folderId, setFolderId] = useState('')
  const [sort, setSort] = useState<'date' | 'name'>('date')
  const [layout, setLayout] = useState<'list' | 'grid'>(storedLayout)
  const [shared, setShared] = useState(false)
  const drivePage = useRef<HTMLDivElement>(null)
  const [dropHint, setDropHint] = useState('')
  const [dropFolder, setDropFolder] = useState<string>()
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const [removing, setRemoving] = useState<FileEntry | null>(null)
  const [preview, setPreview] = useState<FileEntry>()
  const [linkFile, setLinkFile] = useState<FileEntry>()
  const [sharing, setSharing] = useState<FileEntry | null>(null)
  const [removingFolder, setRemovingFolder] = useState<DriveFolder | null>(null)
  const [folderDialog, setFolderDialog] = useState<FolderDialog | null>(null)
  const [moving, setMoving] = useState<MoveTarget | null>(null)
  const [menu, setMenu] = useState<string>()
  const [drive, setDrive] = useState<DriveListing>(() => (demo ? demoDrive(me.id) : emptyDrive()))
  const [driveState, setDriveState] = useState<'loading' | 'ready' | 'unavailable'>(
    demo ? 'ready' : 'loading',
  )
  const [focusId, setFocusId] = useState(openId === 'docx' || openId === 'xlsx' ? undefined : openId)
  const [editor, setEditor] = useState<ReturnType<typeof blankFile> | undefined>(() =>
    openId === 'docx' || openId === 'xlsx' ? blankFile(openId) : undefined,
  )
  const folders = driveState === 'ready'

  useEffect(() => {
    if (demo) {
      setDrive(demoDrive(me.id))
      setDriveState('ready')
      return
    }
    let current = true
    api<unknown>(endpoint)
      .then((value) => {
        if (!current) return
        setDrive(parseDrive(value))
        setDriveState('ready')
      })
      .catch(() => {
        if (current) setDriveState('unavailable')
      })
    return () => {
      current = false
    }
  }, [demo, me.id, revision, endpoint])

  // A search result opens in the folder that holds the file.
  useEffect(() => {
    if (!focusId || !folders) return
    const target = itemFor(drive, focusId).folderId
    if (target) setFolderId(target)
    // Only on arrival: later moves should not pull the user back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folders])

  useEffect(() => {
    if (!menu) return
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent && event.key !== 'Escape') return
      if (event.target instanceof Element && event.target.closest('[data-drive-menu]')) return
      setMenu(undefined)
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', close)
    }
  }, [menu])

  const fileIds = useMemo(() => new Set(data.files.map((file) => file.id)), [data.files])
  const currentFolder = folders && drive.folders.some((folder) => folder.id === folderId) ? folderId : ''
  const crumbs = folders ? folderPath(drive.folders, currentFolder) : []
  const [limit, show] = useState(100)
  useEffect(() => show(100), [query, view, currentFolder, scope, sort])
  const result = driveContents(
    team ? data.files.filter((file) => file.shared) : data.files,
    folders ? drive : emptyDrive(),
    {
      view: team ? 'drive' : view,
      folderId: currentFolder,
      query,
      scope,
      memberId: me.id,
      sort,
    },
  )
  const visibleLimit = Math.max(limit, focusId ? result.files.findIndex((f) => f.id === focusId) + 1 : 0)
  const contents = { files: result.files.slice(0, visibleLimit), folders: result.folders.slice(0, limit) }
  const more = result.files.length > visibleLimit || result.folders.length > limit
  const searching = Boolean(query.trim())
  const demoUsage = data.files.reduce((sum, file) => (file.ownerId === me.id ? sum + file.size : sum), 0)
  const used = demo ? demoUsage : storedUsage
  const quota = me.quotaGB.toLocaleString() + ' GiB'
  const uploadFolder = folders && folderView && !searching ? currentFolder : ''
  const folderName = (id: string) => drive.folders.find((folder) => folder.id === id)?.name ?? rootName

  function navigate(nextView: DriveView, nextFolder = '') {
    if (working) return
    if (nextView === 'received') setScope('all')
    if (!demo && team !== (nextView === 'shared')) {
      setDriveState('loading')
      setDrive(emptyDrive())
      setScope('all')
    }
    setView(nextView)
    setFolderId(nextFolder)
    setQuery('')
    setFocusId(undefined)
    setMenu(undefined)
  }

  function chooseLayout(next: 'list' | 'grid') {
    setLayout(next)
    try {
      localStorage.setItem(layoutKey, next)
    } catch {
      // Layout preference is a convenience only.
    }
  }

  async function driveRequest(action: DriveAction) {
    const next = demo ? demoDrive(me.id, action, fileIds) : parseDrive(await api<unknown>(endpoint, action))
    setDrive(next)
    return next
  }

  async function runDrive(action: DriveAction, success: string) {
    if (working) return false
    setWorking(true)
    setError('')
    try {
      await driveRequest(action)
      if (success) notify(success)
      return true
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not update Files.')
      return false
    } finally {
      setWorking(false)
    }
  }

  function toggleStar(file: FileEntry) {
    const item = itemFor(drive, file.id)
    void runDrive(
      { action: 'file', fileId: file.id, folderId: item.folderId, starred: !item.starred },
      item.starred ? 'Removed from Starred' : 'Added to Starred',
    )
  }

  async function moveFile(file: FileEntry, target: string) {
    const item = itemFor(drive, file.id)
    if (item.folderId === target) return true
    return runDrive(
      { action: 'file', fileId: file.id, folderId: target, starred: item.starred },
      'Moved to ' + folderName(target),
    )
  }

  async function moveFolder(folder: DriveFolder, target: string) {
    if (folder.parentId === target) return true
    return runDrive(
      { action: 'folder', id: folder.id, name: folder.name, parentId: target },
      'Moved to ' + folderName(target),
    )
  }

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
      const kind = officeKind(entry.name) ?? 'docx'
      const data = reopenOffice(await source.arrayBuffer(), kind)
      setEditor({ name: entry.name.slice(0, -5).slice(0, 150), data, existing: true })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not open this file.')
    } finally {
      setWorking(false)
    }
  }

  async function upload(selection: File[], visibility = shared, folder = uploadFolder) {
    if (!selection.length || working) return 'Wait until the current upload finishes.'
    setWorking(true)
    setError('')
    const failures: string[] = []
    const target = team && !visibility ? '' : folder
    const placed: string[] = []
    let uploaded = 0
    const uploadedDemo: { entry: FileEntry; file: File }[] = []
    let nextDemoUsage = demoUsage
    try {
      for (const file of selection) {
        if (demo && file.size > maxFileBytes) {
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
          if (file.size > maxFileBytes) {
            const current = new AbortController()
            controller.current = current
            try {
              placed.push(await uploadLarge(file, me.id, visibility, target, current.signal, setProgress))
              uploaded++
            } finally {
              setProgress(undefined)
              controller.current = null
            }
            continue
          }
          const form = new FormData()
          form.append('file', file)
          form.append('shared', String(visibility))
          const response = await sessionFetch('/api/files', { method: 'POST', body: form })
          if (!response.ok) throw new Error(await requestError(response, 'Upload failed.'))
          const body = (await response.json().catch(() => null)) as { file?: { id?: unknown } } | null
          if (typeof body?.file?.id === 'string') placed.push(body.file.id)
          uploaded++
        } catch (failure) {
          failures.push(file.name + ' · ' + (failure instanceof Error ? failure.message : 'Upload failed.'))
        }
      }

      if (uploadedDemo.length) {
        const newEntries = uploadedDemo.map((item) => item.entry)
        if (await save({ files: [...data.files, ...newEntries] })) {
          for (const item of uploadedDemo) {
            demoFiles.set(item.entry.id, item.file)
            placed.push(item.entry.id)
          }
          uploaded += uploadedDemo.length
        }
      }
      if (target) {
        for (const fileId of placed) {
          try {
            if (demo) setDrive(demoDrive(me.id, { action: 'file', fileId, folderId: target, starred: false }))
            else
              setDrive(
                parseDrive(
                  await api<unknown>(endpoint, { action: 'file', fileId, folderId: target, starred: false }),
                ),
              )
          } catch {
            failures.push('Some uploads stayed in My Drive because the folder could not be updated.')
            break
          }
        }
      }
      if (uploaded) {
        if (!demo) await refresh()
        setScope('all')
        setQuery('')
        const where = target ? ' to ' + folderName(target) : ''
        notify((uploaded === 1 ? 'File uploaded' : uploaded + ' files uploaded') + where)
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
        const response = await sessionFetch(
          '/api/files/' + encodeURIComponent(removing.id) + '?expectedRevision=' + revision,
          {
            method: 'DELETE',
          },
        )
        if (!response.ok) throw new Error(await requestError(response, 'The file could not be removed.'))
        await refresh()
      }
      setRemoving(null)
      notify(demo ? 'File removed' : 'Moved to Trash')
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The file could not be removed.')
    } finally {
      setWorking(false)
    }
  }

  async function submitFolder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!folderDialog) return
    const name = String(new FormData(event.currentTarget).get('name') ?? '')
    const parentId = folderDialog.mode === 'create' ? folderDialog.parentId : folderDialog.folder.parentId
    const problem = folderNameError(
      drive.folders,
      name,
      parentId,
      folderDialog.mode === 'rename' ? folderDialog.folder.id : '',
    )
    if (problem) return setError(problem)
    const done =
      folderDialog.mode === 'create'
        ? await runDrive({ action: 'create', name: name.trim(), parentId }, 'Folder created')
        : await runDrive(
            { action: 'folder', id: folderDialog.folder.id, name: name.trim(), parentId },
            'Folder renamed',
          )
    if (done) setFolderDialog(null)
  }

  // The main element includes the padding and blank space below a short file list.
  // Resolve the target again on drop, even if the browser skipped dragover.
  const handleFiles = useEffectEvent((event: globalThis.DragEvent) => {
    const transfer = event.dataTransfer
    if (!transfer || (!transfer.types.includes('Files') && !transfer.files.length)) return
    const element = event.target instanceof Element ? event.target : null
    if (element?.closest('dialog') || document.querySelector('dialog[open]') || editor) return
    event.preventDefault()
    const folder = element?.closest<HTMLElement>('[data-drive-folder]')?.dataset.driveFolder
    const target = folder ?? uploadFolder
    const blocked =
      view === 'received'
        ? 'Shared with me does not accept uploads. Open My Drive to add files.'
        : element?.closest('.drive-nav') && folder === undefined
          ? 'Open the destination folder before uploading.'
          : working
            ? 'Wait for the current action to finish before dropping files.'
            : folderId && !searching && folderId !== currentFolder
              ? 'Reopen the destination folder before uploading.'
              : ''
    if (event.type === 'dragover') {
      transfer.dropEffect = blocked ? 'none' : 'copy'
      setDropFolder(blocked ? undefined : folder)
      setDropHint(
        blocked || 'Drop into ' + folderName(target) + (team || shared ? ' · Team shared' : ' · Private'),
      )
      return
    }
    setDropHint('')
    setDropFolder(undefined)
    if (blocked) return notify(blocked)
    const items = Array.from(transfer.items).filter((item) => item.kind === 'file')
    const folders = new Set(
      items.flatMap((item, index) => (item.webkitGetAsEntry?.()?.isDirectory ? [index] : [])),
    )
    const files = Array.from(transfer.files).filter((_, index) => !folders.has(index))
    if (folders.size) {
      notify('Folders can’t be uploaded. Drop the files inside instead.')
      if (!files.length) return
    }
    if (!files.length) return notify('Drop files or choose Upload files.')
    void upload(files, team || shared, target)
  })
  useEffect(() => {
    const main = drivePage.current?.closest('main') ?? drivePage.current
    if (!main) return
    const reset = () => {
      setDropHint('')
      setDropFolder(undefined)
    }
    const leave = (event: globalThis.DragEvent) => {
      if (!(event.relatedTarget instanceof Node) || !main.contains(event.relatedTarget)) reset()
    }
    const handle = (event: globalThis.DragEvent) => handleFiles(event)
    main.addEventListener('dragover', handle)
    main.addEventListener('drop', handle)
    main.addEventListener('dragleave', leave)
    window.addEventListener('dragend', reset)
    window.addEventListener('drop', reset)
    return () => {
      main.removeEventListener('dragover', handle)
      main.removeEventListener('drop', handle)
      main.removeEventListener('dragleave', leave)
      window.removeEventListener('dragend', reset)
      window.removeEventListener('drop', reset)
    }
  }, [])

  function dragProps(id: string) {
    return {
      draggable:
        folders && !working && (manage || data.files.some((f) => f.id === id && f.ownerId === me.id)),
      onDragStart: (event: DragEvent) => {
        event.dataTransfer.setData(dragType, id)
        event.dataTransfer.effectAllowed = 'move'
      },
    }
  }

  function dropProps(target: string) {
    if (!folders) return {}
    return {
      'data-drive-folder': target,
      'data-drop': dropFolder === target || undefined,
      onDragOver: (event: DragEvent) => {
        if (!event.dataTransfer.types.includes(dragType) || working) return
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = 'move'
        setDropFolder(target)
      },
      onDragLeave: (event: DragEvent) => {
        if (event.dataTransfer.types.includes(dragType)) setDropFolder(undefined)
      },
      onDrop: (event: DragEvent) => {
        const id = event.dataTransfer.getData(dragType)
        if (!id) return
        event.preventDefault()
        event.stopPropagation()
        setDropFolder(undefined)
        const file = data.files.find((entry) => entry.id === id)
        if (file) return void moveFile(file, target)
        const folder = drive.folders.find((entry) => entry.id === id)
        if (folder && !descendantIds(drive.folders, folder.id).has(target)) void moveFolder(folder, target)
      },
    }
  }

  function fileActions(file: FileEntry) {
    const canMove = folders && (manage || file.ownerId === me.id)
    const canLocate = folders && itemFor(drive, file.id).folderId && (searching || !folderView)
    const starred = itemFor(drive, file.id).starred
    const kind = officeKind(file.name)
    const menuId = 'file:' + file.id
    return (
      <div className="work-inline drive-actions">
        {folders && !team && (
          <button
            className="work-icon-button drive-star"
            aria-label={(starred ? 'Unstar ' : 'Star ') + file.name}
            aria-pressed={starred}
            disabled={working}
            onClick={() => toggleStar(file)}
          >
            <Star size={15} fill={starred ? 'currentColor' : 'none'} />
          </button>
        )}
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
        {!demo && file.ownerId === me.id && (
          <button
            className="work-icon-button"
            aria-label={'Share ' + file.name}
            title="Share"
            disabled={working}
            onClick={() => setSharing(file)}
          >
            <UserPlus size={15} />
          </button>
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
        {(canMove || canLocate || (kind && !demo)) && (
          <div className="drive-menu-anchor" data-drive-menu>
            <button
              className="work-icon-button"
              aria-label={'More actions for ' + file.name}
              aria-haspopup="menu"
              aria-expanded={menu === menuId}
              onClick={() => setMenu(menu === menuId ? undefined : menuId)}
            >
              <MoreHorizontal size={15} />
            </button>
            {menu === menuId && (
              <div className="drive-menu" role="menu" aria-label={'Actions for ' + file.name}>
                {!demo && file.ownerId === me.id && (
                  <button
                    role="menuitem"
                    disabled={working}
                    onClick={() => {
                      setMenu(undefined)
                      setSharing(file)
                    }}
                  >
                    <UserPlus size={14} /> Share
                  </button>
                )}
                {kind && !demo && (
                  <a
                    role="menuitem"
                    href={officeHref(kind, file.id)}
                    target="_blank"
                    rel="noopener"
                    onClick={() => setMenu(undefined)}
                  >
                    <ExternalLink size={14} /> Open in new tab
                  </a>
                )}
                {kind && (
                  <button
                    role="menuitem"
                    disabled={working}
                    onClick={() => {
                      setMenu(undefined)
                      void openOffice(file)
                    }}
                  >
                    <Pencil size={14} /> Open here
                  </button>
                )}
                {kind && !demo && file.ownerId === me.id && (
                  <button
                    role="menuitem"
                    onClick={() => {
                      setMenu(undefined)
                      setRecovery(file.id)
                    }}
                  >
                    <History size={14} />
                    Version history
                  </button>
                )}
                {canMove && (
                  <button
                    role="menuitem"
                    disabled={working}
                    onClick={() => {
                      setMenu(undefined)
                      setError('')
                      setMoving({ kind: 'file', file })
                    }}
                  >
                    <FolderInput size={14} /> Move to…
                  </button>
                )}
                {canLocate && (
                  <button
                    role="menuitem"
                    onClick={() => navigate(destination, itemFor(drive, file.id).folderId)}
                  >
                    <Folder size={14} /> Show file location
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    )
  }

  function folderActions(folder: DriveFolder) {
    if (!manage) return null
    const menuId = 'folder:' + folder.id
    return (
      <div className="work-inline drive-actions">
        <div className="drive-menu-anchor" data-drive-menu>
          <button
            className="work-icon-button"
            aria-label={'More actions for folder ' + folder.name}
            aria-haspopup="menu"
            aria-expanded={menu === menuId}
            onClick={() => setMenu(menu === menuId ? undefined : menuId)}
          >
            <MoreHorizontal size={15} />
          </button>
          {menu === menuId && (
            <div className="drive-menu" role="menu" aria-label={'Actions for folder ' + folder.name}>
              <button
                role="menuitem"
                onClick={() => {
                  setMenu(undefined)
                  setError('')
                  setFolderDialog({ mode: 'rename', folder })
                }}
              >
                <Pencil size={14} /> Rename
              </button>
              <button
                role="menuitem"
                onClick={() => {
                  setMenu(undefined)
                  setError('')
                  setMoving({ kind: 'folder', folder })
                }}
              >
                <FolderInput size={14} /> Move to…
              </button>
              <button
                role="menuitem"
                onClick={() => {
                  setMenu(undefined)
                  setError('')
                  setRemovingFolder(folder)
                }}
              >
                <Trash2 size={14} /> Delete folder
              </button>
            </div>
          )}
        </div>
      </div>
    )
  }

  function linkAllowed(file: FileEntry) {
    return !demo && !hostedDemo && file.ownerId === me.id
  }
  function linkAction(file: FileEntry) {
    return (
      linkAllowed(file) && (
        <button
          className="drive-copy-link"
          type="button"
          aria-label={'Copy link for ' + file.name}
          onClick={() => setLinkFile(file)}
        >
          <Link2 size={15} /> Copy link
        </button>
      )
    )
  }
  function previewProps(file: FileEntry) {
    if (demo || officeKind(file.name) || !canPreview(file)) return {}
    return {
      'data-preview': true,
      onClick: (event: React.MouseEvent) => {
        if (event.target instanceof Element && !event.target.closest('a,button,.drive-actions'))
          setPreview(file)
      },
    }
  }

  function fileTitle(file: FileEntry) {
    const kind = officeKind(file.name)
    if (kind && !demo)
      return (
        <a
          className="office-open"
          href={officeHref(kind, file.id)}
          target="_blank"
          rel="noopener"
          aria-label={'Open ' + file.name + ' in a new tab'}
        >
          <strong>{file.name}</strong>
        </a>
      )
    if (!demo && canPreview(file))
      return (
        <button className="office-open" aria-label={'Preview ' + file.name} onClick={() => setPreview(file)}>
          <strong>{file.name}</strong>
        </button>
      )
    return kind ? (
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
    )
  }

  function fileMeta(file: FileEntry) {
    const owner = data.members.find((member) => member.id === file.ownerId)
    const location = itemFor(drive, file.id).folderId
    const parts = [bytesLabel(file.size)]
    if (owner && file.ownerId !== me.id) parts.push(owner.name)
    if (folders && (searching || !folderView)) parts.push('in ' + folderName(location))
    return parts.join(' · ')
  }

  function accessBadge(file: FileEntry) {
    return (
      <span className="work-badge" data-tone={file.shared || file.limited ? 'blue' : undefined}>
        {file.shared || file.limited ? (
          <Users size={12} aria-hidden="true" />
        ) : (
          <LockKeyhole size={12} aria-hidden="true" />
        )}
        {file.shared ? 'Shared' : file.limited ? 'Selected' : 'Private'}
      </span>
    )
  }

  const title = searching
    ? 'Search results'
    : view === 'drive'
      ? (crumbs.at(-1)?.name ?? 'My Drive')
      : views.find((item) => item.id === view)!.label
  const empty = !contents.folders.length && !contents.files.length
  const emptyText = searching
    ? ['No matching files', 'Try a different name or filter.']
    : view === 'received'
      ? ['Nothing shared with you yet', 'Files teammates share directly with you appear here.']
      : !data.files.length && !drive.folders.length
        ? ['No files yet', 'Create a document or spreadsheet above, or upload an existing file.']
        : view === 'starred'
          ? ['No starred files', 'Star a file to find it quickly here.']
          : view === 'shared'
            ? ['No shared files', 'Files uploaded as Team shared appear here.']
            : view === 'recent'
              ? ['No recent files', 'Files you add appear here.']
              : scope !== 'all'
                ? ['No matching files', 'Try a different filter.']
                : ['This folder is empty', 'Drop files here or use Upload files.']

  return (
    <div ref={drivePage} className="work-page drive-page" data-file-hover={dropHint ? true : undefined}>
      {dropHint && (
        <div className="drive-drop-hint" role="status">
          {dropHint}
        </div>
      )}
      {preview && (
        <FilePreview
          file={preview}
          onClose={() => setPreview(undefined)}
          onCopyLink={linkAllowed(preview) ? () => setLinkFile(preview) : undefined}
          onDownload={() => {
            const a = document.createElement('a')
            a.href = '/api/files/' + encodeURIComponent(preview.id) + '?download=1'
            a.download = preview.name
            a.click()
          }}
        />
      )}
      {linkFile && (
        <Modal title="Copy link" onClose={() => setLinkFile(undefined)}>
          <strong className="drive-link-name">{linkFile.name}</strong>
          <FileLink key={linkFile.id} fileId={linkFile.id} notify={notify} quick />
        </Modal>
      )}
      {sharing && (
        <FileSharing
          file={sharing}
          close={() => setSharing(null)}
          notify={notify}
          saved={(notice) => {
            setSharing(null)
            notify(notice)
            void refresh()
          }}
        />
      )}
      <PageHeader
        title="Files"
        description="Create documents and spreadsheets, organize folders and share files with teammates."
        actions={
          view === 'received' ? (
            <button className="btn" onClick={() => navigate('drive')}>
              Open My Drive
            </button>
          ) : (
            <>
              {folders && manage && (
                <button
                  className="btn"
                  disabled={working}
                  onClick={() => {
                    setError('')
                    setFolderDialog({ mode: 'create', parentId: uploadFolder })
                  }}
                >
                  <FolderPlus size={16} /> New folder
                </button>
              )}
              {!team &&
                (['docx', 'xlsx'] as const).map((kind) => {
                  const title = kind === 'docx' ? 'New document' : 'New spreadsheet'
                  const Icon = kind === 'docx' ? FileText : Sheet
                  const folder =
                    uploadFolder && !searching ? '?folder=' + encodeURIComponent(uploadFolder) : ''
                  return (
                    <span key={kind} className="drive-new">
                      {!demo && (
                        <a
                          className="btn"
                          href={officeHref(kind) + folder}
                          target="_blank"
                          rel="noopener"
                          aria-label={title + ' in a new tab'}
                          title={title + ' in a new tab'}
                        >
                          <Icon size={16} />
                          {title}
                          <ExternalLink size={14} />
                        </a>
                      )}
                      <button
                        className={demo ? 'btn' : 'btn drive-tab-link'}
                        disabled={working}
                        onClick={() => setEditor(blankFile(kind))}
                        aria-label={demo ? title : title + ' here'}
                        title={demo ? title : 'Quick edit here'}
                      >
                        {demo ? (
                          <>
                            <Icon size={16} />
                            {title}
                          </>
                        ) : (
                          <Pencil size={14} />
                        )}
                      </button>
                    </span>
                  )
                })}
              <button className="btn primary" disabled={working} onClick={() => picker.current?.click()}>
                <Upload size={16} />{' '}
                {working && !removing && !folderDialog && !moving && !removingFolder
                  ? 'Working…'
                  : team
                    ? 'Upload shared files'
                    : 'Upload files'}
              </button>
            </>
          )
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
          void upload(files, team || shared)
        }}
      />

      {catalogError && <p role="alert">Could not load all files. Refresh to retry.</p>}
      {progress && (
        <div className="card inset stack">
          <div className="work-inline work-inline-wrap">
            <strong role="status" style={{ overflowWrap: 'anywhere' }}>
              {progress.message} · {progress.name}
            </strong>
            <span>
              {bytesLabel(progress.sent)} of {bytesLabel(progress.size)}
            </span>
            <button
              type="button"
              className="btn small"
              disabled={progress.message === 'Finishing'}
              onClick={() => controller.current?.abort()}
            >
              Cancel upload
            </button>
          </div>
          <progress
            aria-label="File upload progress"
            style={{ width: '100%' }}
            value={progress.sent}
            max={progress.size}
          />
          <small>After a disconnect, select the same file in this folder within 24 hours to resume.</small>
        </div>
      )}
      {view === 'received' ? (
        <p className="work-muted work-small">
          Shared with me does not accept uploads. Open My Drive to add files.
        </p>
      ) : team ? (
        <p className="work-muted work-small">
          Everyone with Files access sees these folders and uploads. Managers organize folders. You can move
          your own shared files here.
        </p>
      ) : (
        <div className="work-file-drop" data-active={Boolean(dropHint)}>
          <span className="work-file-drop-text">
            <Upload size={17} aria-hidden="true" /> Drop files anywhere on this page
            {uploadFolder ? ' into ' + folderName(uploadFolder) : ''} ·{' '}
            {demo
              ? '20 MiB per file'
              : hostedDemo
                ? '8 MiB demo storage'
                : 'Large uploads resume automatically'}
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
      )}

      {demo && (
        <p className="work-muted work-small">Demo uploads and folders last until you reload the page.</p>
      )}
      {driveState === 'unavailable' && (
        <p className="work-muted work-small">
          Folders and stars are unavailable right now. Your files are listed below.
        </p>
      )}
      {error && !removing && !removingFolder && !folderDialog && !moving && (
        <p className="work-error" role="alert">
          {error}
        </p>
      )}

      <div className="drive-layout">
        <nav className="drive-nav" aria-label="File views">
          {views
            .filter((v) => !demo || v.id !== 'received')
            .map(({ id, label, Icon }) => (
              <button
                key={id}
                aria-pressed={view === id && !(id === 'drive' && searching)}
                disabled={id === 'starred' && !folders}
                onClick={() => navigate(id)}
                {...(id === destination ? dropProps('') : {})}
              >
                <Icon size={15} aria-hidden="true" /> {label}
              </button>
            ))}
          {!demo && (
            <button onClick={() => setRecovery('')}>
              <Trash2 size={15} />
              Trash
            </button>
          )}
          <span className="drive-usage work-muted work-micro">
            <HardDrive size={14} aria-hidden="true" />
            {used === undefined ? quota + ' storage quota' : bytesLabel(used) + ' of ' + quota + ' used'}
          </span>
        </nav>

        <div className="drive-main">
          <div className="work-toolbar">
            <div className="work-inline work-inline-wrap drive-filters">
              <label className="work-search">
                <Search size={15} aria-hidden="true" />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  type="search"
                  aria-label="Search files"
                  placeholder="Search in Files"
                />
              </label>
              <select
                className="work-select"
                value={scope}
                disabled={view === 'received'}
                onChange={(event) => setScope(event.target.value as DriveScope)}
                aria-label="Filter files by visibility"
              >
                <option value="all">All files</option>
                <option value="mine">My files</option>
                <option value="shared">Team shared</option>
              </select>
              <select
                className="work-select"
                value={sort}
                disabled={view === 'recent'}
                onChange={(event) => setSort(event.target.value === 'name' ? 'name' : 'date')}
                aria-label="Sort files"
              >
                <option value="date">Newest first</option>
                <option value="name">Name</option>
              </select>
            </div>
            <div className="work-tabs" role="group" aria-label="Layout">
              <button
                aria-pressed={layout === 'list'}
                aria-label="List view"
                onClick={() => chooseLayout('list')}
              >
                <List size={15} />
              </button>
              <button
                aria-pressed={layout === 'grid'}
                aria-label="Grid view"
                onClick={() => chooseLayout('grid')}
              >
                <LayoutGrid size={15} />
              </button>
            </div>
          </div>

          {more && (
            <div className="work-inline work-inline-wrap">
              <small>
                {result.folders.length.toLocaleString()} folders · {result.files.length.toLocaleString()}{' '}
                files
              </small>
              <button className="btn small" onClick={() => show((n) => n + 100)}>
                Show more
              </button>
            </div>
          )}
          {folderView && !searching ? (
            <nav className="drive-crumbs" aria-label="Folder path">
              <ol>
                <li>
                  <button
                    aria-current={crumbs.length ? undefined : 'page'}
                    onClick={() => navigate(destination)}
                    {...dropProps('')}
                  >
                    {rootName}
                  </button>
                </li>
                {crumbs.map((crumb, index) => (
                  <li key={crumb.id}>
                    <ChevronRight size={14} aria-hidden="true" />
                    <button
                      aria-current={index === crumbs.length - 1 ? 'page' : undefined}
                      onClick={() => navigate(destination, crumb.id)}
                      {...dropProps(crumb.id)}
                    >
                      {crumb.name}
                    </button>
                  </li>
                ))}
              </ol>
            </nav>
          ) : (
            <h2 className="drive-title">{title}</h2>
          )}

          <section className="work-panel" aria-label="Files">
            {empty ? (
              <div className="work-empty">
                {view === 'drive' && !searching && data.files.length ? (
                  <Folder size={23} />
                ) : (
                  <File size={23} />
                )}
                <strong>{emptyText[0]}</strong>
                <p>{emptyText[1]}</p>
              </div>
            ) : layout === 'grid' ? (
              <div className="drive-grid">
                {contents.folders.map((folder) => (
                  <div
                    key={folder.id}
                    className="drive-card drive-folder-card"
                    {...dragProps(folder.id)}
                    {...dropProps(folder.id)}
                  >
                    <button
                      className="drive-card-open"
                      aria-label={'Open folder ' + folder.name}
                      onClick={() => navigate(destination, folder.id)}
                    >
                      <span className="work-file-icon drive-folder-icon">
                        <Folder size={17} aria-hidden="true" />
                      </span>
                      <strong className="work-truncate" title={folder.name}>
                        {folder.name}
                      </strong>
                    </button>
                    {folderActions(folder)}
                  </div>
                ))}
                {contents.files.map((file) => {
                  const { label, Icon } = fileKind(file)
                  return (
                    <div
                      key={file.id}
                      className="drive-card"
                      {...previewProps(file)}
                      {...dragProps(file.id)}
                      {...searchDestination(file.id === focusId)}
                    >
                      <div className="drive-card-preview">
                        <Icon size={30} aria-hidden="true" />
                        <span className="work-micro">{label}</span>
                      </div>
                      <div className="work-truncate drive-card-name" title={file.name}>
                        {fileTitle(file)}
                      </div>
                      <div className="work-muted work-micro work-truncate">{fileMeta(file)}</div>
                      {linkAction(file)}
                      <div className="drive-card-foot">
                        {accessBadge(file)}
                        {fileActions(file)}
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : (
              <table className="work-file-table drive-table">
                <thead>
                  <tr>
                    <th scope="col">Name</th>
                    <th scope="col" className="work-file-type">
                      Type
                    </th>
                    <th scope="col" className="drive-access">
                      Access
                    </th>
                    <th scope="col" className="work-file-date">
                      Added
                    </th>
                    <th scope="col">
                      <span className="drive-visually-hidden">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {contents.folders.map((folder) => (
                    <tr key={folder.id} {...dragProps(folder.id)} {...dropProps(folder.id)}>
                      <td>
                        <div className="work-file-name">
                          <span className="work-file-icon drive-folder-icon">
                            <Folder size={17} aria-hidden="true" />
                          </span>
                          <div className="work-truncate" title={folder.name}>
                            <button
                              className="office-open drive-folder-open"
                              aria-label={'Open folder ' + folder.name}
                              onClick={() => navigate(destination, folder.id)}
                            >
                              <strong>{folder.name}</strong>
                            </button>
                            {searching && (
                              <div className="work-muted work-micro work-truncate">
                                in {folderName(folder.parentId)}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="work-file-type">Folder</td>
                      <td className="drive-access">
                        <span className="work-badge">
                          {team ? (
                            <>
                              <Users size={12} />
                              Team
                            </>
                          ) : (
                            <>
                              <LockKeyhole size={12} aria-hidden="true" /> Personal
                            </>
                          )}
                        </span>
                      </td>
                      <td className="work-file-date work-muted">—</td>
                      <td>{folderActions(folder)}</td>
                    </tr>
                  ))}
                  {contents.files.map((file) => {
                    const { label, Icon } = fileKind(file)
                    const date = new Date(file.createdAt)
                    return (
                      <tr
                        key={file.id}
                        {...previewProps(file)}
                        {...dragProps(file.id)}
                        {...searchDestination(file.id === focusId)}
                      >
                        <td>
                          <div className="work-file-name">
                            <span className="work-file-icon">
                              <Icon size={17} aria-hidden="true" />
                            </span>
                            <div>
                              <div className="work-truncate" title={file.name}>
                                {fileTitle(file)}
                              </div>
                              <div className="work-muted work-micro work-truncate">
                                <span className="drive-inline-access">
                                  {file.shared
                                    ? 'Shared · '
                                    : file.limited
                                      ? 'Selected people · '
                                      : 'Private · '}
                                </span>
                                {fileMeta(file)}
                              </div>
                              {linkAction(file)}
                            </div>
                          </div>
                        </td>
                        <td className="work-file-type">{label}</td>
                        <td className="drive-access">{accessBadge(file)}</td>
                        <td className="work-file-date work-muted">
                          {Number.isNaN(date.getTime()) ? '—' : dateFormat.format(date)}
                        </td>
                        <td>{fileActions(file)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </section>
        </div>
      </div>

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

      {folderDialog && (
        <Modal
          title={folderDialog.mode === 'create' ? 'New folder' : 'Rename folder'}
          onClose={() => {
            if (!working) setFolderDialog(null)
          }}
        >
          <form onSubmit={(event) => void submitFolder(event)}>
            <label className="field">
              Folder name
              <input
                name="name"
                defaultValue={folderDialog.mode === 'rename' ? folderDialog.folder.name : ''}
                maxLength={100}
                required
                autoFocus
              />
            </label>
            <p className="work-muted work-micro">
              {folderDialog.mode === 'create' ? 'Creates the folder in ' : 'Located in '}
              {folderName(
                folderDialog.mode === 'create' ? folderDialog.parentId : folderDialog.folder.parentId,
              )}
              . Folders are personal and do not change who can open a file.
            </p>
            {error && (
              <p className="work-error" role="alert">
                {error}
              </p>
            )}
            <div className="modal-actions">
              <button type="button" className="btn" disabled={working} onClick={() => setFolderDialog(null)}>
                Cancel
              </button>
              <button type="submit" className="btn primary" disabled={working}>
                {folderDialog.mode === 'create' ? 'Create' : 'Rename'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {moving && (
        <MoveDialog
          rootName={rootName}
          target={moving}
          drive={drive}
          working={working}
          error={error}
          current={moving.kind === 'file' ? itemFor(drive, moving.file.id).folderId : moving.folder.parentId}
          onClose={() => {
            if (!working) setMoving(null)
          }}
          onMove={async (destination) => {
            const done =
              moving.kind === 'file'
                ? await moveFile(moving.file, destination)
                : await moveFolder(moving.folder, destination)
            if (done) setMoving(null)
          }}
        />
      )}

      {removingFolder && (
        <Modal
          title="Delete folder"
          onClose={() => {
            if (!working) setRemovingFolder(null)
          }}
        >
          <p className="work-small">
            Delete <strong>{removingFolder.name}</strong>? Only empty folders can be deleted. Files are never
            removed with a folder.
          </p>
          {error && (
            <p className="work-error" role="alert">
              {error}
            </p>
          )}
          <div className="modal-actions">
            <button className="btn" disabled={working} onClick={() => setRemovingFolder(null)}>
              Cancel
            </button>
            <button
              className="btn primary"
              disabled={working}
              onClick={async () => {
                const folder = removingFolder
                if (await runDrive({ action: 'delete', id: folder.id }, 'Folder deleted')) {
                  setRemovingFolder(null)
                  if (currentFolder === folder.id) setFolderId(folder.parentId)
                }
              }}
            >
              {working ? 'Deleting…' : 'Delete'}
            </button>
          </div>
        </Modal>
      )}

      {recovery !== undefined && (
        <FileRecovery
          fileId={recovery}
          onClose={() => setRecovery(undefined)}
          onChanged={() => void refresh()}
        />
      )}
      {removing && (
        <Modal
          title="Remove file"
          onClose={() => {
            if (!working) setRemoving(null)
          }}
        >
          <p className="work-small">
            Remove <strong>{removing.name}</strong>
            {demo
              ? ' from storage?'
              : ' from Files? It stays in your private Trash for 30 days and counts toward storage.'}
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

function MoveDialog({
  rootName,
  target,
  drive,
  current,
  working,
  error,
  onClose,
  onMove,
}: {
  rootName: string
  target: MoveTarget
  drive: DriveListing
  current: string
  working: boolean
  error: string
  onClose: () => void
  onMove: (folderId: string) => void
}) {
  const [choice, setChoice] = useState(current)
  const blocked =
    target.kind === 'folder' ? descendantIds(drive.folders, target.folder.id) : new Set<string>()
  const name = target.kind === 'file' ? target.file.name : target.folder.name
  // Depth-first tree so nesting reads naturally.
  const rows: { folder: DriveFolder; depth: number }[] = []
  const walk = (parentId: string, depth: number) => {
    for (const folder of drive.folders
      .filter((row) => row.parentId === parentId)
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))) {
      rows.push({ folder, depth })
      if (depth < 20) walk(folder.id, depth + 1)
    }
  }
  walk('', 1)
  return (
    <Modal title="Move" onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          onMove(choice)
        }}
      >
        <p className="work-small">
          Move <strong>{name}</strong> to:
        </p>
        <fieldset className="drive-picker">
          <legend className="drive-visually-hidden">Destination folder</legend>
          <label style={{ paddingInlineStart: 8 }}>
            <input type="radio" name="destination" checked={choice === ''} onChange={() => setChoice('')} />
            <HardDrive size={14} aria-hidden="true" /> {rootName}
          </label>
          {rows.map(({ folder, depth }) => (
            <label key={folder.id} style={{ paddingInlineStart: 8 + depth * 16 }}>
              <input
                type="radio"
                name="destination"
                checked={choice === folder.id}
                disabled={blocked.has(folder.id)}
                onChange={() => setChoice(folder.id)}
              />
              <Folder size={14} aria-hidden="true" /> <span className="work-truncate">{folder.name}</span>
            </label>
          ))}
        </fieldset>
        {error && (
          <p className="work-error" role="alert">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" className="btn" disabled={working} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={working || choice === current}>
            {working ? 'Moving…' : 'Move here'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
