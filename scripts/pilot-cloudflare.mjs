// Local workerd API and real D1 / R2 emulators. Only the built static files are served by Node.
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { WebSocketServer } from 'ws'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
export async function cloudPilot(env) {
  const result = await build({
    // The static files come from the local server below. Mail goes to a local folder, never outside.
    stdin: {
      resolveDir: process.cwd(),
      contents: `import app from './worker/cloudflare.ts'
        export { ChatHub } from './worker/cloudflare.ts'
        const local = (env) => ({
          ...env,
          ASSETS: { fetch: (request) => fetch(env.PUBLIC_URL + new URL(request.url).pathname) },
          ...(env.PILOT_OUTBOX
            ? { EMAIL: { async send(message) {
                await fetch(env.PUBLIC_URL + '/pilot-outbox', { method: 'POST', body: JSON.stringify(message) })
                return { messageId: crypto.randomUUID() }
              } } }
            : {}),
        })
        export default { fetch: (request, env, ctx) => app.fetch(request, local(env), ctx) }`,
    },
    external: ['cloudflare:*'],
    bundle: true,
    format: 'esm',
    write: false,
  })
  const bindings = {}
  for (const [name, value] of Object.entries(env))
    if (!['SystemRoot', 'DATA_DIR', 'HOST', 'PORT', 'NODE_OPTIONS'].includes(name)) bindings[name] = { type: 'text', value }
  const mf = new Miniflare({
    enableDevRegistry: false,
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          name: 'crm-pilot',
          compatibilityDate: '2026-12-01',
          manifest: {
            mainModule: 'worker.js',
            modules: { 'worker.js': { type: 'esm', contents: result.outputFiles[0].text } },
          },
          env: {
            ...bindings,
            DB: { type: 'd1', id: 'crm-pilot' },
            FILES: { type: 'r2', name: 'crm-pilot' },
            CHAT_HUB: { type: 'durable-object', worker: 'crm-pilot', exportName: 'ChatHub' },
          },
          exports: { ChatHub: { type: 'durable-object', storage: 'sqlite' } },
        },
      },
    ],
  })
  const db = await mf.getD1Database('DB')
  for (const name of readdirSync('migrations')
    .filter((n) => n.endsWith('.sql'))
    .sort()) {
    const sql = readFileSync(join('migrations', name), 'utf8')
      .split(';')
      .filter((x) => x.trim())
    await db.batch(sql.map((stmt) => db.prepare(stmt)))
  }
  let mailed = 0
  const outbox = join(env.DATA_DIR, 'outbox')
  if (env.PILOT_OUTBOX) mkdirSync(outbox, { recursive: true })
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, env.PUBLIC_URL)
      if (url.origin !== env.PUBLIC_URL) throw Error('Unexpected host')
      if (env.PILOT_OUTBOX && url.pathname === '/pilot-outbox') {
        const chunks = await Array.fromAsync(req)
        writeFileSync(join(outbox, String(++mailed).padStart(4, '0') + '.json'), Buffer.concat(chunks))
        res.end()
        return
      }
      if (/^\/(?:api|hooks)\//.test(url.pathname) || url.pathname === '/mcp') {
        const response = await mf.dispatchFetch(url.href, {
          method: req.method,
          headers: req.headers['x-real-ip']
            ? { ...req.headers, 'cf-connecting-ip': req.headers['x-real-ip'] }
            : req.headers,
          body: ['GET', 'HEAD'].includes(req.method) ? undefined : Readable.toWeb(req),
          duplex: 'half',
          redirect: 'manual',
        })
        res.writeHead(response.status, Object.fromEntries(response.headers))
        if (response.body) await pipeline(Readable.fromWeb(response.body), res)
        else res.end()
        return
      }
      const path = url.pathname === '/' ? '/index.html' : url.pathname
      if (!/^\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*$/.test(path)) {
        res.writeHead(404).end()
        return
      }
      const body = readFileSync(join('dist', path))
      res.writeHead(200, {
        'Content-Type':
          {
            '.html': 'text/html; charset=utf-8',
            '.js': 'text/javascript',
            '.css': 'text/css',
            '.webmanifest': 'application/manifest+json',
            '.woff2': 'font/woff2',
            '.png': 'image/png',
            '.webp': 'image/webp',
          }[extname(path)] || 'application/octet-stream',
      })
      res.end(body)
    } catch (e) {
      if (!res.destroyed) {
        console.error(e.message)
        if (!res.headersSent) res.writeHead(500)
        res.end()
      }
    }
  })
  // Carry browser WebSockets into workerd, so live chat runs against the real Durable Object.
  const sockets = new WebSocketServer({ noServer: true })
  server.on('upgrade', async (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    const response = await mf.dispatchFetch(new URL(req.url, env.PUBLIC_URL).href, { headers: req.headers })
    const upstream = response.webSocket
    if (!upstream) {
      socket.end('HTTP/1.1 ' + response.status + ' Unavailable\r\nConnection: close\r\n\r\n')
      return
    }
    sockets.handleUpgrade(req, socket, head, (browser) => {
      upstream.accept()
      upstream.addEventListener('message', (e) => browser.send(e.data))
      upstream.addEventListener('close', () => browser.close())
      browser.on('message', (data) => upstream.send(String(data)))
      browser.on('close', () => upstream.close())
    })
  })
  server.listen(+env.PORT, '127.0.0.1')
  await once(server, 'listening')
  return async () => {
    for (const browser of sockets.clients) browser.terminate()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    await mf.dispose()
  }
}
