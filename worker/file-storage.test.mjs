import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { mkdtempDisposableSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { localFiles, openDatabase } from '../vm/storage.mjs'
import { emptyWorkspace } from '../src/model'
import { requireWorkspace } from './platform'
import { run } from './effects'
import * as uploads from './file-uploads'
import * as adoption from './file-adopt'
import * as files from './files'
import * as catalog from './file-catalog'
import * as layouts from './drive'
import { usedBytes } from './storage-quota'

const execute = (operation) => (...args) => run(operation(...args))
const uploadRoute = execute(uploads.uploadRoute)
const pruneUploads = execute(uploads.pruneUploads)
const adoptFiles = execute(adoption.adoptFiles)
const downloadFile = execute(files.downloadFile)
const deleteFile = execute(files.deleteFile)
const pruneFiles = execute(files.pruneFiles)
const listFiles = execute(catalog.listFiles)
const driveRoute = execute(layouts.driveRoute)

const alice = {
  id: 'alice',
  email: 'alice@example.com',
  name: 'Alice',
  role: 'member',
  access: ['Files'],
  active: true,
  quotaGB: 200,
}
const admin = { ...alice, id: 'administrator', email: 'admin@example.com', role: 'admin' }
let dir, env
beforeEach(async () => {
  dir = mkdtempDisposableSync(join(tmpdir(), 'drive-storage-'))
  env = { DB: openDatabase(dir.path), FILES: localFiles(dir.path), FILE_ADOPTION_PREFIX: 'f/' }
  await env.DB.prepare("INSERT INTO workspace_state VALUES(1,?,0,'','')")
    .bind(JSON.stringify({ ...emptyWorkspace(), members: [alice, admin] }))
    .run()
  for (const m of [alice, admin])
    await env.DB.prepare("INSERT INTO member_sessions VALUES(?,?,?,'','2099',NULL)")
      .bind(m.id, m.id, m.email)
      .run()
})
afterEach(() => {
  env.DB.close()
  dir.remove()
})
const auth = async (member = alice) => ({
  member,
  state: await requireWorkspace(env),
  sessionHash: member.id,
})
const req = (path, body, method = body ? 'POST' : 'GET') =>
  new Request('https://crm.example/api/' + path, {
    method,
    ...(body instanceof Uint8Array
      ? { headers: { 'Content-Length': String(body.length) }, body }
      : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
const upload = async (path = '', body, method, who) =>
  (await uploadRoute(req('files/uploads' + path, body, method), env, await auth(who))).json()
const adopt = async (body, who = admin) =>
  (
    await adoptFiles(
      req('files/adopt', { ownerId: alice.id, space: 'private', dryRun: false, ...body }),
      env,
      await auth(who),
    )
  ).json()
const drive = async (body) => (await driveRoute(req('drive?space=recovery', body), env, await auth())).json()
const file = {
  key: 'f/123',
  size: 5,
  name: 'test.mp4',
  type: 'video/mp4',
  createdAt: '2026-01-01T00:00:00Z',
  folder: ['Media', '2026'],
}
const put = () => env.FILES.put(file.key, new TextEncoder().encode('hello'))
const input = { size: 8 * 1024 ** 2 + 3, name: 'movie.mp4', type: 'video/mp4', shared: false }
it('resumes an ordered multipart upload across VM restarts, rejects another user and tolerates retries', async () => {
  const u = await upload('', input)
  const path = '/' + u.id
  expect(await usedBytes(env, alice.id)).toBe(input.size)
  await expect(upload(path, undefined, 'GET', admin)).rejects.toMatchObject({ status: 404 })
  await expect(upload(path + '/complete', {})).rejects.toMatchObject({ status: 409 })
  await expect(upload(path + '/1', new Uint8Array(2), 'PUT')).rejects.toMatchObject({ status: 400 })
  const first = new Uint8Array(u.partSize).fill(1)
  await upload(path + '/1', first, 'PUT')
  env.FILES = localFiles(dir.path)
  expect((await upload(path)).nextPart).toBe(2)
  expect((await upload(path + '/1', first, 'PUT')).nextPart).toBe(2)
  await upload(path + '/2', new Uint8Array([2, 3, 4]), 'PUT')
  const stale = await auth()
  await env.DB.prepare('UPDATE workspace_state SET revision=revision+1').run()
  await expect(uploadRoute(req('files/uploads' + path + '/complete', {}), env, stale)).rejects.toMatchObject({
    status: 409,
  })
  expect((await upload(path + '/complete', {})).complete).toBe(true)
  expect((await upload(path + '/complete', {})).complete).toBe(true)
  await expect(upload(path, undefined, 'DELETE')).rejects.toMatchObject({ status: 409 })
  const response = await downloadFile(
    new Request('https://crm.example/', { headers: { range: 'bytes=-4' } }),
    env,
    await auth(),
    u.id,
  )
  expect(response.status).toBe(206)
  expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([1, 2, 3, 4])
  expect(await usedBytes(env, alice.id)).toBe(input.size)
  expect((await requireWorkspace(env)).workspace.files).toHaveLength(1)
})
it('releases a failed resume lease and publishes metadata only to the owner after completion', async () => {
  const { id } = await upload('', { ...input, size: 3 })
  const path = '/' + id
  const part = () => upload(path + '/1', new Uint8Array([1, 2, 3]), 'PUT')
  vi.spyOn(env.FILES, 'resumeMultipartUpload').mockImplementationOnce(() => {
    throw new Error('Storage unavailable')
  })
  await expect(part()).rejects.toThrow('Storage unavailable')
  expect((await part()).nextPart).toBe(2)
  const lookup = async (member) => listFiles(env, await auth(member), req('files?id=' + id))
  await expect(lookup(alice)).rejects.toMatchObject({ status: 404 })
  await upload(path + '/complete', {})
  expect(await (await lookup(alice)).json()).toMatchObject({
    file: { id, ownerId: alice.id, name: input.name, type: input.type, size: 3, shared: false },
  })
  await expect(lookup(admin)).rejects.toMatchObject({ status: 404 })
})

it('charges pending bytes to quota, permits cancellation and cleans abandoned uploads', async () => {
  const a = await upload('', { ...input, size: 150 * 1024 ** 3 })
  await expect(upload('', { ...input, size: 80 * 1024 ** 3 })).rejects.toMatchObject({ status: 409 })
  await upload('/' + a.id, undefined, 'DELETE')
  const b = await upload('', input)
  await upload('/' + b.id + '/1', new Uint8Array(b.partSize), 'PUT')
  await env.DB.prepare('UPDATE file_uploads SET expires=0').run()
  await pruneUploads(env)
  expect(await usedBytes(env, alice.id)).toBe(0)
  expect(readdirSync(join(dir.path, 'blobs'))).toEqual([])
})
it('adopts without copying, retains private access and pins source identity across trash, restore and purge', async () => {
  await put()
  const putSpy = vi.spyOn(env.FILES, 'put'),
    deleteSpy = vi.spyOn(env.FILES, 'delete')
  const input = { files: [file], folders: [['Empty']] }
  expect(await adopt({ ...input, dryRun: true })).toMatchObject({ created: 1, foldersCreated: 3 })
  expect(await usedBytes(env, alice.id)).toBe(0)
  const {
    files: [{ id }],
  } = await adopt(input)
  expect(await adopt(input)).toMatchObject({ created: 0, skipped: 1, foldersCreated: 0 })
  const metadata = await (await driveRoute(req('drive'), env, await auth())).json()
  expect(metadata.items[0].folderId).toBe(metadata.folders.find((f) => f.name === '2026').id)
  const read = async (who) => downloadFile(req('files'), env, await auth(who), id)
  await expect(read(admin)).rejects.toMatchObject({ status: 404 })
  expect(await (await read()).text()).toBe('hello')
  expect(putSpy).not.toHaveBeenCalled()
  await deleteFile(env, await auth(), id)
  const receipt = (await drive()).items[0]
  await drive({ action: 'restore', id: receipt.id })
  expect(await (await read()).text()).toBe('hello')
  const context = await auth()
  await deleteFile(env, context, id, req('files?expectedRevision=' + context.state.revision))
  await drive({ action: 'purge', id: (await drive()).items[0].id })
  await pruneFiles(env)
  expect(deleteSpy).not.toHaveBeenCalled()
  expect(await env.FILES.head(file.key)).toMatchObject({ size: 5 })
  expect((await adopt(input)).skipped).toBe(1)
  expect(await usedBytes(env, alice.id)).toBe(0)
})
it('refuses unsafe keys, unauthorized adoption, conflicting replays, bad metadata and changed objects', async () => {
  await put()
  await expect(adopt({ files: [file] }, alice)).rejects.toMatchObject({ status: 403 })
  for (const patch of [
    { key: 'workspace/private' },
    { key: 'f/../other' },
    { folder: ['..'] },
    { size: 6 },
    { key: 'f/missing' },
  ])
    await expect(adopt({ files: [{ ...file, ...patch }] })).rejects.toThrow()
  const {
    files: [{ id }],
  } = await adopt({ files: [file] })
  await expect(adopt({ files: [file], space: 'team' })).rejects.toMatchObject({ status: 409 })
  await env.FILES.put(file.key, new TextEncoder().encode('other'))
  await expect(downloadFile(req('files'), env, await auth(), id)).rejects.toMatchObject({ status: 409 })
  env.FILE_ADOPTION_PREFIX = ''
  await expect(adopt({ files: [file] })).rejects.toMatchObject({ status: 403 })
})
it('pages 3,649 synthetic files including 489 large ones in 1,943 folders without growing the core document', async () => {
  const largest = 14200000000,
    small = Math.floor(3500000000 / 3160),
    other = Math.floor((161500000000 - largest) / 488)
  const data = Array.from({ length: 3649 }, (_, i) => ({
    ...file,
    name: 'Media ' + i + '.mp4',
    key: 'f/' + i,
    folder: ['Folder ' + (i % 1943)],
    size: i === 0 ? largest : i < 489 ? other : small,
  }))
  env.FILES = { head: async (key) => ({ size: data[Number(key.slice(2))].size, etag: 'fixture' }) }
  for (let i = 0; i < data.length; i += 32) await adopt({ files: data.slice(i, i + 32) })
  expect((await requireWorkspace(env)).workspace.files).toHaveLength(100)
  expect((await env.DB.prepare('SELECT length(document) AS n FROM workspace_state').first()).n).toBeLessThan(
    5000,
  )
  expect((await (await driveRoute(req('drive'), env, await auth())).json()).folders).toHaveLength(1943)
  const ids = new Set()
  let more = ''
  do {
    const page = await (await listFiles(env, await auth(), req('files?before=' + more))).json()
    expect(page.files.length).toBeLessThanOrEqual(250)
    for (const f of page.files) ids.add(f.id)
    more = page.more
  } while (more)
  expect(ids.size).toBe(3649)
  expect(await usedBytes(env, alice.id)).toBe(data.reduce((n, f) => n + f.size, 0))
  expect((await (await listFiles(env, await auth(admin), req('files'))).json()).files).toEqual([])
}, 30000)

it('preserves old private and shared rows and excludes inbox originals and expense receipts', () => {
  const db = new DatabaseSync(':memory:')
  try {
    for (const name of readdirSync('migrations')
      .filter((n) => n.endsWith('.sql') && n < '0033')
      .sort())
      db.exec(readFileSync('migrations/' + name, 'utf8'))
    const files = [
      { id: 'private', shared: false },
      { id: 'shared', shared: true },
    ]
    db.prepare("INSERT INTO workspace_state VALUES(1,?,4,'','')").run(
      JSON.stringify({ files, projects: [{ id: 'keep' }] }),
    )
    for (const id of ['private', 'shared', 'receipt', 'mail'])
      db.prepare(
        "INSERT INTO workspace_files(id,owner_id,name,size,media_type,created_at) VALUES (?,'owner','filename',42,'text/plain','2026')",
      ).run(id)
    db.exec(readFileSync('migrations/0033_drive_storage.sql', 'utf8'))
    expect(
      db
        .prepare('SELECT id,drive_shared FROM workspace_files WHERE drive_shared IS NOT NULL ORDER BY id')
        .all(),
    ).toEqual([
      { id: 'private', drive_shared: 0 },
      { id: 'shared', drive_shared: 1 },
    ])
    expect(JSON.parse(db.prepare('SELECT document FROM workspace_state').get().document)).toEqual({
      files: [],
      projects: [{ id: 'keep' }],
    })
  } finally {
    db.close()
  }
})

it('gates storage namespaces, validates the entire batch and never trusts owner or sharing changes on replay', async () => {
  await put()
  const spy = vi.spyOn(env.FILES, 'head')
  for (const prefix of ['finance/', 'workspace/', 'social/']) {
    env.FILE_ADOPTION_PREFIX = prefix
    await expect(adopt({ files: [{ ...file, key: prefix + '123' }] })).rejects.toMatchObject({ status: 403 })
  }
  expect(spy).not.toHaveBeenCalled()
  env.FILE_ADOPTION_PREFIX = 'f/'
  await expect(adopt({ files: [file, { ...file, key: 'f/missing' }] })).rejects.toMatchObject({ status: 409 })
  expect(await usedBytes(env, alice.id)).toBe(0)
  expect(await env.DB.prepare('SELECT 1 FROM member_drives').first()).toBeNull()
  const {
    files: [{ id }],
  } = await adopt({ files: [file], space: 'team' })
  const other = await auth(admin)
  expect(await (await downloadFile(req('files'), env, other, id)).text()).toBe('hello')
  const team = await (await driveRoute(req('drive?space=team'), env, other)).json()
  expect(team.items[0].fileId).toEqual(id)
  await expect(adopt({ files: [file], ownerId: admin.id, space: 'team' })).rejects.toMatchObject({
    status: 409,
  })
})

it('refuses adoption above owner quota even when file data already exists', async () => {
  const big = { ...file, size: 201 * 1024 ** 3 }
  env.FILES = { head: async () => ({ size: big.size, etag: 'fixture' }) }
  await expect(adopt({ files: [big] })).rejects.toMatchObject({ status: 413 })
  expect(await usedBytes(env, alice.id)).toBe(0)
})
