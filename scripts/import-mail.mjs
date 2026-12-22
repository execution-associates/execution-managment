// No provider access. The export contains private originals. Never follow links or redirects.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
const sha = (data) => createHash('sha256').update(data).digest('hex')
const valid = (s, n = 512) =>
  typeof s === 'string' && !!s.trim() && s.length <= n && !/[\x00-\x1f\x7f]/.test(s)
export function encode(row) {
  if (
    !row ||
    !valid(row.memberId, 100) ||
    !valid(row.sourceId) ||
    !valid(row.folder) ||
    !valid(row.date, 50) ||
    !/^\d{4}-\d\d-\d\dT.+(?:Z|[+-]\d\d:\d\d)$/.test(row.date) ||
    !Number.isFinite(Date.parse(row.date)) ||
    typeof row.read !== 'boolean' ||
    typeof row.flagged !== 'boolean' ||
    !['sent', 'received'].includes(row.direction) ||
    !['inbox', 'sent', 'drafts', 'archive', 'trash', 'junk', 'other'].includes(row.role) ||
    (row.recipient !== undefined && !valid(row.recipient, 320)) ||
    (row.folders !== undefined &&
      (!Array.isArray(row.folders) || row.folders.length > 50 || !row.folders.every((x) => valid(x)))) ||
    !valid(row.file, 1024) ||
    !/^messages\/(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)*\.eml$/i.test(row.file)
  )
    throw Error('Check required metadata, folder names and messages/*.eml path.')
  const { memberId, sourceId, date, direction, read, flagged, role, folder, folders, recipient } = row
  const encoded = encodeURIComponent(
    JSON.stringify({
      memberId,
      sourceId,
      date: new Date(date).toISOString(),
      direction,
      read,
      flagged,
      role,
      folder,
      folders,
      recipient,
    }),
  )
  if (encoded.length > 12000) throw Error('Message metadata exceeds 12,000 encoded bytes.')
  return encoded
}
async function checkFile(root, name) {
  let path = root
  const parts = name.split('/')
  for (const [i, part] of parts.entries()) {
    path = join(path, part)
    const stats = await lstat(path).catch(() => null)
    if (!stats || stats.isSymbolicLink() || !(i === parts.length - 1 ? stats.isFile() : stats.isDirectory()))
      throw Error('Missing file or unsafe path.')
    if (i === parts.length - 1 && name !== 'manifest.jsonl' && (!stats.size || stats.size > 20 * 1024 ** 2))
      throw Error('Raw message must be 1 byte to 20 MiB. Retain this original separately.')
  }
  return path
}
async function original(root, file) {
  const bytes = await readFile(await checkFile(root, file))
  if (!/^[^:\s]+:/m.test(bytes.subarray(0, 131072).toString('utf8'))) throw Error('No message headers.')
  return bytes
}
export async function run(args, env = process.env) {
  const [address, dir, apply] = args
  if (!dir || args.length > 3 || (apply !== undefined && apply !== '--apply'))
    throw Error('Usage: node scripts/import-mail.mjs https://crm.example.org export-directory [--apply]')
  const url = new URL(address)
  if (
    url.href !== url.origin + '/' ||
    !(
      url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    )
  )
    throw Error('Use a bare HTTPS origin or a loopback test server.')
  const root = await realpath(dir)
  const manifest = await checkFile(root, 'manifest.jsonl')
  const auth = env.CRM_ADMIN_TOKEN
    ? { token: env.CRM_ADMIN_TOKEN }
    : { email: env.CRM_ADMIN_EMAIL, passphrase: env.CRM_ADMIN_PASSPHRASE }
  if (!auth.token && (!auth.email || !auth.passphrase))
    throw Error('Supply CRM_ADMIN_EMAIL and CRM_ADMIN_PASSPHRASE privately or CRM_ADMIN_TOKEN.')
  let cookie,
    memberId,
    line = 0,
    previous = 0,
    added = 0,
    total = 0,
    used,
    limit
  const seen = new Set(),
    pending = []
  const endpoint = 'mail/import/archive'
  async function post(path, body, encoded) {
    const r = await fetch(url.origin + '/api/' + path, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(120000),
      headers: {
        Origin: url.origin,
        ...(cookie ? { Cookie: cookie } : {}),
        ...(encoded
          ? { 'Content-Type': 'message/rfc822', 'X-Mail-Metadata': encoded }
          : { 'Content-Type': 'application/json' }),
      },
      body: encoded ? body : JSON.stringify(body),
    })
    if (!r.ok) {
      await r.body?.cancel()
      throw Error(
        'HTTP ' + r.status + ' at ' + path + '. Check version, session, metadata and quota. Rerun to resume.',
      )
    }
    if (path === 'login') {
      cookie = r.headers.get('set-cookie')?.split(';')[0]
      await r.body?.cancel()
      if (!cookie?.startsWith('execution_session=')) throw Error('No session cookie.')
    } else return r.json()
  }
  async function check(batch) {
    const status = await post(endpoint + '/check', { memberId, keys: batch.map((row) => row.key) })
    if (status.version !== 1 || !Number.isFinite(status.limit) || !Number.isFinite(status.used))
      throw Error('Upgrade CRM to the mailbox import release.')
    ;({ used, limit } = status)
    for (const item of batch) {
      const receipt = status.receipts[item.key]
      if (receipt && receipt !== item.fingerprint)
        throw Error(
          'Line ' + item.line + ' changed after import. Reconcile this source message before proceeding.',
        )
      if (receipt) previous++
      else {
        pending.push(item)
        total += item.size
      }
    }
  }
  await post('login', auth)
  try {
    const batch = []
    for await (const s of createInterface({
      input: createReadStream(manifest, { encoding: 'utf8' }),
      crlfDelay: Infinity,
    })) {
      line++
      if (!s.trim()) continue
      let row
      try {
        row = JSON.parse(s.replace(/^\uFEFF/, ''))
      } catch {
        throw Error('Invalid JSON at line ' + line + '.')
      }
      try {
        const encoded = encode(row)
        memberId ??= row.memberId
        if (row.memberId !== memberId) throw Error('Only one member per manifest.')
        const key = sha(row.sourceId)
        if (seen.has(key)) throw Error('Repeated sourceId in manifest.')
        seen.add(key)
        const bytes = await original(root, row.file)
        batch.push({
          line,
          key,
          file: row.file,
          encoded,
          size: bytes.length,
          fingerprint: sha(encoded + '\n' + sha(bytes)),
        })
      } catch (e) {
        throw Error('Line ' + line + ': ' + e.message)
      }
      if (batch.length === 100) await check(batch.splice(0))
    }
    if (batch.length) await check(batch)
    if (!seen.size) throw Error('Empty manifest.')
    const summary = {
      dryRun: !apply,
      memberId,
      previous,
      newMessages: pending.length,
      newBytes: total,
      usedBytes: used,
      quotaBytes: limit,
      minimumGiB: Math.ceil((total + used) / 1024 ** 3),
    }
    console.log(JSON.stringify(summary))
    if (used + total > limit) throw Error('Insufficient quota. Allow headroom above minimumGiB.')
    if (apply) {
      for (const item of pending) {
        try {
          const bytes = await original(root, item.file)
          if (sha(item.encoded + '\n' + sha(bytes)) !== item.fingerprint)
            throw Error('Original changed during the run.')
          const result = await post(endpoint, bytes, item.encoded)
          if (typeof result.imported !== 'boolean') throw Error('Missing receipt.')
          if (result.imported) added++
          if (added % 100 === 0) console.log('Imported ' + added + ' messages.')
        } catch (e) {
          throw Error('Line ' + item.line + ': ' + e.message)
        }
      }
      console.log(JSON.stringify({ added }))
    }
    return { ...summary, added }
  } finally {
    await post('logout', {}).catch(() => console.warn('Revoke the import session in CRM.'))
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  run(process.argv.slice(2)).catch((e) => {
    console.error(e.message)
    process.exitCode = 1
  })
