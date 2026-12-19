// Operator-run export for a custom CRM. No endpoint or credential ever passes through the CRM server.
import { open, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
function check(ok, message) {
  if (!ok) throw new Error(message)
}
function read(item, path) {
  for (const part of path ? path.split('.') : []) {
    if (item == null || !Object.hasOwn(item, part)) return undefined
    item = item[part]
  }
  return item
}
function line(values) {
  return (
    values
      .map((v) => {
        const text = typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v ?? '')
        return '"' + text.replaceAll('"', '""') + '"'
      })
      .join(',') + '\r\n'
  )
}
async function pageData(response) {
  check(
    response.ok,
    'Source returned HTTP ' + response.status + '. Check the URL, read access and rate limits.',
  )
  const reader = response.body.getReader()
  const chunks = []
  let length = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.length
      check(length <= 8000000, 'Response exceeded 8 MB. Use a smaller page size.')
      chunks.push(value)
    }
  } finally {
    await reader.cancel()
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString())
  } catch {
    throw new Error('Expected a JSON response.')
  }
}
export async function exportRecords(plan, endpoint, key, write, send = fetch) {
  check(key && !/[\r\n]/.test(key), 'Set CRM_EXPORT_KEY in the local process.')
  const url = new URL(endpoint)
  check(
    url.protocol === 'https:' && !url.username && !url.password && !url.hash,
    'Specify an HTTPS source URL without credentials or a fragment.',
  )
  const { fields, rows = '', auth = 'bearer', paging } = plan
  check(['bearer', 'x-api-key'].includes(auth), 'Select bearer or x-api-key authentication.')
  const headers = auth === 'bearer' ? { Authorization: 'Bearer ' + key } : { 'X-API-Key': key }
  check(
    fields &&
      typeof fields === 'object' &&
      !Array.isArray(fields) &&
      Object.keys(fields).length &&
      Object.values(fields).every((v) => typeof v === 'string' && v.length > 0),
    'Map CSV headers to JSON field paths.',
  )
  if (paging) {
    check(
      ['cursor', 'offset', 'page'].includes(paging.type) &&
        /^[\w.-]+$/.test(paging.param) &&
        (!('start' in paging) || Number.isSafeInteger(paging.start)),
      'Check pagination configuration.',
    )
    if (paging.type === 'cursor')
      check(typeof paging.next === 'string' && paging.next, 'Map the next cursor.')
  }
  const seen = new Set()
  let position = paging?.start ?? (paging?.type === 'page' ? 1 : 0),
    total = 0
  await write(line(Object.keys(fields)))
  for (let page = 0; page < 10000; page++) {
    if (paging && (page || paging.type !== 'cursor')) url.searchParams.set(paging.param, String(position))
    let response
    try {
      response = await send(url.href, {
        method: 'GET',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(30000),
      })
    } catch {
      throw new Error('Source request failed. Check the endpoint. Redirects are disabled.')
    }
    const body = await pageData(response)
    const list = read(body, rows)
    check(Array.isArray(list), 'No array at the configured rows path.')
    if (!list.length) return total
    const fingerprint = createHash('sha256').update(JSON.stringify(list)).digest('hex')
    check(!seen.has(fingerprint), 'A page repeated. Check pagination before importing.')
    seen.add(fingerprint)
    const out = list
      .map((record) => {
        const cells = Object.values(fields).map((path) => read(record, path))
        check(
          cells.some((v) => v !== undefined),
          'No mapped fields found on a row. Check field paths.',
        )
        return line(cells)
      })
      .join('')
    await write(out)
    total += list.length
    if (!paging) return total
    if (paging.type === 'cursor') {
      position = read(body, paging.next)
      if (position == null || position === '') return total
      check(
        ['string', 'number'].includes(typeof position) &&
          String(position).length <= 4096 &&
          !/^https?:/i.test(String(position)),
        'Expected a cursor value, not a URL.',
      )
    } else position += paging.type === 'offset' ? list.length : 1
  }
  throw new Error('Page limit reached. Split the export into smaller ranges.')
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let file
  try {
    const [endpoint, config, out] = process.argv.slice(2)
    check(
      endpoint && config && out,
      'Usage: node scripts/crm-export.mjs https://source.example/api/people mapping.json new.csv',
    )
    const plan = JSON.parse(await readFile(config, 'utf8'))
    file = await open(out, 'wx', 0o600)
    const total = await exportRecords(plan, endpoint, process.env.CRM_EXPORT_KEY, (chunk) =>
      file.writeFile(chunk),
    )
    console.log('Export complete. ' + total + ' records. Review the CSV in the CRM import preview.')
  } catch (e) {
    console.error(
      'Do not import a partial output. ' +
        (e.constructor === Error && !e.code
          ? e.message
          : 'Check the mapping file, endpoint and new output path.'),
    )
    process.exitCode = 1
  } finally {
    await file?.close()
  }
}
