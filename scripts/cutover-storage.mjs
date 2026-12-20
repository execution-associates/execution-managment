import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const root = fileURLToPath(new URL('../', import.meta.url))
const migrations = readdirSync(join(root, 'migrations'))
  .filter((name) => name.endsWith('.sql'))
  .sort()
const sql = (name) => readFileSync(join(root, 'migrations', name), 'utf8')
const drive = migrations.indexOf('0033_drive_storage.sql')
class Refusal extends Error {}
function requireSafe(ok, reason) {
  if (!ok) throw new Refusal(reason)
}

export function restore(dump, path) {
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: false })
  try {
    db.exec(readFileSync(dump, 'utf8'))
    requireSafe(
      db.prepare('PRAGMA integrity_check').get().integrity_check === 'ok' &&
        !db.prepare('PRAGMA foreign_key_check').get(),
      'Invalid SQLite export or dangling foreign keys',
    )
  } finally {
    db.close()
  }
}

// Rehearse exactly the pending migrations on the scratch copy, never on the original.
export function prepareSource(db) {
  const names = db
    .prepare('SELECT name FROM d1_migrations ORDER BY id')
    .all()
    .map((row) => row.name)
  requireSafe(
    !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='__alchemy_migrations'").get() &&
      drive > 0 &&
      [drive, drive + 1].includes(names.length) &&
      isDeepStrictEqual(names, migrations.slice(0, names.length)),
    'Expected unmodified Wrangler history through 0032 or 0033',
  )
  requireSafe(db.prepare('SELECT 1 FROM workspace_state WHERE id=1').get(), 'Source workspace missing')
  if (names.length === drive) {
    requireSafe(
      !db
        .prepare(
          `SELECT 1 FROM workspace_state w, json_each(w.document,'$.files') f
      LEFT JOIN workspace_files b ON b.id=json_extract(f.value,'$.id') WHERE b.id IS NULL`,
        )
        .get(),
      'Drive document references missing files',
    )
  }
  for (const name of migrations.slice(names.length)) db.exec(sql(name))
  requireSafe(
    !db.prepare("SELECT 1 FROM file_uploads WHERE state!='done' LIMIT 1").get(),
    'Finish or cancel multipart uploads before cutover',
  )
}

function schema(db) {
  return db
    .prepare(
      `SELECT type,name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'
    AND name NOT GLOB '_cf_*' AND tbl_name <> '__alchemy_migrations' ORDER BY type,name`,
    )
    .all()
}

function rows(db, table) {
  const quoted = '"' + table.replaceAll('"', '""') + '"'
  const order = db
    .prepare(`SELECT * FROM ${quoted}`)
    .columns()
    .map((_, i) => i + 1)
    .join(',')
  const statement = db.prepare(`SELECT * FROM ${quoted} ORDER BY ${order}`)
  statement.setReadBigInts(true)
  return statement.iterate()
}

export function verifyDatabase(source, target) {
  const ledger = target.prepare('SELECT name,hash FROM __alchemy_migrations ORDER BY id').all()
  requireSafe(
    ledger.length === migrations.length &&
      ledger.every(
        ({ name, hash }, index) =>
          name === migrations[index] && hash === createHash('sha256').update(sql(name)).digest('hex'),
      ),
    'Alchemy migration history mismatch',
  )
  const expected = schema(source)
  requireSafe(isDeepStrictEqual(expected, schema(target)), 'Database schema mismatch')
  for (const { type, name } of expected) {
    if (type !== 'table') continue
    const actual = rows(target, name)
    for (const row of rows(source, name))
      requireSafe(isDeepStrictEqual(row, actual.next().value), 'Database rows differ')
    requireSafe(actual.next().done, 'Unexpected target rows')
  }
}

async function inventory(bucket) {
  const objects = new Map()
  for await (const item of bucket.list()) objects.set(item.key, item)
  return objects
}

export function verifyReferences(db, objects) {
  for (const row of db
    .prepare(
      `SELECT coalesce(s.object_key,'workspace/' || f.blob) AS key, f.size, s.etag
    FROM (SELECT coalesce(blob_id,id) AS blob,size FROM workspace_files UNION ALL
      SELECT blob_id,size FROM file_recovery) f LEFT JOIN file_sources s ON s.blob_id=f.blob`,
    )
    .iterate()) {
    const object = objects.get(row.key)
    requireSafe(
      object && object.size === row.size && (!row.etag || row.etag === object.etag),
      'Missing, resized or changed referenced object',
    )
  }
}

async function digest(bucket, key) {
  const hash = createHash('sha256')
  for await (const chunk of await bucket.read(key)) hash.update(chunk)
  return hash.digest('hex')
}

export async function transfer(source, target, objects, copy) {
  if (copy) {
    requireSafe(!(await inventory(target)).size, 'Target bucket must be empty')
    for (const item of objects.values()) await target.copy(item)
  }
  const actual = await inventory(target)
  requireSafe(actual.size === objects.size, 'Object count mismatch')
  for (const { key, size } of objects.values()) {
    requireSafe(
      actual.get(key)?.size === size && (await digest(source, key)) === (await digest(target, key)),
      'Object key, size or content mismatch',
    )
  }
  requireSafe(isDeepStrictEqual(objects, await inventory(source)), 'Source bucket changed')
  return actual
}

