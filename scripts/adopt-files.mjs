// Register one owner/space per manifest. Never accept a storage endpoint, bucket
// credential or redirect from the manifest.
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

export function batches(input, dryRun) {
  const { ownerId, space, folders = [], files = [] } = input
  if (
    !ownerId ||
    !['team', 'private'].includes(space) ||
    !Array.isArray(folders) ||
    !Array.isArray(files) ||
    !(folders.length + files.length)
  )
    throw Error('Specify ownerId, space and files or folders in a JSON manifest.')
  const keys = new Set()
  const result = []
  for (const [kind, values, limit] of [
    ['folders', folders, 100],
    ['files', files, 32],
  ]) {
    let batch
    for (const value of values) {
      if (kind === 'files') {
        if (!value?.key || keys.has(value.key)) throw Error('Missing or duplicate object key.')
        keys.add(value.key)
      }
      if (
        !batch ||
        batch[kind].length === limit ||
        Buffer.byteLength(JSON.stringify(batch)) + Buffer.byteLength(JSON.stringify(value)) > 180000
      ) {
        batch = { ownerId, space, dryRun, [kind]: [] }
        result.push(batch)
      }
      batch[kind].push(value)
    }
  }
  return result
}

export async function run(args, env = process.env) {
  const [address, manifest, flag] = args
  if (!address || !manifest || args.length > 3 || (flag !== undefined && flag !== '--apply'))
    throw Error('Usage: node scripts/adopt-files.mjs https://crm.example.org manifest.json [--apply]')
  const url = new URL(address)
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    (url.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) ||
    url.href !== url.origin + '/'
  )
    throw Error('Use a bare HTTPS CRM origin or local loopback.')
  const list = batches(JSON.parse(await readFile(manifest, 'utf8')), flag !== '--apply')
  const email = env.CRM_ADMIN_EMAIL
  const passphrase = env.CRM_ADMIN_PASSPHRASE
  const token = env.CRM_ADMIN_TOKEN
  if (!token && (!email || !passphrase))
    throw Error('Set CRM_ADMIN_EMAIL and CRM_ADMIN_PASSPHRASE privately or use CRM_ADMIN_TOKEN.')
  let cookie
  const post = async (path, data) => {
    const r = await fetch(url.origin + '/api/' + path, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(120000),
      headers: {
        'Content-Type': 'application/json',
        Origin: url.origin,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: JSON.stringify(data),
    })
    if (!r.ok) {
      const message = (await r.json().catch(() => null))?.error
      throw Error(path + ' failed (HTTP ' + r.status + '). ' + (message || 'Check your CRM settings.'))
    }
    return r
  }
  const login = await post('login', token ? { token } : { email, passphrase })
  cookie = login.headers.get('set-cookie')?.split(';')[0]
  await login.body?.cancel()
  if (!cookie?.startsWith('execution_session=')) throw Error('The CRM did not issue a session.')
  try {
    let created = 0,
      skipped = 0,
      bytes = 0
    for (const [index, batch] of list.entries()) {
      try {
        const result = await (await post('files/adopt', batch)).json()
        created += result.created
        skipped += result.skipped
        bytes += result.bytes
        console.log('Batch ' + (index + 1) + '/' + list.length + ' checked.')
      } catch (error) {
        throw Error('Batch ' + (index + 1) + ' stopped. ' + error.message)
      }
    }
    console.log(
      JSON.stringify({
        dryRun: flag !== '--apply',
        newFiles: created,
        previouslyRegistered: skipped,
        newBytes: bytes,
      }),
    )
  } finally {
    await post('logout', {}).catch(() =>
      console.warn('Could not end the script session. Revoke it in the CRM.'),
    )
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  run(process.argv.slice(2)).catch((e) => {
    console.error(e.message)
    process.exitCode = 1
  })
