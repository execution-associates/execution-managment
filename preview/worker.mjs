// Entry of a pull request preview Worker: the CRM with a made-up company, one-click sign-in and
// a local outbox at /preview. It is bound only to its own D1, R2 and Durable Objects, holds no
// provider keys and refuses outside requests. Never use this for a real workspace.
import runtime from '../worker/runtime.ts'
import { fictionalWorkspace } from '../hosted-demo/fixtures.mjs'
import { calendarPage, changeCalendar, fakeFetch } from './calendars.mjs'
import { contract, hubEnv } from './features.mjs'

export * from './classes.mjs'

// Module scope runs before any request, so nothing in the app can keep a reference to the
// real fetch. The only outside address that answers is the made-up calendar server.
let calendarStore
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  const answer = await fakeFetch?.(calendarStore, url, init)
  if (answer) return answer
  throw Error('Outside request refused in a preview: ' + url.hostname)
}

const outbox = 'preview/outbox/'

function previewEnv(env) {
  calendarStore = env.FILES
  return {
    ...env,
    ...hubEnv(env),
    RUNTIME_HOST: 'Cloudflare',
    openMailSocket() {
      throw Error('Mail sockets are off in a preview.')
    },
    // Stands in for the send_email binding. Nothing leaves the preview.
    EMAIL: {
      async send(message) {
        const id = String(Date.now()).padStart(14, '0') + '-' + crypto.randomUUID()
        await env.FILES.put(outbox + id, JSON.stringify(message))
        return { messageId: 'preview-' + id }
      },
    },
  }
}

const call = (env, ctx, path, init = {}) => {
  const headers = new Headers(init.headers)
  headers.set('cf-connecting-ip', 'preview')
  return runtime.fetch(new Request(env.PUBLIC_URL + path, { ...init, headers }), env, ctx)
}
const signIn = (env, ctx) =>
  call(env, ctx, '/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: env.PUBLIC_URL },
    body: JSON.stringify({ token: env.ADMIN_TOKEN }),
  })

async function seed(env, ctx) {
  const login = await signIn(env, ctx)
  if (!login.ok) throw Error('Sample sign-in returned ' + login.status)
  const cookie = login.headers.getSetCookie()[0].split(';')[0]
  const api = async (path, init = {}) => {
    const response = await call(env, ctx, path, {
      ...init,
      headers: { cookie, Origin: env.PUBLIC_URL, ...init.headers },
    })
    if (!response.ok)
      throw Error(path + ' returned ' + response.status + ' ' + (await response.text()).slice(0, 200))
    return response.json()
  }
  const send = (path, method, body) =>
    api(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const { workspace, revision } = await api('/api/workspace')
  const sample = fictionalWorkspace(workspace.members.find((m) => m.id === 'administrator'))
  sample.members.find((m) => m.id === 'administrator').name = 'Alex Morgan'
  await send('/api/workspace', 'PUT', { revision, workspace: { ...sample, events: [], payments: [] } })
  if (contract) {
    const form = new FormData()
    const bytes = Uint8Array.from(atob(contract.base64), (c) => c.charCodeAt(0))
    form.append('file', new File([bytes], contract.name, { type: contract.type }))
    form.append('shared', 'true')
    await api('/api/files', { method: 'POST', body: form })
  }
  // Chat exists only on branches that add it, and some of them start with it switched off.
  const chat = await call(env, ctx, '/api/chat/settings', {
    method: 'POST',
    headers: { cookie, Origin: env.PUBLIC_URL, 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true }),
  })
  if (!chat.ok && ![404, 405].includes(chat.status)) console.log('Chat stayed off:', chat.status)
}

// Seeds once. The row in the preview's own database stops two first visits seeding twice.
let seeded = false
async function ready(env, ctx) {
  if (seeded) return true
  await env.DB.prepare(
    'CREATE TABLE IF NOT EXISTS preview_state (key TEXT PRIMARY KEY, value INTEGER NOT NULL)',
  ).run()
  if (await env.DB.prepare("SELECT 1 FROM preview_state WHERE key='seeded'").first()) return (seeded = true)
  // A claim left behind by a request that died is taken over after two minutes.
  const claim = await env.DB.prepare(
    "INSERT INTO preview_state VALUES('seeding', ?1) ON CONFLICT(key) DO UPDATE SET value=?1 WHERE value < ?1 - 120000",
  )
    .bind(Date.now())
    .run()
  if (!claim.meta.changes) return false
  try {
    await seed(env, ctx)
    await env.DB.prepare("INSERT INTO preview_state VALUES('seeded', 1)").run()
    return (seeded = true)
  } catch (error) {
    await env.DB.prepare("DELETE FROM preview_state WHERE key='seeding'").run()
    throw error
  }
}

