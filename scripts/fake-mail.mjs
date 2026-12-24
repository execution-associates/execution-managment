// Preloaded into a pilot's server. Email for Cloudflare is written to a local folder and
// every other outside request is refused, so a pilot can never reach a real person.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const folder = join(process.env.DATA_DIR, 'outbox')
mkdirSync(folder, { recursive: true })
const real = globalThis.fetch
let count = 0
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (['127.0.0.1', 'localhost'].includes(url.hostname)) return real(input, init)
  if (url.hostname !== 'api.cloudflare.com' || !url.pathname.endsWith('/email/sending/send'))
    throw Error('Outside request refused in a pilot: ' + url.hostname)
  const id = String(++count).padStart(4, '0')
  writeFileSync(join(folder, id + '.json'), init.body)
  return Response.json({ success: true, result: { message_id: 'local-' + id } })
}
