// Creates, updates and removes the Cloudflare resources of one pull request preview. This holds
// the Cloudflare token, so it never loads or runs the pull request's code: it only uploads what
// preview/build.mjs produced.
//
//   node preview/cloudflare.mjs deploy <number> <built directory>
//   node preview/cloudflare.mjs destroy <number>
//   node preview/cloudflare.mjs list
//
// Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { dnsComment, ourRecord, owned, preview, workerConfig, zoneName } from './names.mjs'

const [action, number, built] = process.argv.slice(2)
// list takes no number; every other action is about exactly one preview.
const { name, bucket, host } = action === 'list' ? {} : preview(number)
const token = process.env.CLOUDFLARE_API_TOKEN
const accountId = process.env.CLOUDFLARE_ACCOUNT_ID
if (!token || !/^[0-9a-f]{32}$/.test(accountId || ''))
  throw Error('Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.')
const account = '/accounts/' + accountId

async function api(method, path, body, { missing } = {}) {
  const response = await fetch('https://api.cloudflare.com/client/v4' + path, {
    method,
    headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body && JSON.stringify(body),
  })
  if (response.status === 404 && missing !== undefined) return missing
  const answer = await response.json().catch(() => ({}))
  if (!response.ok || !answer.success)
    throw Error(
      method +
        ' ' +
        path.replace(accountId, '<account>') +
        ' returned ' +
        response.status +
        ' ' +
        JSON.stringify(answer.errors ?? []).slice(0, 300),
    )
  return path.includes('/objects') && method === 'GET' ? answer : answer.result
}

async function zoneId() {
  const [zone] = await api('GET', '/zones?name=' + zoneName)
  if (!zone) throw Error('The token cannot see the zone ' + zoneName + '.')
  return zone.id
}
const database = async () =>
  (await api('GET', account + '/d1/database?per_page=100&name=' + name)).find((d) => d.name === name)

// Cloudflare Access must answer for the preview's name before the preview is put behind it.
async function protectedByAccess() {
  // Six minutes: a runner can remember for a while that a new name did not exist.
  for (let i = 0; i < 90; i++) {
    const response = await fetch('https://' + host + '/preview', { redirect: 'manual' }).catch(() => null)
    const location = response && URL.parse(response.headers.get('location') || '')
    if (location?.hostname.endsWith('.cloudflareaccess.com')) return true
    // A plain answer from the Worker or the zone means nothing is asking for a sign-in.
    if (response?.status === 200) return false
    await sleep(4000)
  }
  return false
}

function checkFiles(directory) {
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry)
    const info = lstatSync(path)
    if (info.isSymbolicLink()) throw Error('The build holds a symbolic link.')
    if (info.isDirectory()) checkFiles(path)
  }
}

