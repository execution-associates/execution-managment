// Runs one pull request preview: the VM build with a made-up company, one-click sign-in and
// a local outbox at /preview. It holds no provider keys and refuses outside requests, so
// nothing here can reach a real person. Never use this for a real workspace.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { fictionalWorkspace } from '../hosted-demo/fixtures.mjs'
import { sampleContract } from './sample-contract.mjs'

const data = process.env.DATA_DIR || '/data'
const port = Number(process.env.PORT || 8787)
const inner = port + 1
const local = 'http://127.0.0.1:' + inner
// Only this preview's own address may become the site origin, for example *.example.org.
const suffix = (process.env.PREVIEW_DOMAIN || '').replace(/^\*/, '')
mkdirSync(data, { recursive: true })
const stored = (name, make) => {
  const file = join(data, name)
  if (!existsSync(file)) writeFileSync(file, make(), { mode: 0o600 })
  return readFileSync(file, 'utf8')
}
const secret = () => randomBytes(32).toString('hex')
const token = stored('preview-token', secret)
const key = stored('preview-key', secret)
let origin = existsSync(join(data, 'preview-origin'))
  ? readFileSync(join(data, 'preview-origin'), 'utf8')
  : local
let child

async function start() {
  if (child) {
    const stopped = new Promise((resolve) => child.once('exit', resolve))
    child.removeAllListeners('exit')
    child.once('exit', () => undefined)
    child.kill()
    await Promise.race([stopped, sleep(3000)])
  }
  child = spawn(
    process.execPath,
    ['--import', pathToFileURL('scripts/fake-mail.mjs').href, 'build/server.mjs'],
    {
      stdio: 'inherit',
      env: {
        PATH: process.env.PATH,
        HOST: '127.0.0.1',
        PORT: String(inner),
        PUBLIC_URL: origin,
        DATA_DIR: join(data, 'workspace'),
        ADMIN_TOKEN: token,
        ADMIN_EMAIL: 'alex@harborlight.example',
        CREDENTIALS_KEY: key,
        INBOX_SEND_DOMAIN: 'harborlight.example',
        EMAIL_FROM: 'crm@harborlight.example',
        CLOUDFLARE_ACCOUNT_ID: 'preview',
        CLOUDFLARE_EMAIL_API_TOKEN: 'preview',
        WEBSITE_PROXY_ADDRESS: '127.0.0.1',
        AUTOMATION_SEND_ENABLED: 'false',
        SOCIAL_PUBLISH_ENABLED: 'false',
      },
    },
  )
  child.once('exit', (code) => process.exit(code || 1))
  for (let i = 0; i < 100; i++) {
    if (await healthy()) return
    await sleep(100)
  }
  throw Error('The preview server did not start.')
}
const healthy = () =>
  fetch(local + '/api/health').then(
    (r) => r.ok,
    () => false,
  )

const signIn = () =>
  fetch(local + '/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  })
async function seed() {
  const done = join(data, 'preview-seeded')
  if (existsSync(done)) return
  const cookie = (await signIn()).headers.getSetCookie()[0].split(';')[0]
  const call = async (path, init = {}) => {
    const response = await fetch(local + path, { ...init, headers: { cookie, ...init.headers } })
    if (!response.ok)
      throw Error(path + ' returned ' + response.status + ' ' + (await response.text()).slice(0, 200))
    return response.json()
  }
  const { workspace, revision } = await call('/api/workspace')
  const sample = fictionalWorkspace(workspace.members.find((m) => m.id === 'administrator'))
  sample.members.find((m) => m.id === 'administrator').name = 'Alex Morgan'
  await call('/api/workspace', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision, workspace: { ...sample, events: [], payments: [] } }),
  })
  const form = new FormData()
  form.append(
    'file',
    new File([sampleContract()], 'Tidepool operating agreement (sample).docx', {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    }),
  )
  form.append('shared', 'true')
  await call('/api/files', { method: 'POST', body: form })
  await call('/api/chat/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true }),
  })
  writeFileSync(done, new Date().toISOString())
}

const safe = (text) =>
  String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
function outbox() {
  const folder = join(data, 'workspace', 'outbox')
  if (!existsSync(folder)) return []
  return readdirSync(folder)
    .filter((name) => /^\d+\.json$/.test(name))
    .sort()
    .reverse()
    .slice(0, 50)
    .map((name) => ({ id: name.slice(0, -5), ...JSON.parse(readFileSync(join(folder, name), 'utf8')) }))
}
const page =
  () => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>CRM preview</title>
