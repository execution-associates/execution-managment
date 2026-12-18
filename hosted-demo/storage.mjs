import { HttpError, readBoundedStream } from '../worker/http.ts'

// The hosted demo stores all of a visitor's data in one SQLite Durable Object.
// Keep the query surface compatible with vm/storage.mjs and the Worker routes.
export function demoDB(storage) {
  const sql = storage.sql
  function prepare(query, values = []) {
    function execute() {
      const cursor = sql.exec(query, ...values)
      const hasColumns = cursor.columnNames.length > 0
      const results = cursor.toArray()
      // rowsWritten also counts index writes. The CRM compares affected row
      // counts to 1 when claiming a session or committing a workspace revision.
      const meta = hasColumns
        ? { changes: results.length }
        : sql.exec('SELECT changes() AS changes, last_insert_rowid() AS last_row_id').one()
      return { success: true, results, meta }
    }
    return {
      bind: (...params) => prepare(query, params),
      first: async (key) => {
        const row = sql.exec(query, ...values).toArray()[0]
        return (key === undefined ? row : row?.[key]) ?? null
      },
      all: async () => execute(),
      run: async () => execute(),
      execute,
    }
  }
  return {
    prepare,
    batch: async (statements) => storage.transactionSync(() => statements.map((stmt) => stmt.execute())),
  }
}

const perFile = 1024 * 1024
const total = 8 * perFile
const tooLarge = () => new HttpError(413, 'The hosted demo supports files up to 1 MiB each.')

async function fileBytes(value) {
  if (typeof value === 'string') value = new TextEncoder().encode(value)
  if (value instanceof ReadableStream) {
    try {
      return await readBoundedStream(value, perFile)
    } catch (error) {
      if (error instanceof HttpError && error.status === 413) throw tooLarge()
      throw error
    }
  }
  if (value instanceof Blob) {
    if (value.size > perFile) throw tooLarge()
    return value.arrayBuffer()
  }
  if (value.byteLength > perFile) throw tooLarge()
  if (ArrayBuffer.isView(value))
    return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)
  if (value instanceof ArrayBuffer) return value
  throw new HttpError(400, 'Unsupported demo file data.')
}

export function demoFiles(storage) {
  const sql = storage.sql
  sql.exec(
    'CREATE TABLE IF NOT EXISTS demo_blobs (key TEXT PRIMARY KEY, bytes BLOB NOT NULL, etag TEXT NOT NULL)',
  )
  return {
    async put(key, value) {
      const bytes = await fileBytes(value)
      const etag = crypto.randomUUID()
      storage.transactionSync(() => {
        const { used } = sql
          .exec('SELECT coalesce(sum(length(bytes)),0) AS used FROM demo_blobs WHERE key <> ?', key)
          .one()
        if (used + bytes.byteLength > total)
          throw new HttpError(413, 'Demo storage is full. Remove a file to stay within 8 MiB.')
        sql.exec(
          'INSERT INTO demo_blobs (key, bytes, etag) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET bytes=excluded.bytes, etag=excluded.etag',
          key,
          bytes,
          etag,
        )
      })
      return { key, size: bytes.byteLength, etag, httpEtag: '"' + etag + '"' }
    },
    async get(key, options) {
      const row = sql.exec('SELECT bytes, etag FROM demo_blobs WHERE key=?', key).toArray()[0]
      if (!row) return null
      const { bytes, etag } = row
      const size = bytes.byteLength
      const range = options?.range
      const offset = range?.offset ?? 0
      const length = range?.length ?? size - offset
      if (
        !Number.isSafeInteger(offset) ||
        !Number.isSafeInteger(length) ||
        offset < 0 ||
        length < 0 ||
        offset > size
      )
        throw new HttpError(416, 'Invalid file range.')
      const body = new Blob([bytes]).slice(offset, offset + length).stream()
      return { key, size, body, etag, httpEtag: '"' + etag + '"' }
    },
    async delete(key) {
      sql.exec('DELETE FROM demo_blobs WHERE key=?', key)
    },
  }
}
