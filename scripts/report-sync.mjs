// Run locally or from the reporting host. Never pass the credential on the command line.
import { open, rename, unlink } from 'node:fs/promises'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'

export async function syncReport(filename, { REPORT_FEED_URL, REPORT_FEED_KEY }, request = fetch) {
  const target = resolve(filename || '.')
  if (!filename || !target.toLowerCase().endsWith('.csv')) throw Error('Supply a dedicated .csv output path.')
  let feed
  try {
    feed = new URL(REPORT_FEED_URL)
  } catch {
    throw Error('Set REPORT_FEED_URL to the CSV connection URL.')
  }
  if (
    feed.protocol !== 'https:' ||
    feed.username ||
    feed.password ||
    feed.search ||
    feed.hash ||
    !/^\/api\/report-data\/[a-f0-9-]{36}\.csv$/.test(feed.pathname)
  )
    throw Error('Use the exact HTTPS CSV URL from the CRM.')
  if (!/^[\w-]{43}$/.test(REPORT_FEED_KEY || '')) throw Error('Store the reporting key in REPORT_FEED_KEY.')
  const response = await request(feed.href, {
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
    headers: { Authorization: 'Bearer ' + REPORT_FEED_KEY },
  })
  if (
    response.status !== 200 ||
    response.headers.get('content-type')?.split(';')[0] !== 'text/csv' ||
    !response.body
  ) {
    await response.body?.cancel()
    throw Error('Expected a CSV report. Check access and expiry (HTTP ' + response.status + ').')
  }
  const temp = target + '.' + randomUUID() + '.tmp'
  const file = await open(temp, 'wx', 0o600)
  let size = 0,
    header = ''
  try {
    try {
      for await (const chunk of response.body) {
        size += chunk.length
        if (size > 16000000) throw Error('Report exceeds 16 MB.')
        if (header.length < 18) header += Buffer.from(chunk).toString('utf8', 0, 18 - header.length)
        await file.writeFile(chunk)
      }
      if (!header.startsWith('"Group","Result"\r\n')) throw Error('Unexpected report columns.')
      await file.sync()
    } finally {
      await file.close()
    }
    await rename(temp, target)
  } catch (e) {
    await unlink(temp).catch(() => {})
    throw e
  }
  return size
}
if (import.meta.main) {
  try {
    if (process.argv.length !== 3) throw Error('Usage: node scripts/report-sync.mjs <dedicated-output.csv>')
    const bytes = await syncReport(process.argv[2], process.env)
    console.log('Report refreshed (' + bytes + ' bytes).')
  } catch (e) {
    console.error(e.message)
    process.exitCode = 1
  }
}
