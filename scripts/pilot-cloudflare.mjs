// Local workerd API and real D1 / R2 emulators. Only the built static files are served by Node.
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'
import { readFileSync, readdirSync } from 'node:fs'
import { extname, join } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
export async function cloudPilot(env) {
  const result = await build({
    entryPoints: ['worker/cloudflare.ts'],
    external: ['cloudflare:*'],
    bundle: true,
    format: 'esm',
    write: false,
  })
  const bindings = {}
  for (const [name, value] of Object.entries(env))
    if (!['SystemRoot', 'DATA_DIR', 'HOST', 'PORT'].includes(name)) bindings[name] = { type: 'text', value }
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
          env: { ...bindings, DB: { type: 'd1', id: 'crm-pilot' }, FILES: { type: 'r2', name: 'crm-pilot' } },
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
  const server = createServer(async (req, res) => {
    async function forward(response) {
      res.writeHead(response.status, Object.fromEntries(response.headers))
      if (response.body) await pipeline(Readable.fromWeb(response.body), res)
      else res.end()
    }
    try {
      const url = new URL(req.url, env.PUBLIC_URL)
      if (url.origin !== env.PUBLIC_URL) throw Error('Unexpected host')
      if (url.pathname.startsWith('/api/') || url.pathname === '/mcp' || url.pathname === '/site') {
        const response = await mf.dispatchFetch(url.href, {
          method: req.method,
          headers: req.headers,
          body: ['GET', 'HEAD'].includes(req.method) ? undefined : Readable.toWeb(req),
          duplex: 'half',
          redirect: 'manual',
        })
        return await forward(response)
      }
      const path = url.pathname === '/' ? '/index.html' : url.pathname
      // Website pilots exercise real public forms and redirects without any staff credentials.
      if (/^\/(?:site|landing)(?:\/|$)/.test(path)) {
        const headers = new Headers(req.headers)
        headers.delete('cookie')
        headers.delete('authorization')
        return await forward(
          await mf.dispatchFetch(url.href, {
            method: req.method,
            headers,
            body: ['GET', 'HEAD'].includes(req.method) ? undefined : Readable.toWeb(req),
            duplex: 'half',
            redirect: 'manual',
          }),
        )
      }
      if (!/^\/(assets\/)?[\w.-]+$/.test(path)) {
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
  server.listen(+env.PORT, '127.0.0.1')
  await once(server, 'listening')
  return async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    await mf.dispose()
  }
}
