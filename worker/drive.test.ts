import { describe, expect, it } from 'vitest'
import {
  applyDriveAction,
  demoDrive,
  driveContents,
  emptyDrive,
  folderNameError,
  folderPath,
  itemFor,
  officeHref,
  officeKind,
  parseDrive,
  type DriveListing,
  type DriveQuery,
} from '../src/drive'
import type { FileEntry } from '../src/model'

let counter = 0
const nextId = () => 'f' + ++counter

function file(id: string, name: string, extra: Partial<FileEntry> = {}): FileEntry {
  return {
    id,
    name,
    size: 10,
    type: 'text/plain',
    ownerId: 'me',
    shared: false,
    createdAt: '2026-12-0' + (Number(id.replace(/\D/g, '')) % 9 || 1) + 'T00:00:00Z',
    ...extra,
  }
}

function tree(): DriveListing {
  counter = 0
  let drive = emptyDrive()
  drive = applyDriveAction(drive, { action: 'create', name: 'Clients', parentId: '' }, nextId) // f1
  drive = applyDriveAction(drive, { action: 'create', name: 'Acme', parentId: 'f1' }, nextId) // f2
  drive = applyDriveAction(drive, { action: 'create', name: 'Archive', parentId: '' }, nextId) // f3
  return drive
}

const query = (patch: Partial<DriveQuery> = {}): DriveQuery => ({
  view: 'drive',
  folderId: '',
  query: '',
  scope: 'all',
  memberId: 'me',
  sort: 'date',
  ...patch,
})

describe('drive folders', () => {
  it('creates, renames and moves folders with breadcrumbs', () => {
    let drive = tree()
    expect(folderPath(drive.folders, 'f2').map((f) => f.name)).toEqual(['Clients', 'Acme'])
    drive = applyDriveAction(drive, { action: 'folder', id: 'f2', name: ' Acme Co ', parentId: 'f3' }, nextId)
    expect(folderPath(drive.folders, 'f2').map((f) => f.name)).toEqual(['Archive', 'Acme Co'])
    expect(folderPath(drive.folders, '')).toEqual([])
  })

  it('rejects invalid names, duplicates, cycles and missing parents', () => {
    const drive = tree()
    expect(folderNameError(drive.folders, '  ', '')).toMatch(/Enter/)
    expect(folderNameError(drive.folders, 'a/b', '')).toMatch(/slashes/)
    expect(folderNameError(drive.folders, 'x'.repeat(101), '')).toMatch(/100/)
    expect(folderNameError(drive.folders, 'clients', '')).toMatch(/already exists/)
    expect(folderNameError(drive.folders, 'Clients', '', 'f1')).toBe('')
    expect(folderNameError(drive.folders, 'Clients', 'f3')).toBe('')
    expect(() =>
      applyDriveAction(drive, { action: 'folder', id: 'f1', name: 'Clients', parentId: 'f2' }, nextId),
    ).toThrow(/into itself/)
    expect(() =>
      applyDriveAction(drive, { action: 'create', name: 'New', parentId: 'missing' }, nextId),
    ).toThrow(/no longer exists/)
  })

  it('deletes only empty folders and ignores files the member can no longer access', () => {
    let drive = tree()
    expect(() => applyDriveAction(drive, { action: 'delete', id: 'f1' }, nextId)).toThrow(/folders inside/)
    drive = applyDriveAction(drive, { action: 'file', fileId: 'a', folderId: 'f3', starred: false }, nextId)
    expect(() => applyDriveAction(drive, { action: 'delete', id: 'f3' }, nextId, new Set(['a']))).toThrow(
      /files out/,
    )
    const cleaned = applyDriveAction(drive, { action: 'delete', id: 'f3' }, nextId, new Set(['b']))
    expect(cleaned.folders.map((f) => f.id)).toEqual(['f1', 'f2'])
    expect(cleaned.items).toEqual([])
  })

  it('stores placement and stars and drops empty root records', () => {
    let drive = tree()
    drive = applyDriveAction(drive, { action: 'file', fileId: 'a', folderId: 'f2', starred: true }, nextId)
    expect(itemFor(drive, 'a')).toEqual({ fileId: 'a', folderId: 'f2', starred: true })
    drive = applyDriveAction(drive, { action: 'file', fileId: 'a', folderId: '', starred: false }, nextId)
    expect(drive.items).toEqual([])
    expect(itemFor(drive, 'a')).toEqual({ fileId: 'a', folderId: '', starred: false })
    expect(() =>
      applyDriveAction(
        drive,
        { action: 'file', fileId: 'x', folderId: '', starred: true },
        nextId,
        new Set(),
      ),
    ).toThrow(/no longer available/)
  })
})