async function deploy() {
  const artifact = resolve(built)
  checkFiles(artifact)
  const meta = JSON.parse(readFileSync(join(artifact, 'meta.json'), 'utf8'))
  workerConfig(number, meta, 'check', artifact) // Refuse a bad build before creating anything.
  const db = (await database()) ?? (await api('POST', account + '/d1/database', { name }))
  if (!(await api('GET', account + '/r2/buckets/' + bucket, undefined, { missing: null })))
    await api('POST', account + '/r2/buckets', { name: bucket })

  const zone = await zoneId()
  const records = await api('GET', `/zones/${zone}/dns_records?name=${host}`)
  if (!records.length)
    await api('POST', `/zones/${zone}/dns_records`, {
      type: 'AAAA',
      name: host,
      content: '100::',
      proxied: true,
      comment: dnsComment,
    })
  else if (!records.every((r) => r.proxied)) throw Error(host + ' has a DNS record that is not proxied.')
  if (!(await protectedByAccess()))
    throw Error('Cloudflare Access does not protect ' + host + ', so the preview was not published.')

  const work = mkdtempSync(join(tmpdir(), name + '-'))
  try {
    const config = join(work, 'wrangler.json')
    writeFileSync(config, JSON.stringify(workerConfig(number, meta, db.uuid, artifact)))
    const wrangler = (...args) =>
      execFileSync(
        process.env.WRANGLER || resolve('node_modules/.bin/wrangler'),
        [...args, '--config', config],
        {
          stdio: 'inherit',
          cwd: work,
          env: { ...process.env, CI: 'true' },
        },
      )
    wrangler('d1', 'migrations', 'apply', 'DB', '--remote')
    // Made once per preview and kept across pushes, so saved settings stay readable.
    const present = await api('GET', `${account}/workers/scripts/${name}/secrets`, undefined, {
      missing: [],
    })
    const secrets = Object.fromEntries(
      ['ADMIN_TOKEN', 'CREDENTIALS_KEY']
        .filter((key) => !present.some((s) => s.name === key))
        .map((key) => [key, randomBytes(32).toString('hex')]),
    )
    const file = join(work, 'secrets.json')
    writeFileSync(file, JSON.stringify(secrets), { mode: 0o600 })
    wrangler('deploy', ...(Object.keys(secrets).length ? ['--secrets-file', file] : []))
  } finally {
    rmSync(work, { recursive: true, force: true })
  }

  const pattern = host + '/*'
  const route = (await api('GET', `/zones/${zone}/workers/routes`)).find((r) => r.pattern === pattern)
  if (route && route.script !== name) throw Error(pattern + ' already belongs to another Worker.')
  if (!route) await api('POST', `/zones/${zone}/workers/routes`, { pattern, script: name })
  if (!(await protectedByAccess())) {
    await destroy()
    throw Error('Cloudflare Access stopped protecting ' + host + ', so the preview was removed.')
  }
  console.log('Preview ready at https://' + host + '/preview')
}

async function destroy() {
  const zone = await zoneId()
  for (const route of await api('GET', `/zones/${zone}/workers/routes`))
    if (route.pattern === host + '/*' && route.script === name) {
      owned(number, route.pattern)
      await api('DELETE', `/zones/${zone}/workers/routes/${route.id}`)
      console.log('Removed route ' + route.pattern)
    }
  for (const record of await api('GET', `/zones/${zone}/dns_records?name=${host}`))
    if (ourRecord(number, record)) {
      await api('DELETE', `/zones/${zone}/dns_records/${record.id}`)
      console.log('Removed DNS record ' + record.name)
    }
  // force also removes the preview's own Durable Object storage.
  if (
    (await api('DELETE', `${account}/workers/scripts/${owned(number, name)}?force=true`, undefined, {
      missing: false,
    })) !== false
  )
    console.log('Removed Worker ' + name)
  const db = await database()
  if (db) {
    owned(number, db.name)
    await api('DELETE', account + '/d1/database/' + db.uuid)
    console.log('Removed database ' + db.name)
  }
  const objects = `${account}/r2/buckets/${owned(number, bucket)}/objects`
  if (await api('GET', account + '/r2/buckets/' + bucket, undefined, { missing: null })) {
    for (let round = 0; round < 1000; round++) {
      const { result } = await api('GET', objects + '?per_page=1000')
      if (!result.length) break
      for (const object of result)
        await api('DELETE', objects + '/' + object.key.split('/').map(encodeURIComponent).join('/'))
    }
    await api('DELETE', account + '/r2/buckets/' + bucket)
    console.log('Removed bucket ' + bucket)
  }
}

async function list() {
  for (const script of await api('GET', account + '/workers/scripts')) {
    const match = script.id.match(/^crm-pr-([1-9]\d{0,5})$/)
    if (match) console.log(match[1])
  }
}

if (action === 'list') await list()
else if (action === 'deploy' && built) await deploy()
else if (action === 'destroy') await destroy()
else throw Error('Use deploy <number> <built directory> or destroy <number>.')
