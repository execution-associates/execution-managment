import { resolve4 } from 'node:dns/promises'
import { BlockList, isIPv4 } from 'node:net'
import { get } from 'node:https'
import { Readable } from 'node:stream'

const blocked = new BlockList()
for (const [network, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
])
  blocked.addSubnet(network, bits)
blocked.addAddress('168.63.129.16')
export function publicAddress(address) {
  return isIPv4(address) && !blocked.check(address)
}
// Resolve once and dial the validated address directly. Preserve the original
// TLS hostname and certificate verification. No agent, cookie jar or proxy.
export async function readPublicPage(url, signal) {
  const addresses = await Promise.race([
    resolve4(url.hostname),
    new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
  ])
  if (!addresses.length || !addresses.every(publicAddress)) throw Error('Address unavailable.')
  return new Promise((resolve, reject) => {
    const req = get(
      {
        hostname: addresses[0],
        port: 443,
        servername: url.hostname,
        path: url.pathname,
        headers: { Host: url.hostname, Accept: 'text/html', 'Accept-Encoding': 'identity' },
        agent: false,
        signal,
      },
      (res) => {
        const status = res.statusCode
        if (status !== 200) {
          res.destroy()
          resolve(new Response(null, { status, headers: { Location: res.headers.location || '' } }))
          return
        }
        resolve(
          new Response(Readable.toWeb(res), {
            status,
            headers: { 'content-type': res.headers['content-type'] || '' },
          }),
        )
      },
    )
    req.on('error', reject)
  })
}
