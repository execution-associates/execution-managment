import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { Readable, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { resolve, extname, sep } from 'node:path'
import { connect } from 'node:tls'
import { isIP } from 'node:net'
import { openDatabase, localFiles } from './storage.mjs'
import app from '../worker/runtime.ts'
import { readPublicPage } from './public-page.mjs'
import { liveHub } from './live.mjs'

const host = process.env.HOST || '127.0.0.1'
const port = Number(process.env.PORT || 8787)
const origin = new URL(process.env.PUBLIC_URL || 'http://127.0.0.1:' + port).origin
const preview = process.env.WEBSITE_PREVIEW_ORIGIN ? new URL(process.env.WEBSITE_PREVIEW_ORIGIN) : null
const website = process.env.WEBSITE_ORIGIN ? new URL(process.env.WEBSITE_ORIGIN) : null
if (website && (website.protocol !== 'https:' || website.origin === origin || !process.env.PUBLIC_URL))
  throw Error('Use a distinct WEBSITE_ORIGIN and set PUBLIC_URL for the CRM.')
if (!process.env.ADMIN_TOKEN || process.env.ADMIN_TOKEN.length < 32)
  throw Error('Set ADMIN_TOKEN to a random secret with at least 32 characters.')
if (!origin.startsWith('https://') && !['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname))
  throw Error('Set PUBLIC_URL to your external HTTPS origin.')
const directory = resolve(process.env.DATA_DIR || 'data')
const DB = openDatabase(directory)
const root = resolve('dist')
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
}
const assets = {
  async fetch(request) {
    const url = new URL(request.url)
    const file = resolve(root, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname))
    if (!file.startsWith(root + sep) || !['GET', 'HEAD'].includes(request.method))
      return new Response(null, { status: 404 })
    const info = await stat(file).catch(() => null)
    if (!info?.isFile()) return new Response(null, { status: 404 })
    return new Response(request.method === 'HEAD' ? null : Readable.toWeb(createReadStream(file)), {
      headers: {
        'Content-Type': types[extname(file)] || 'application/octet-stream',
        'Content-Length': String(info.size),
        'Cache-Control': url.pathname.startsWith('/assets/')
          ? 'public, max-age=31536000, immutable'
          : 'no-cache',
        'Content-Security-Policy':
          "default-src 'self'; base-uri 'self'; object-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' blob: https:; frame-ancestors 'none'",
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'X-Frame-Options': 'DENY',
      },
    })
  },
}
const live = liveHub()
const env = {
  ...process.env,
  chatSignal: live.signal,
  RUNTIME_HOST: 'VM',
  readPublicPage,
  DB,
  FILES: localFiles(directory),
  ASSETS: assets,
  openMailSocket() {
    const socket = connect({
      host: 'smtp.gmail.com',
      port: 465,
      servername: 'smtp.gmail.com',
      rejectUnauthorized: true,
    })
    return {
      readable: Readable.toWeb(socket),
      writable: Writable.toWeb(socket),
      close: async () => socket.destroy(),
    }
  },
}
const ctx = {
  waitUntil(promise) {
    Promise.resolve(promise).catch(() => console.error('Background operation failed.'))
  },
}
const server = createServer(async (req, res) => {
  try {
    const hostHeader = req.headers.host?.toLowerCase()
    const requestOrigin =
      preview && hostHeader === preview.host
        ? preview.origin
        : website && hostHeader === website.host
          ? website.origin
          : origin
    const url = new URL(req.url, requestOrigin)
    if (url.origin !== requestOrigin || (website && hostHeader !== new URL(requestOrigin).host)) {
      res.writeHead(400).end()
      return
    }
    const headers = new Headers()
    for (const [name, value] of Object.entries(req.headers)) {
      if (
        value !== undefined &&
        !['cf-connecting-ip', 'x-forwarded-for', 'host', 'connection'].includes(name)
      )
        headers.set(name, String(value))
    }
    const peer = req.socket.remoteAddress
    const client = req.headers['x-real-ip']
    // The explicitly trusted direct proxy must overwrite this header.
    const trustedForm =
      (url.pathname === '/support/chat' ||
        url.pathname === '/site/submit' ||
        url.pathname === '/api/sign' ||
        /^\/landing\/[a-z0-9-]+\/submit$/.test(url.pathname)) &&
      peer &&
      peer === process.env.WEBSITE_PROXY_ADDRESS
    headers.set(
      'cf-connecting-ip',
      trustedForm && typeof client === 'string' && isIP(client) ? client : peer || 'local',
    )
    const init = { method: req.method, headers }
    if (req.method !== 'GET' && req.method !== 'HEAD')
      Object.assign(init, { body: Readable.toWeb(req), duplex: 'half' })
    const result = await app.fetch(new Request(url, init), env, ctx)
    res.writeHead(result.status, Object.fromEntries(result.headers))
    if (result.body) await pipeline(Readable.fromWeb(result.body), res)
    else res.end()
  } catch (error) {
    // A navigation can cancel a streaming asset before the pipe is attached.
    if (
      res.destroyed &&
      (error.code === 'ERR_STREAM_UNABLE_TO_PIPE' || error.code === 'ERR_STREAM_PREMATURE_CLOSE')
    )
      return
    console.error('Request failed', error.name, error.code || '')
    if (!res.headersSent) res.writeHead(500)
    res.end()
  }
})
server.on('upgrade', (req, socket, head) =>
  live.upgrade(req, socket, head, async () => {
    const url = new URL(req.url, origin)
    if (url.origin !== origin || url.pathname !== '/api/chat/live') return { status: 404 }
    const headers = new Headers()
    for (const name of ['cookie', 'origin', 'upgrade', 'sec-fetch-site'])
      if (req.headers[name]) headers.set(name, req.headers[name])
    let member
    const chatConnect = async (_request, id) => {
      member = id
      return new Response(null, { status: 204 })
    }
    const { status } = await app.fetch(new Request(url, { headers }), { ...env, chatConnect }, ctx)
    return { member, status }
  }),
)
server.listen(port, host, () => console.log('Execution Managment ready at ' + origin))
let active = false
const timer = setInterval(async () => {
  if (active) return
  active = true
  const pending = []
  try {
    await app.scheduled({ scheduledTime: Date.now(), cron: '* * * * *' }, env, {
      waitUntil: (p) => pending.push(p),
    })
    await Promise.all(pending)
  } catch {
    console.error('Background dispatch failed.')
  } finally {
    active = false
  }
}, 60000)
function stop() {
  clearInterval(timer)
  live.close()
  server.close(() => DB.close())
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
