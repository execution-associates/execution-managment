// Drive-style organization for Files. Folders and stars are personal metadata:
// they never change who can see a file. The server scopes `files` first; this
// module only arranges what the member can already open.
import type { FileEntry } from './model'

export interface DriveFolder {
  id: string
  name: string
  parentId: string
}
export interface DriveItem {
  fileId: string
  folderId: string
  starred: boolean
}
export interface DriveListing {
  folders: DriveFolder[]
  items: DriveItem[]
}
export type DriveAction =
  | { action: 'create'; name: string; parentId: string }
  | { action: 'folder'; id: string; name: string; parentId: string }
  | { action: 'delete'; id: string }
  | { action: 'file'; fileId: string; folderId: string; starred: boolean }

export type DriveView = 'drive' | 'recent' | 'starred' | 'shared' | 'received'
export type DriveScope = 'all' | 'mine' | 'shared'
export type OfficeKind = 'docx' | 'xlsx'

export const folderNameLimit = 100
export const folderLimit = 5000
export const folderDepthLimit = 20
export const recentLimit = 50

export function emptyDrive(): DriveListing {
  return { folders: [], items: [] }
}

const text = (value: unknown) => (typeof value === 'string' ? value : '')

// Accepts a server response defensively so a partial or older backend cannot
// break the Files page. Unknown parents become root; duplicate ids are dropped.
export function parseDrive(value: unknown): DriveListing {
  const body = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  const folders: DriveFolder[] = []
  const seen = new Set<string>()
  for (const row of Array.isArray(body.folders) ? body.folders : []) {
    const folder = row && typeof row === 'object' ? (row as Record<string, unknown>) : {}
    const id = text(folder.id)
    if (!id || seen.has(id)) continue
    seen.add(id)
    folders.push({ id, name: text(folder.name) || 'Untitled folder', parentId: text(folder.parentId) })
  }
  for (const folder of folders)
    if (!seen.has(folder.parentId) || folder.parentId === folder.id) folder.parentId = ''
  // Break any cycle by moving the first folder found on it to root.
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  for (const folder of folders) {
    const path = new Set<string>()
    let cursor: DriveFolder | undefined = folder
    while (cursor && cursor.parentId) {
      if (path.has(cursor.id)) {
        cursor.parentId = ''
        break
      }
      path.add(cursor.id)
      cursor = byId.get(cursor.parentId)
    }
  }
  const items: DriveItem[] = []
  const files = new Set<string>()
  for (const row of Array.isArray(body.items) ? body.items : []) {
    const item = row && typeof row === 'object' ? (row as Record<string, unknown>) : {}
    const fileId = text(item.fileId)
    if (!fileId || files.has(fileId)) continue
    files.add(fileId)
    const folderId = seen.has(text(item.folderId)) ? text(item.folderId) : ''
    items.push({ fileId, folderId, starred: item.starred === true })
  }
  return { folders, items }
}

export function folderNameError(
  folders: DriveFolder[],
  name: string,
  parentId: string,
  exceptId = '',
): string {
  const trimmed = name.trim()
  if (!trimmed) return 'Enter a folder name.'
  if (trimmed === '.' || trimmed === '..') return 'Choose a different folder name.'
  if (trimmed.length > folderNameLimit) return `Use ${folderNameLimit} characters or fewer.`
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f/\\]/.test(trimmed))
    return 'Folder names cannot contain slashes or control characters.'
  const lower = trimmed.toLowerCase()
  if (folders.some((f) => f.id !== exceptId && f.parentId === parentId && f.name.toLowerCase() === lower))
    return 'A folder with this name already exists here.'
  return ''
}

export function descendantIds(folders: DriveFolder[], id: string) {
  const result = new Set<string>([id])
  let grew = true
  while (grew) {
    grew = false
    for (const folder of folders)
      if (folder.parentId && result.has(folder.parentId) && !result.has(folder.id)) {
        result.add(folder.id)
        grew = true
      }
  }
  return result
}

// Root-first ancestors of `id`, excluding root itself. Unknown ids return [].
export function folderPath(folders: DriveFolder[], id: string): DriveFolder[] {
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const path: DriveFolder[] = []
  const seen = new Set<string>()
  let cursor = byId.get(id)
  while (cursor && !seen.has(cursor.id)) {
    seen.add(cursor.id)
    path.unshift(cursor)
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined
  }
  return path
}

export function itemFor(drive: DriveListing, fileId: string): DriveItem {
  const item = drive.items.find((row) => row.fileId === fileId)
  if (!item) return { fileId, folderId: '', starred: false }
  const known = !item.folderId || drive.folders.some((folder) => folder.id === item.folderId)
  return known ? item : { ...item, folderId: '' }
}

