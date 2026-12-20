import { DatabaseSync } from 'node:sqlite'
import { createReadStream, createWriteStream, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { open, rename, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

// Keep the Worker query interface small. A batch is one synchronous SQLite transaction.
export function openDatabase(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(directory, 'workspace.sqlite'))
  db.exec(
    'PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS applied_migrations (name TEXT PRIMARY KEY)',
  )
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  for (const name of readdirSync('migrations')
    .filter((s) => s.endsWith('.sql'))
    .sort()) {
    transaction(() => {
      if (db.prepare('SELECT 1 FROM applied_migrations WHERE name=?').get(name)) return
      db.exec(readFileSync(join('migrations', name), 'utf8'))
      db.prepare('INSERT INTO applied_migrations VALUES (?)').run(name)
    })
  }
  function prepare(sql, args = []) {
    const statement = db.prepare(sql)
    const execute = () => {
      if (statement.columns().length) {
        const results = statement.all(...args)
        return { success: true, results, meta: { changes: results.length } }
      }
      const { changes, lastInsertRowid } = statement.run(...args)
      return { success: true, results: [], meta: { changes, last_row_id: lastInsertRowid } }
    }
    return {
      bind: (...params) => prepare(sql, params),
      first: async (key) => {
        const row = statement.get(...args)
        return (key === undefined ? row : row?.[key]) ?? null
      },
      run: async () => execute(),
      all: async () => execute(),
      execute,
    }
  }
  return {
    prepare,
    // Better Auth's Kysely adapter detects D1 by its prepare/batch/exec interface.
    async exec(sql) {
      const started = performance.now()
      db.exec(sql)
      return { count: Number(db.prepare('SELECT changes() AS n').get().n), duration: performance.now() - started }
    },
    batch: async (statements) => transaction(() => statements.map((stmt) => stmt.execute())),
    close: () => db.close(),
  }
}
export function localFiles(directory) {
  const root = join(directory, 'blobs')
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const path = (key) => join(root, createHash('sha256').update(key).digest('hex'))
  const metadata = (info) => {
    const etag = info.size + '-' + info.mtimeMs + '-' + info.ino
    return { size: info.size, etag, httpEtag: '"' + etag + '"' }
  }
  function multipart(key, uploadId) {
    // A single private staging file. Retrying a part overwrites only its own range.
    const target = path(key)
    const stage = target + '.upload-' + createHash('sha256').update(uploadId).digest('hex')
    const partSize = Number(uploadId.split('.')[0])
    return {
      key,
      uploadId,
      async uploadPart(partNumber, body) {
        const start = (partNumber - 1) * partSize
        const stream = createWriteStream(stage, { flags: 'r+', start })
        await pipeline(body, stream)
        return { partNumber, etag: String(stream.bytesWritten) }
      },
      async complete(parts) {
        const info = await stat(stage)
        if (
          !parts.length ||
          parts.some(
            (p, i) => p.partNumber !== i + 1 || (i < parts.length - 1 && Number(p.etag) !== partSize),
          ) ||
          info.size !== (parts.length - 1) * partSize + Number(parts.at(-1).etag)
        )
          throw Error('Incomplete multipart upload')
        await rename(stage, target)
        return metadata(info)
      },
      async abort() {
        await unlink(stage).catch((e) => {
          if (e.code !== 'ENOENT') throw e
        })
      },
      stage,
    }
  }
  return {
    async head(key) {
      const info = await stat(path(key)).catch((e) => {
        if (e.code !== 'ENOENT') throw e
      })
      return info ? metadata(info) : null
    },
    async createMultipartUpload(key, options) {
      const size = Number(options.customMetadata.partSize)
      const session = multipart(key, size + '.' + randomUUID())
      const handle = await open(session.stage, 'wx', 0o600)
      await handle.close()
      return session
    },
    resumeMultipartUpload: multipart,
    async put(key, value) {
      const target = path(key),
        tmp = target + '.' + randomUUID()
      try {
        const input =
          value instanceof ReadableStream
            ? value
            : value instanceof Blob
              ? value.stream()
              : Readable.from([Buffer.from(value)])
        await pipeline(input, createWriteStream(tmp, { flags: 'wx', mode: 0o600 }))
        await rename(tmp, target)
      } catch (error) {
        await unlink(tmp).catch(() => {})
        throw error
      }
    },
    async get(key, options) {
      const file = path(key)
      const info = await stat(file).catch((e) => {
        if (e.code === 'ENOENT') return null
        throw e
      })
      if (!info) return null
      const range = options?.range
      const stream = createReadStream(
        file,
        range ? { start: range.offset, end: range.offset + range.length - 1 } : {},
      )
      const body = Readable.toWeb(stream, {
        strategy: { highWaterMark: 256 * 1024, size: (chunk) => chunk.byteLength },
      })
      return {
        body,
        arrayBuffer: () => new Response(body).arrayBuffer(),
        ...metadata(info),
      }
    },
    async delete(key) {
      await unlink(path(key)).catch((e) => {
        if (e.code !== 'ENOENT') throw e
      })
    },
  }
}
