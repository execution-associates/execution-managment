import { readFileSync, createReadStream, lstatSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { bundleFiles, verify } from './site-bridge.mjs'
const usage =
  'node scripts/site-release.mjs https://crm.example.org status | check <export> | stage <export> | preview <id|none> <expected|none> | activate <id|none> <expected|none>'
const id = (v) => (v === 'none' ? null : v)
export async function run(args, env = process.env, send = fetch) {
  const [origin, action = 'status', value, expected] = args
  const url = URL.parse(origin)
  if (!url || url.href !== url.origin + '/' || url.protocol !== 'https:' || args.length > 4)
    throw Error(usage)
  const endpoint = url.origin + '/api/website/releases'
  const token = env.WEBSITE_PUBLISH_TOKEN
  async function request(data, asset) {
    if (!token || token.length < 32 || token.length > 256 || /\s/.test(token))
      throw Error('Set WEBSITE_PUBLISH_TOKEN privately in your CI environment.')
    const r = await send(
      endpoint + (asset ? '/' + asset.id + '?' + new URLSearchParams({ path: '/' + asset.path }) : ''),
      {
        method: asset ? 'PUT' : data ? 'POST' : 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(180000),
        headers: {
          Authorization: 'Bearer ' + token,
          Origin: url.origin,
          ...(asset
            ? { 'Content-Type': 'application/octet-stream', 'Content-Length': String(asset.bytes) }
            : { 'Content-Type': 'application/json' }),
        },
        ...(asset
          ? { body: asset.bytes ? createReadStream(asset.file) : Buffer.alloc(0), duplex: 'half' }
          : data
            ? { body: JSON.stringify(data) }
            : {}),
      },
    )
    const result = await r.json().catch(() => null)
    if (!r.ok || !result)
      throw Error(
        (asset ? asset.path + ' ' : '') +
          'HTTP ' +
          r.status +
          ' ' +
          (result?.error ?? 'Check your CRM release endpoint.'),
      )
    return result
  }
  if (action === 'status' && !value) return request()
  if (['activate', 'preview'].includes(action) && value && expected)
    return request({ action, id: id(value), expected: id(expected) })
  if (!['stage', 'check'].includes(action) || !value || expected) throw Error(usage)
  const report = verify(value)
  if (!report.ok)
    throw Error(
      'Export failed verification: ' +
        report.checks
          .filter((c) => !c.ok)
          .map((c) => c.name)
          .join(', '),
    )
  const root = realpathSync(join(value, 'public'))
  const files = bundleFiles(root)
  const assets = files.filter((f) => f.path !== '_redirects')
  for (const item of assets) {
    if (
      item.bytes > 95 * 1024 ** 2 ||
      item.path === '_headers' ||
      /^(?:api|mcp|site|support|agent|landing|social-media)(?:\/|$)/i.test(item.path) ||
      /[?#%\\]/.test(item.path) ||
      item.path.split('/').some((p) => p.startsWith('.'))
    )
      throw Error('Unsupported asset or reserved route: ' + item.path)
  }
  const redirects = files.some((f) => f.path === '_redirects')
    ? readFileSync(join(root, '_redirects'), 'utf8')
    : ''
  const summary = {
    files: assets.length,
    bytes: assets.reduce((sum, f) => sum + f.bytes, 0),
    missingLocal: report.missingLocal.length,
  }
  if (action === 'check') return summary
  const { id: release } = await request({ action: 'begin', count: assets.length, redirects })
  if (!/^[0-9a-f-]{36}$/.test(release)) throw Error('Invalid release response.')
  let cursor = 0,
    stopped = false
  async function upload() {
    try {
      while (!stopped && cursor < assets.length) {
        const item = assets[cursor++],
          file = join(root, item.path)
        if (realpathSync(file) !== file || !lstatSync(file).isFile())
          throw Error('Asset changed after verification.')
        const result = await request(null, { ...item, file, id: release })
        if (result.size !== item.bytes || result.path !== '/' + item.path)
          throw Error('Unexpected upload receipt.')
      }
    } catch (error) {
      stopped = true
      throw error
    }
  }
  const done = await Promise.allSettled(Array.from({ length: 4 }, upload))
  const failed = done.find((r) => r.status === 'rejected')
  if (failed)
    throw Error('Staging ' + release + ' stopped. The active release is unchanged. ' + failed.reason.message)
  return { ...summary, ...(await request({ action: 'seal', id: release })) }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  run(process.argv.slice(2))
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((error) => {
      console.error(error.message)
      process.exitCode = 1
    })