// Applies one action locally. Used for the sample workspace and mirrors the
// server contract so tests can describe the expected behavior.
export function applyDriveAction(
  drive: DriveListing,
  action: DriveAction,
  newFolderId: () => string,
  fileIds?: ReadonlySet<string>,
): DriveListing {
  const folders = drive.folders.map((folder) => ({ ...folder }))
  const exists = (id: string) => !id || folders.some((folder) => folder.id === id)
  if (action.action === 'create' || action.action === 'folder') {
    const editing = action.action === 'folder' ? folders.find((f) => f.id === action.id) : undefined
    if (action.action === 'folder' && !editing) throw Error('That folder no longer exists.')
    if (!exists(action.parentId)) throw Error('The destination folder no longer exists.')
    if (editing && descendantIds(folders, editing.id).has(action.parentId))
      throw Error('A folder cannot be moved into itself.')
    if (action.action === 'create' && folders.length >= folderLimit)
      throw Error(`You can create up to ${folderLimit.toLocaleString()} folders.`)
    const depth = folderPath(folders, action.parentId).length + 1
    const below = editing
      ? Math.max(...[...descendantIds(folders, editing.id)].map((id) => folderPath(folders, id).length)) -
        folderPath(folders, editing.id).length
      : 0
    if (depth + below > folderDepthLimit)
      throw Error(`Folders can be nested up to ${folderDepthLimit} levels.`)
    const problem = folderNameError(folders, action.name, action.parentId, editing?.id)
    if (problem) throw Error(problem)
    if (editing) {
      editing.name = action.name.trim()
      editing.parentId = action.parentId
      return { folders, items: drive.items }
    }
    return {
      folders: [...folders, { id: newFolderId(), name: action.name.trim(), parentId: action.parentId }],
      items: drive.items,
    }
  }
  if (action.action === 'delete') {
    if (!folders.some((folder) => folder.id === action.id)) throw Error('That folder no longer exists.')
    if (folders.some((folder) => folder.parentId === action.id))
      throw Error('Move or delete the folders inside first.')
    const inside = drive.items.some(
      (item) => item.folderId === action.id && (!fileIds || fileIds.has(item.fileId)),
    )
    if (inside) throw Error('Move the files out of this folder first.')
    return {
      folders: folders.filter((folder) => folder.id !== action.id),
      items: drive.items.filter((item) => item.folderId !== action.id),
    }
  }
  if (fileIds && !fileIds.has(action.fileId)) throw Error('That file is no longer available.')
  if (!exists(action.folderId)) throw Error('The destination folder no longer exists.')
  const items = drive.items.filter((item) => item.fileId !== action.fileId)
  if (action.folderId || action.starred)
    items.push({ fileId: action.fileId, folderId: action.folderId, starred: action.starred })
  return { folders, items }
}

export function officeKind(name: string): OfficeKind | undefined {
  const match = name.toLowerCase().match(/\.(docx|xlsx)$/)
  return match ? (match[1] as OfficeKind) : undefined
}

// Hash routes served by the Office tab. The id is encoded for safety.
export function officeHref(kind: OfficeKind, fileId?: string) {
  return '#office/' + kind + (fileId ? '/' + encodeURIComponent(fileId) : '')
}

export interface DriveQuery {
  view: DriveView
  folderId: string
  query: string
  scope: DriveScope
  memberId: string
  sort: 'date' | 'name'
}

// Returns the folders and files to show. A search looks across every folder
// (like Drive); otherwise "drive" shows one folder and the others are flat views.
export function driveContents(files: FileEntry[], drive: DriveListing, q: DriveQuery) {
  const term = q.query.trim().toLowerCase()
  const placements = new Map(drive.items.map((item) => [item.fileId, item]))
  const folderIds = new Set(drive.folders.map((f) => f.id))
  const visible = files.filter((file) => {
    const item = placements.get(file.id)
    if (q.scope === 'mine' && file.ownerId !== q.memberId) return false
    if (q.scope === 'shared' && !file.shared) return false
    if (q.view === 'shared' && !file.shared) return false
    if (q.view === 'received' && (!file.limited || file.ownerId === q.memberId)) return false
    if (q.view === 'starred' && !item?.starred) return false
    if (term) return [file.name, file.type].some((value) => value.toLowerCase().includes(term))
    if (q.view === 'drive') return (item && folderIds.has(item.folderId) ? item.folderId : '') === q.folderId
    return true
  })
  const byName = (a: { name: string }, b: { name: string }) =>
    a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
  visible.sort(
    q.sort === 'name' && q.view !== 'recent' ? byName : (a, b) => b.createdAt.localeCompare(a.createdAt),
  )
  const folders =
    q.view !== 'drive'
      ? []
      : drive.folders
          .filter((folder) =>
            term ? folder.name.toLowerCase().includes(term) : folder.parentId === q.folderId,
          )
          .sort(byName)
  return { folders, files: q.view === 'recent' ? visible.slice(0, recentLimit) : visible }
}

// The sample workspace keeps folder metadata in memory for the page session,
// alongside the in-memory demo uploads.
const demoDrives = new Map<string, DriveListing>()

export function demoDrive(memberId: string, action?: DriveAction, fileIds?: ReadonlySet<string>) {
  const current = demoDrives.get(memberId) ?? emptyDrive()
  if (!action) return current
  const next = applyDriveAction(current, action, () => crypto.randomUUID(), fileIds)
  demoDrives.set(memberId, next)
  return next
}