async function buckets(account, from, to) {
  const s3 = await import('@aws-sdk/client-s3')
  const client = new s3.S3Client({
    region: 'auto',
    endpoint: `https://${account}.r2.cloudflarestorage.com`,
    forcePathStyle: true,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
    },
  })
  function bucket(Bucket) {
    return {
      async *list() {
        for await (const page of s3.paginateListObjectsV2({ client }, { Bucket })) {
          for (const item of page.Contents ?? [])
            yield { key: item.Key, size: item.Size, etag: item.ETag.replaceAll('"', '') }
        }
      },
      async read(Key) {
        return (await client.send(new s3.GetObjectCommand({ Bucket, Key }))).Body
      },
      async copy({ key: Key, size, etag }) {
        const object = { Bucket, Key }
        const source = {
          CopySource: `${from}/${Key.split('/').map(encodeURIComponent).join('/')}`,
          CopySourceIfMatch: `"${etag}"`,
        }
        if (size <= 5 * 1024 ** 3) return client.send(new s3.CopyObjectCommand({ ...object, ...source }))
        const {
          ContentType,
          ContentEncoding,
          ContentDisposition,
          ContentLanguage,
          CacheControl,
          Expires,
          Metadata,
        } = await client.send(new s3.HeadObjectCommand({ Bucket: from, Key }))
        const { UploadId } = await client.send(
          new s3.CreateMultipartUploadCommand({
            ...object,
            ContentType,
            ContentEncoding,
            ContentDisposition,
            ContentLanguage,
            CacheControl,
            Expires,
            Metadata,
          }),
        )
        const upload = { ...object, UploadId }
        const Parts = []
        try {
          const partSize = 1024 ** 3
          for (let start = 0; start < size; start += partSize) {
            const PartNumber = Parts.length + 1
            const CopySourceRange = `bytes=${start}-${Math.min(size, start + partSize) - 1}`
            const part = await client.send(
              new s3.UploadPartCopyCommand({ ...upload, ...source, CopySourceRange, PartNumber }),
            )
            Parts.push({ PartNumber, ETag: part.CopyPartResult.ETag })
          }
          await client.send(new s3.CompleteMultipartUploadCommand({ ...upload, MultipartUpload: { Parts } }))
        } catch (error) {
          await client.send(new s3.AbortMultipartUploadCommand(upload))
          throw error
        }
      },
    }
  }
  return [bucket(from), bucket(to)]
}

function exportDatabase(dir, label, id) {
  const dump = join(dir, label + '.sql')
  const path = join(dir, label + '.sqlite')
  const config = join(dir, label + '.json')
  writeFileSync(
    config,
    JSON.stringify({ d1_databases: [{ binding: 'DB', database_name: label, database_id: id }] }),
  )
  const result = spawnSync(
    process.execPath,
    [
      join(root, 'node_modules/wrangler/bin/wrangler.js'),
      'd1',
      'export',
      'DB',
      '--config',
      config,
      '--remote',
      '--skip-confirmation',
      '--output',
      dump,
    ],
    {
      cwd: dir,
      stdio: 'ignore',
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        TMPDIR: dir,
        CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID,
        CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN,
        WRANGLER_SEND_METRICS: 'false',
      },
    },
  )
  requireSafe(result.status === 0, `Wrangler ${label} export failed`)
  restore(dump, path)
  const check = spawnSync(process.execPath, [join(root, 'scripts/check-storage.mjs'), path], {
    stdio: 'inherit',
    env: { PATH: process.env.PATH, CREDENTIALS_KEY: process.env.CREDENTIALS_KEY },
  })
  requireSafe(check.status === 0, `${label} storage validation failed`)
  return new DatabaseSync(path)
}

async function main([mode, confirm, ...extra]) {
  if (!mode) return console.log('No remote access. See docs/cutover.md: preflight, copy, verify.')
  const {
    CLOUDFLARE_ACCOUNT_ID: account,
    WRANGLER_SOURCE_D1_ID: sourceId,
    CUTOVER_TARGET_D1_ID: targetId,
    CUTOVER_SOURCE_BUCKET: from,
    CUTOVER_TARGET_BUCKET: to,
    CUTOVER_SCRATCH: scratch,
  } = process.env
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
  const bucket = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/
  requireSafe(
    ['preflight', 'copy', 'verify'].includes(mode) &&
      !extra.length &&
      confirm === (mode === 'copy' ? '--confirm-copy' : '--confirm-read'),
    'Explicit confirmation required; see docs/cutover.md',
  )
  requireSafe(
    /^[a-f0-9]{32}$/.test(account) &&
      uuid.test(sourceId) &&
      bucket.test(from ?? '') &&
      scratch &&
      process.env.CLOUDFLARE_API_TOKEN &&
      process.env.R2_ACCESS_KEY_ID &&
      process.env.R2_SECRET_ACCESS_KEY &&
      process.env.CREDENTIALS_KEY?.length >= 32,
    'Missing or invalid source, scratch directory or credentials',
  )
  if (mode !== 'preflight')
    requireSafe(
      uuid.test(targetId) && sourceId !== targetId && bucket.test(to ?? '') && from !== to,
      'Distinct target database and bucket required',
    )
  const dir = mkdtempSync(join(resolve(scratch), 'cutover-'))
  let source, target
  try {
    source = exportDatabase(dir, 'source', sourceId)
    prepareSource(source)
    const [oldBucket, newBucket] = await buckets(account, from, to)
    const objects = await inventory(oldBucket)
    verifyReferences(source, objects)
    if (mode !== 'preflight') {
      target = exportDatabase(dir, 'target', targetId)
      verifyDatabase(source, target)
      verifyReferences(target, await transfer(oldBucket, newBucket, objects, mode === 'copy'))
    }
    console.log(`${mode} passed: ${objects.size} objects. Traffic unchanged.`)
  } finally {
    source?.close()
    target?.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

if (import.meta.main)
  main(process.argv.slice(2)).catch((error) => {
    console.error(
      error instanceof Refusal
        ? error.message
        : 'Cutover failed during storage operation. Keep writers stopped; see docs/cutover.md.',
    )
    process.exitCode = 1
  })
