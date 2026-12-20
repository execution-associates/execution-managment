import dns from 'node:dns/promises'
import { EventEmitter } from 'node:events'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import { Duplex, Readable } from 'node:stream'
import tls from 'node:tls'
import { installProviders, smtpPeer } from './providers.mjs'

if (process.env.CRM_PROVIDER_URL) installProviders(process.env.CRM_PROVIDER_URL)
tls.connect = (options) => {
  if (options.host !== 'smtp.gmail.com' || options.port !== 465) throw Error('Unexpected SMTP host')
  return Duplex.fromWeb(smtpPeer())
}
if (process.env.CRM_PUBLIC_PAGE) {
  // The VM reader resolves and pins an address before opening a TLS connection.
  dns.resolve4 = async () => ['93.184.216.34']
  https.get = (options, callback) => {
    const req = new EventEmitter()
    fetch(`https://${options.servername}${options.path}`, { signal: options.signal }).then(
      (response) => {
        const stream = Readable.fromWeb(response.body)
        callback(
          Object.assign(stream, {
            statusCode: response.status,
            headers: Object.fromEntries(response.headers),
          }),
        )
      },
      (error) => req.emit('error', error),
    )
    return req
  }
}
syncBuiltinESMExports()
if (process.env.CRM_MANUAL_CRON) {
  const now = Date.now,
    interval = setInterval
  let offset = 0
  Date.now = () => now() + offset
  globalThis.setInterval = (fn, ms, ...args) => {
    if (ms !== 60000) return interval(fn, ms, ...args)
    process.on('message', async (message) => {
      offset = message.offset
      await fn(...args)
      process.send('dispatched')
    })
    process.channel.unref()
  }
}