const safe = (text) =>
  String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
async function messages(env) {
  // Keys start with a timestamp and list in ascending order, so take the newest fifty.
  const keys = []
  let cursor
  do {
    const page = await env.FILES.list({ prefix: outbox, cursor })
    keys.push(...page.objects.map((o) => o.key))
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor)
  return Promise.all(
    keys
      .slice(-50)
      .reverse()
      .map(async (key) => ({ id: key.slice(outbox.length), ...(await (await env.FILES.get(key)).json()) })),
  )
}
async function page(env) {
  const list = (await messages(env))
    .map(
      (m) =>
        `<article><strong>${safe(m.subject)}</strong><br><small>To ${safe(m.to)} · From ${safe(m.from)}</small><pre>${safe(m.text).replace(/https?:\/\/[^\s]+/g, '<a href="$&" target="_blank" rel="noopener">$&</a>')}</pre>${(m.attachments ?? []).map((a, i) => `<p><a href="/preview/file/${m.id}/${i}">${safe(a.filename)}</a></p>`).join('')}</article>`,
    )
    .join('')
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>CRM preview</title>
<style>body{font:16px/1.5 system-ui;max-width:760px;margin:0 auto;padding:24px 16px;color:#30281f;background:#fbf6ed}article{background:#fff;border:1px solid #e2d9cb;border-radius:12px;padding:16px;margin:14px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;margin:10px 0 0}button{font:inherit;font-weight:600;background:#34291f;color:#fff;border:0;border-radius:24px;padding:12px 22px;cursor:pointer}small{color:#6b6051}</style></head><body>
<h1>CRM preview</h1><p>A temporary copy of this pull request with a made-up company. It cannot send email or reach other services.</p>
<form method="post" action="/preview/sign-in"><button>Sign in as the sample administrator</button></form>
${await calendarPage(env.FILES)}
<h2>Outbox</h2><p>Email this preview would have sent, newest first. Reload to update.</p>
${list || '<p>Nothing yet.</p>'}</body></html>`
}

async function preview(request, env, path) {
  if (path === '/preview')
    return new Response(await page(env), {
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    })
  const post = request.method === 'POST' && request.headers.get('origin') === env.PUBLIC_URL
  if (path === '/preview/calendar' && post) {
    const body = await request.text()
    if (body.length <= 2000) await changeCalendar(env.FILES, new URLSearchParams(body))
    return new Response(null, { status: 303, headers: { Location: '/preview#calendars' } })
  }
  const file = path.match(/^\/preview\/file\/([\w-]+)\/(\d)$/)
  if (file) {
    const message = await env.FILES.get(outbox + file[1])
    const attachment = message && (await message.json()).attachments?.[Number(file[2])]
    if (attachment)
      return new Response(
        Uint8Array.from(atob(attachment.content), (c) => c.charCodeAt(0)),
        {
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(attachment.filename),
          },
        },
      )
  }
  return new Response('Not found', { status: 404 })
}

export default {
  async fetch(request, bindings, ctx) {
    const env = previewEnv(bindings)
    const url = new URL(request.url)
    if (url.origin !== env.PUBLIC_URL) return new Response('Not found', { status: 404 })
    if (!(await ready(env, ctx)))
      return new Response('The sample company is being set up. Reload in a few seconds.', {
        status: 503,
        headers: { 'Retry-After': '5' },
      })
    const path = url.pathname
    if (path === '/preview/health') return call(env, ctx, '/api/health')
    if (path === '/preview/sign-in' && request.method === 'POST') {
      const login = await signIn(env, ctx)
      const headers = new Headers({ Location: '/' })
      for (const cookie of login.headers.getSetCookie()) headers.append('Set-Cookie', cookie)
      return new Response(null, { status: 303, headers })
    }
    if (path === '/preview' || path.startsWith('/preview/')) return preview(request, env, path)
    return runtime.fetch(request, env, ctx)
  },
  async scheduled(event, bindings, ctx) {
    const env = previewEnv(bindings)
    if (await ready(env, ctx)) return runtime.scheduled(event, env, ctx)
  },
}
