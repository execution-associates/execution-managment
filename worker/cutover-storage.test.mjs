import { createHash } from 'node:crypto'
import {
  copyFileSync,
  createReadStream,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  prepareSource,
  restore,
  transfer,
  verifyDatabase,
  verifyReferences,
} from '../scripts/cutover-storage.mjs'

const names = readdirSync('migrations')
  .filter((name) => name.endsWith('.sql'))
  .sort()
const sql = (name) => readFileSync(join('migrations', name), 'utf8')
let dir, db, target
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cutover-test-'))
  const dump = join(dir, 'source.sql')
  const path = join(dir, 'source.sqlite')
  writeFileSync(
    dump,
    `BEGIN;
    CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY, name TEXT UNIQUE, applied_at TEXT);
    ${names
      .slice(0, names.indexOf('0033_drive_storage.sql'))
      .map((name) => `${sql(name)}\nINSERT INTO d1_migrations(name) VALUES('${name}');`)
      .join('\n')}
    INSERT INTO workspace_state VALUES(1,'{"files":[{"id":"doc","shared":true}]}',2,'synthetic','now');
    INSERT INTO workspace_files(id, owner_id, name, media_type, size, created_at) VALUES('doc','owner','a','text/plain',3,'now');
    COMMIT;`,
  )
  restore(dump, path)
  db = new DatabaseSync(path)
})
afterEach(() => {
  db?.close()
  target?.close()
  target = undefined
  rmSync(dir, { force: true, recursive: true })
})

it.each([false, true])(
  'compares every migrated row and both ledgers (0033 already applied: %s)',
  (applied) => {
    const drive = '0033_drive_storage.sql'
    if (applied) db.exec(`${sql(drive)}\nINSERT INTO d1_migrations(name) VALUES('${drive}');`)
    db.exec(`VACUUM INTO '${join(dir, 'clone.sqlite').replaceAll("'", "''")}'`)
    target = new DatabaseSync(join(dir, 'clone.sqlite'))
    if (!applied) target.exec(sql(drive))
    for (const pending of names.slice(names.indexOf(drive) + 1)) target.exec(sql(pending))
    target.exec('BEGIN; CREATE TABLE __alchemy_migrations(id INTEGER PRIMARY KEY, name TEXT, hash TEXT)')
    for (const name of names)
      target
        .prepare('INSERT INTO __alchemy_migrations(name,hash) VALUES (?,?)')
        .run(name, createHash('sha256').update(sql(name)).digest('hex'))
    target.exec('COMMIT')
    prepareSource(db)
    expect(db.prepare('SELECT drive_shared FROM workspace_files').get().drive_shared).toBe(1)
    expect(JSON.parse(db.prepare('SELECT document FROM workspace_state').get().document).files).toEqual([])
    verifyDatabase(db, target)
    target.exec("UPDATE workspace_files SET name='b'")
    expect(() => verifyDatabase(db, target)).toThrow('rows differ')
    target.exec("UPDATE __alchemy_migrations SET hash='wrong' WHERE id=1")
    expect(() => verifyDatabase(db, target)).toThrow('history mismatch')
  },
)

it('refuses holes in Wrangler history', () => {
  db.exec('DELETE FROM d1_migrations WHERE id=2')
  expect(() => prepareSource(db)).toThrow('Wrangler history')
})

it('checks the original key and pinned ETag of adopted objects even when the size matches', () => {
  prepareSource(db)
  db.exec(`INSERT INTO file_sources VALUES ('doc','original/+%','pinned','{}')`)
  const inventory = new Map([['original/+%', { size: 3, etag: 'pinned' }]])
  verifyReferences(db, inventory)
  inventory.get('original/+%').etag = 'changed'
  expect(() => verifyReferences(db, inventory)).toThrow('changed referenced object')
})

it('copies all keys including unreferenced files, refuses populated targets and catches same-size corruption', async () => {
  prepareSource(db)
  const keys = ['workspace/doc', 'raw mail/å+%.eml', 'empty/', 'other//prefix']
  function files(prefix) {
    const path = (key) => join(dir, `${prefix}-${keys.indexOf(key)}`)
    return {
      path,
      *list() {
        for (const key of keys) {
          const info = statSync(path(key), { throwIfNoEntry: false })
          if (info) yield { key, size: info.size }
        }
      },
      read: (key) => createReadStream(path(key)),
      copy: ({ key }) => copyFileSync(source.path(key), path(key)),
    }
  }
  const source = files('source'),
    destination = files('target')
  for (const key of keys) writeFileSync(source.path(key), key.endsWith('/') ? '' : 'abc')
  const objects = new Map([...source.list()].map((item) => [item.key, item]))
  expect(() => verifyReferences(db, new Map())).toThrow('Missing')
  const copied = await transfer(source, destination, objects, true)
  verifyReferences(db, copied)
  expect([...copied.keys()]).toEqual(keys)
  writeFileSync(destination.path(keys[1]), 'xyz')
  await expect(transfer(source, destination, objects, true)).rejects.toThrow('must be empty')
  await expect(transfer(source, destination, objects, false)).rejects.toThrow('content mismatch')
})