describe('drive listing parser', () => {
  it('normalizes malformed responses, unknown parents and cycles', () => {
    const drive = parseDrive({
      folders: [
        { id: 'a', name: 'A', parentId: 'b' },
        { id: 'b', name: 'B', parentId: 'a' },
        { id: 'c', name: '', parentId: 'gone' },
        { id: 'c', name: 'dup', parentId: '' },
        { name: 'no id' },
      ],
      items: [
        { fileId: 'x', folderId: 'gone', starred: 'yes' },
        { fileId: 'y', folderId: 'a', starred: true },
        { fileId: 'y', folderId: '', starred: false },
      ],
    })
    expect(drive.folders.map((f) => f.id)).toEqual(['a', 'b', 'c'])
    expect(drive.folders.find((f) => f.id === 'c')).toEqual({
      id: 'c',
      name: 'Untitled folder',
      parentId: '',
    })
    expect(drive.folders.some((f) => f.parentId === '')).toBe(true)
    expect(folderPath(drive.folders, 'a').length).toBeLessThanOrEqual(2)
    expect(drive.items).toEqual([
      { fileId: 'x', folderId: '', starred: false },
      { fileId: 'y', folderId: 'a', starred: true },
    ])
    expect(parseDrive(null)).toEqual(emptyDrive())
  })
})

describe('drive contents', () => {
  const files = [
    file('1', 'Budget.xlsx'),
    file('2', 'proposal.docx', { shared: true, ownerId: 'other' }),
    file('3', 'notes.txt'),
  ]
  const drive: DriveListing = {
    folders: [{ id: 'f1', name: 'Clients', parentId: '' }],
    items: [
      { fileId: '2', folderId: 'f1', starred: true },
      { fileId: '3', folderId: 'missing', starred: false },
    ],
  }

  it('shows one folder at a time and treats unknown folders as root', () => {
    const root = driveContents(files, drive, query())
    expect(root.folders.map((f) => f.name)).toEqual(['Clients'])
    expect(root.files.map((f) => f.id).sort()).toEqual(['1', '3'])
    expect(driveContents(files, drive, query({ folderId: 'f1' })).files.map((f) => f.id)).toEqual(['2'])
  })

  it('searches across folders and keeps visibility filters', () => {
    expect(driveContents(files, drive, query({ query: 'PROPOSAL' })).files.map((f) => f.id)).toEqual(['2'])
    expect(driveContents(files, drive, query({ query: 'cli' })).folders.map((f) => f.id)).toEqual(['f1'])
    expect(driveContents(files, drive, query({ query: 'docx', scope: 'mine' })).files).toEqual([])
    expect(driveContents(files, drive, query({ query: 'nobody-matches' }))).toEqual({
      folders: [],
      files: [],
    })
  })

  it('lists recent, starred and shared views without folders', () => {
    const recent = driveContents(files, drive, query({ view: 'recent', sort: 'name' }))
    expect(recent.folders).toEqual([])
    expect(recent.files.map((f) => f.id)).toEqual(['3', '2', '1'])
    expect(driveContents(files, drive, query({ view: 'starred' })).files.map((f) => f.id)).toEqual(['2'])
    expect(driveContents(files, drive, query({ view: 'shared' })).files.map((f) => f.id)).toEqual(['2'])
    expect(driveContents(files, drive, query({ sort: 'name' })).files.map((f) => f.name)).toEqual([
      'Budget.xlsx',
      'notes.txt',
    ])
  })
})

describe('office links and sample workspace', () => {
  it('builds editor routes for new and existing documents', () => {
    expect(officeKind('Plan.DOCX')).toBe('docx')
    expect(officeKind('Budget.xlsx')).toBe('xlsx')
    expect(officeKind('notes.txt')).toBeUndefined()
    expect(officeHref('docx')).toBe('#office/docx')
    expect(officeHref('xlsx', 'a/b')).toBe('#office/xlsx/a%2Fb')
  })

  it('keeps sample folders per member for the page session', () => {
    const created = demoDrive('demo-a', { action: 'create', name: 'Mine', parentId: '' })
    expect(created.folders.map((f) => f.name)).toEqual(['Mine'])
    expect(demoDrive('demo-a')).toBe(created)
    expect(demoDrive('demo-b')).toEqual(emptyDrive())
  })
})
