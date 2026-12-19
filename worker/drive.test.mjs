import { mkdtempDisposableSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Miniflare } from 'miniflare'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { openDatabase } from '../vm/storage.mjs'
import { driveRoute } from './drive'

const members = ['alice', 'bob', 'admin', 'inbox'].map((id) => ({
  id,
  email: id + '@example.org',
  role: id === 'admin' ? 'admin' : 'member',
  active: true,
  access: id === 'inbox' ? ['Inbox'] : ['Files'],
}))
const [alice, bob, admin, inbox] = members
const workspace = {
  members,
  files: [
    { id: 'private', ownerId: alice.id, shared: false },
    { id: 'shared', ownerId: bob.id, shared: true },
  ],
}
const state = { revision: 1, workspace }
const empty = { folders: [], items: [] }
const create = (name, parentId = '') => ({ action: 'create', name, parentId })
const move = (id, name, parentId = '') => ({ action: 'folder', id, name, parentId })
const file = (fileId, folderId = '', starred = true) => ({ action: 'file', fileId, folderId, starred })
const remove = (id) => ({ action: 'delete', id })

describe.each(['VM SQLite', 'Cloudflare D1'])('Personal drive on %s', (adapter) => {
  let db, directory, runtime
  beforeAll(async () => {
    if (adapter === 'VM SQLite') {
      directory = mkdtempDisposableSync(join(tmpdir(), 'drive-test-'))
      db = openDatabase(directory.path)
      return
    }
    runtime = new Miniflare({
      enableDevRegistry: false,
      telemetry: { enabled: false },
      workers: [
        {
          config: {
            name: 'drive-test',
            compatibilityDate: '2026-12-01',
            manifest: {
              mainModule: 'worker.js',
              modules: {
                'worker.js': { type: 'esm', contents: 'export default {fetch(){return new Response()}}' },
              },
            },
            env: { DB: { type: 'd1', id: 'drive-test' } },
          },
        },
      ],
    })
    db = await runtime.getD1Database('DB')
    const migrations = readdirSync('migrations')
      .filter((name) => name.endsWith('.sql'))
      .sort()
    const statements = migrations.flatMap((name) => readFileSync('migrations/' + name, 'utf8').split(';'))
    await db.batch(statements.filter((sql) => sql.trim()).map((sql) => db.prepare(sql)))
  }, 20_000)
  afterAll(async () => {
    await runtime?.dispose()
    if (directory) {
      db?.close()
      directory.remove()
    }
  })
  beforeEach(async () => {
    await db.batch([
      ...['member_drives', 'workspace_state', 'workspace_files', 'member_sessions'].map((table) =>
        db.prepare('DELETE FROM ' + table),
      ),
      db
        .prepare("INSERT INTO workspace_state VALUES (1, ?, 1, 'seed', '2026')")
        .bind(JSON.stringify(workspace)),
      db.prepare(
        "INSERT INTO workspace_files (id, owner_id, name, media_type, size, created_at) VALUES ('raw-mail', 'alice', 'mail.eml', 'message/rfc822', 20, '2026')",
      ),
      ...members.map((member) =>
        db
          .prepare("INSERT INTO member_sessions VALUES (?, ?, ?, '2026', '2099', NULL)")
          .bind(member.id + '-hash', member.id, member.email),
      ),
    ])
  })

  async function call(member, input, snapshot = state, DB = db) {
    const request = new Request(
      'https://example.org/api/drive',
      input === undefined
        ? {}
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(input),
          },
    )
    const response = await driveRoute(
      request,
      { DB },
      { member, state: snapshot, sessionHash: member.id + '-hash' },
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    return response.json()
  }

  it('lets each member independently organize shared files without editing the workspace', async () => {
    expect(await call(alice)).toEqual(empty)
    const {
      folders: [folder],
    } = await call(alice, create('  Plans  '))
    expect(folder).toMatchObject({ name: 'Plans', parentId: '' })
    const placed = await call(alice, file('shared', folder.id))
    expect(placed.items).toEqual([{ fileId: 'shared', folderId: folder.id, starred: true }])
    expect(await call(bob)).toEqual(empty)
    await expect(call(bob, file('shared', folder.id))).rejects.toMatchObject({ status: 404 })
    await expect(call(bob, remove(folder.id))).rejects.toMatchObject({ status: 404 })
    await call(bob, file('shared'))
    expect(await call(alice)).toEqual(placed)
    await expect(call(alice, remove(folder.id))).rejects.toMatchObject({ status: 409 })
    expect((await call(alice, file('shared', '', false))).items).toEqual([])
    expect(await call(alice, remove(folder.id))).toEqual(empty)
    expect((await call(bob)).items).toEqual([{ fileId: 'shared', folderId: '', starred: true }])
    expect(await db.prepare('SELECT revision, document FROM workspace_state').first()).toEqual({
      revision: 1,
      document: JSON.stringify(workspace),
    })
  })

  it('disallows cycles, deletion with children, duplicate siblings and invalid names', async () => {
    const root = (await call(alice, create('A'))).folders[0].id
    const child = (await call(alice, create('A', root))).folders[1].id
    const tree = await call(alice, create('C', child))
    const leaf = tree.folders[2].id
    await expect(call(alice, move(root, 'B', leaf))).rejects.toMatchObject({ status: 400 })
    await expect(call(alice, move(leaf, 'C', leaf))).rejects.toMatchObject({ status: 400 })
    await expect(call(alice, remove(root))).rejects.toMatchObject({ status: 409 })
    await expect(call(alice, create('a'))).rejects.toMatchObject({ status: 409 })
    await expect(call(alice, move(child, 'A'))).rejects.toMatchObject({ status: 409 })
    for (const name of ['..', '  ', 'x/y', 'a\\b', 'x\u0000y', 'x'.repeat(101)])
      await expect(call(alice, create(name))).rejects.toMatchObject({ status: 400 })
    expect(await call(alice)).toEqual(tree)
    await call(alice, move(child, 'New'))
    expect((await call(alice, remove(root))).folders).toEqual([
      { id: child, name: 'New', parentId: '' },
      { id: leaf, name: 'C', parentId: child },
    ])
  })

  it('keeps private files, mail originals and inaccessible sections out of the drive', async () => {
    await expect(call(inbox)).rejects.toMatchObject({ status: 403 })
    await expect(call(inbox, create('Test'))).rejects.toMatchObject({ status: 403 })
    await expect(call(alice, file('raw-mail'))).rejects.toMatchObject({ status: 404 })
    for (const member of [bob, admin])
      await expect(call(member, file('private'))).rejects.toMatchObject({ status: 404 })
    const starred = await call(alice, file('private'))
    expect(starred.items).toEqual([{ fileId: 'private', folderId: '', starred: true }])
    await expect(call(alice, file('private', '', 'false'))).rejects.toMatchObject({ status: 400 })
    await expect(call(alice, { action: 'file', fileId: 'private', starred: false })).rejects.toMatchObject({
      status: 400,
    })
    expect(await call(alice)).toEqual(starred)
  })

  it('rejects stale sessions and prunes labels for files that are no longer shared', async () => {
    const folder = (await call(alice, create('A'))).folders[0]
    await call(alice, file('shared', folder.id))
    const fresh = {
      revision: 2,
      workspace: { ...workspace, files: workspace.files.map((f) => ({ ...f, shared: false })) },
    }
    await db
      .prepare('UPDATE workspace_state SET revision=2, document=?')
      .bind(JSON.stringify(fresh.workspace))
      .run()
    await expect(call(alice)).rejects.toMatchObject({ status: 409 })
    await expect(call(alice, file('shared'))).rejects.toMatchObject({ status: 409 })
    expect(await call(alice, undefined, fresh)).toEqual({ folders: [folder], items: [] })
    await expect(call(alice, file('shared'), fresh)).rejects.toMatchObject({ status: 404 })
    expect(await call(alice, remove(folder.id), fresh)).toEqual(empty)
    await db.prepare("UPDATE member_sessions SET revoked_at='2026'").run()
    await expect(call(alice, undefined, fresh)).rejects.toMatchObject({ status: 401 })
    await expect(call(alice, create('X'), fresh)).rejects.toMatchObject({ status: 401 })
  })

  // Pause after reading the layout to simulate a second request racing the write.
  function afterRead(otherRequest) {
    return {
      prepare(sql) {
        const statement = db.prepare(sql)
        if (!sql.startsWith('SELECT')) return statement
        return {
          bind: (...values) => ({
            async first() {
              const row = await statement.bind(...values).first()
              await otherRequest()
              return row
            },
          }),
        }
      },
    }
  }
  it('never orphans a child added while its parent is being deleted', async () => {
    const parent = (await call(alice, create('A'))).folders[0].id
    const race = afterRead(() => call(alice, create('B', parent)))
    await expect(call(alice, remove(parent), state, race)).rejects.toMatchObject({ status: 409 })
    expect((await call(alice)).folders.map((f) => f.name)).toEqual(['A', 'B'])
  })
  it('rejects even a first write if access changes during the save', async () => {
    const race = afterRead(() => db.prepare('UPDATE workspace_state SET revision=2').run())
    await expect(call(alice, file('shared'), state, race)).rejects.toMatchObject({ status: 409 })
    expect(await db.prepare('SELECT * FROM member_drives').first()).toBeNull()
  })
})