<style>body{font:16px/1.5 system-ui;max-width:760px;margin:0 auto;padding:24px 16px;color:#30281f;background:#fbf6ed}article{background:#fff;border:1px solid #e2d9cb;border-radius:12px;padding:16px;margin:14px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;margin:10px 0 0}button{font:inherit;font-weight:600;background:#34291f;color:#fff;border:0;border-radius:24px;padding:12px 22px;cursor:pointer}small{color:#6b6051}</style></head><body>
<h1>CRM preview</h1><p>A temporary copy of this pull request with a made-up company. It cannot send email or reach other services.</p>
<form method="post" action="/preview/sign-in"><button>Sign in as the sample administrator</button></form>
<h2>Outbox</h2><p>Email this preview would have sent, newest first. Reload to update.</p>
${
  outbox()
    .map(
      (m) =>
        `<article><strong>${safe(m.subject)}</strong><br><small>To ${safe(m.to)} · From ${safe(m.from)}</small><pre>${safe(m.text).replace(/https?:\/\/[^\s]+/g, '<a href="$&" target="_blank" rel="noopener">$&</a>')}</pre>${(m.attachments ?? []).map((a, i) => `<p><a href="/preview/file/${m.id}/${i}">${safe(a.filename)}</a></p>`).join('')}</article>`,
    )
    .join('') || '<p>Nothing yet.</p>'
}</body></html>`

let moving = Promise.resolve()
async function adopt(host) {
  const next = 'https://' + host
  if (!suffix || !host?.endsWith(suffix) || !/^[a-z0-9.-]+$/.test(host) || next === origin) return
  moving = moving.then(async () => {
    if (next === origin) return
    origin = next
    writeFileSync(join(data, 'preview-origin'), origin)
    await start()
  })
}
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, local).pathname
    if (path === '/preview/health') {
      res.writeHead((await healthy()) ? 200 : 503).end()
      return
    }
    // The address is not known until the first visit, so links are correct from then on.
    await adopt(req.headers.host?.toLowerCase())
    await moving
    if (path === '/preview') {
      res
        .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
        .end(page())
      return
    }
    if (path === '/preview/sign-in' && req.method === 'POST') {
      const login = await signIn()
      res.writeHead(303, { Location: '/', 'Set-Cookie': login.headers.getSetCookie() }).end()
      return
    }
    const file = path.match(/^\/preview\/file\/(\d+)\/(\d)$/)
    if (file) {
      const attachment = outbox().find((m) => m.id === file[1])?.attachments?.[Number(file[2])]
      if (!attachment) {
        res.writeHead(404).end()
        return
      }
      res
        .writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(attachment.filename),
        })
        .end(Buffer.from(attachment.content, 'base64'))
      return
    }
    const visitor = req.headers['cf-connecting-ip']
    const headers = { ...req.headers, ...(visitor ? { 'x-real-ip': visitor } : {}) }
    const upstream = httpRequest(local + req.url, { method: req.method, headers }, (reply) => {
      res.writeHead(reply.statusCode, reply.headers)
      reply.pipe(res)
    })
    upstream.on('error', () => (res.headersSent ? res.destroy() : res.writeHead(502).end()))
    req.pipe(upstream)
  } catch (error) {
    console.error(error)
    if (!res.headersSent) res.writeHead(500)
    res.end()
  }
})
// Live chat. The CRM server checks the sign-in and origin of every connection.
server.on('upgrade', (req, socket, head) => {
  socket.on('error', () => socket.destroy())
  const upstream = httpRequest(local + req.url, { headers: req.headers })
  upstream.on('upgrade', (reply, inner, first) => {
    inner.on('error', () => socket.destroy())
    socket.on('close', () => inner.destroy())
    const headers = Object.entries(reply.headers).map(([name, value]) => name + ': ' + value)
    socket.write(['HTTP/1.1 101 Switching Protocols', ...headers, '', ''].join('\r\n'))
    if (first.length) socket.write(first)
    if (head.length) inner.write(head)
    inner.pipe(socket).pipe(inner)
  })
  upstream.on('response', (reply) => {
    reply.resume()
    socket.end('HTTP/1.1 ' + reply.statusCode + ' Unavailable\r\nConnection: close\r\n\r\n')
  })
  upstream.on('error', () => socket.destroy())
  upstream.end()
})
process.on('SIGTERM', () => {
  child?.removeAllListeners('exit')
  child?.kill()
  process.exit(0)
})
await start()
await seed()
server.listen(port, process.env.HOST || '127.0.0.1', () => console.log('Preview ready'))
