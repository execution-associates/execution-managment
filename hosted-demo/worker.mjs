import { DurableObject } from 'cloudflare:workers'
import app from '../worker/index.ts'
import { digest, newToken, matchesSecret, readBody, json } from '../worker/http.ts'
import { sections } from '../worker/access.ts'
import { gate, demoSection } from './gate.mjs'
import { demoDB, demoFiles } from './storage.mjs'
import { fictionalWorkspace, inboxRows, ownerEmail } from './fixtures.mjs'
import schema, { studioSchema } from './schema.mjs'
import { pruneFiles } from '../worker/files.ts'

const lifetime = 8 * 3600
const cookie = '__Host-exa-demo'
const bytes = new TextEncoder()
const scopes =
  'studio:chat modules:read website:draft contacts:read deals:read tasks:read tasks:write workflows:draft social:draft'
async function sign(env, kind, id) {
  const key = await crypto.subtle.importKey(
    'raw',
    bytes.encode(env.SESSION_KEY),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const tag = await crypto.subtle.sign('HMAC', key, bytes.encode(kind + ':' + id))
  return (
    id +
    '.' +
    btoa(String.fromCharCode(...new Uint8Array(tag)))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replaceAll('=', '')
  )
}
async function verify(env, kind, value) {
  if (!/^[\w-]{43}\.\d{13}\.[\w-]{43}$/.test(value)) return
  const id = value.slice(0, value.lastIndexOf('.'))
  if (Number(id.split('.')[1]) <= Date.now()) return
  if (await matchesSecret(value, await sign(env, kind, id))) return id
}
function html(body, status = 200) {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      'Referrer-Policy': 'same-origin',
      'Content-Security-Policy':
        "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    },
  })
}
function connection(origin, token) {
  return html(`<!doctype html><html lang="en"><head><title>Connect Codex · Execution Associates</title><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{background:#160d23 url('/coast.webp') center/cover fixed;color:#fff6ec;margin:0;font:17px/1.55 system-ui}main{max-width:680px;margin:7vh auto;padding:clamp(20px,5vw,52px);background:#1b1026f7;border-radius:22px}img{width:160px}h1{font:44px Georgia}a{color:#ffbe83}input,code{color:#fff;width:100%;box-sizing:border-box;background:#ffffff10;border:1px solid #fff4;border-radius:9px;padding:12px;display:block;overflow-wrap:anywhere;font:15px monospace}li{margin:16px 0}</style></head>
 <body><main><img src="/lockup.png" alt="Execution Associates"><h1>Connect your demo to Codex</h1>
 <p>This demo has its own records and expires after eight hours. Your Codex account stays on your computer.</p>
 <ol><li>Sign in to your desktop app. Give your agent these instructions only.
 <code>Connect my demo at ${origin}/mcp using its own temporary MCP connection. Confirm a conflicting host once, then request the demo key in a secure field immediately. Check my client yourself. Use a protected bearer credential, never chat or a saved plaintext file. Verify with tools/list only and report the result. Never reuse a live workspace connection. If unavailable, direct me back to the sample workspace. Do not give me commands to run.</code></li>
 <li>Enter this temporary key only in the private field for this demo. Keep it out of chat and screenshots.
 <details><summary>Reveal temporary demo key for copying</summary><input type="text" readonly value="${token}" aria-label="Temporary demo key" autocomplete="off" spellcheck="false"></details></li>
 <li>In AI studio choose <b>Paired agent (MCP)</b>, send a question and copy the pairing instruction to your running Codex chat. Review the proposal before applying it.</li></ol>
 <p>The key can read this demo’s records and draft changes. Signing out revokes access. Use synthetic information only. If your app lacks a secure input, return to the workspace and use guided mode.</p>
 <a href="/#Settings">← Back to your workspace</a></main></body></html>`)
}
const noAccess = () => json({ error: 'This action is disabled in the demo. Use sample data only.' }, 403)
function cookieHeader(token, ttl = lifetime) {
  return cookie + '=' + token + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + ttl
}
export default {
  async fetch(request, env) {
    const { pathname: path, origin, protocol } = new URL(request.url)
    if (protocol !== 'https:' && !origin.startsWith('http://127.0.0.1:'))
      return new Response('HTTPS required.', { status: 400 })
    if (!env.DEMO_PASSWORD || !(env.SESSION_KEY?.length >= 32))
      return new Response('Demo offline.', { status: 503 })
    if (
      [
        '/coast.webp',
        '/lockup.png',
        '/mark.png',
        '/morning.webp',
        '/geist-latin-wght-normal.woff2',
        '/newsreader-latin-wght-normal.woff2',
        '/newsreader-latin-wght-italic.woff2',
      ].includes(path)
    )
      return env.ASSETS.fetch(request)
    const get = ['GET', 'HEAD'].includes(request.method)
    const mcp = path === '/mcp'
    if (!mcp && !get && request.headers.get('origin') !== origin) return noAccess()
    if (path === '/demo/login' && request.method === 'POST') {
      if (!(await env.ATTEMPTS.limit({ key: request.headers.get('cf-connecting-ip') || 'local' })).success)
        return html(gate('Too many tries. Wait a minute.'), 429)
      if (!request.headers.get('Content-Type')?.startsWith('application/x-www-form-urlencoded'))
        return noAccess()
      let password, section
      try {
        const fields = new URLSearchParams(new TextDecoder().decode(await readBody(request, 1024)))
        password = fields.get('password') || ''
        section = demoSection(fields.get('section'))
      } catch {
        return noAccess()
      }
      if (!(await matchesSecret(password, env.DEMO_PASSWORD)))
        return html(gate('Check the demo password and try again.', section), 401)
      const id = newToken() + '.' + (Date.now() + lifetime * 1000)
      return new Response(null, {
        status: 303,
        headers: {
          Location: section === 'Overview' ? '/' : '/#' + section,
          'Cache-Control': 'no-store',
          'Set-Cookie': cookieHeader(await sign(env, 'browser', id)),
        },
      })
    }
    const value = mcp
      ? request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1]
      : request.headers
          .get('cookie')
          ?.split(';')
          .map((v) => v.trim())
          .find((v) => v.startsWith(cookie + '='))
          ?.slice(cookie.length + 1)
    const id = await verify(env, mcp ? 'mcp' : 'browser', value || '')
    if (!id) return path === '/' && get ? html(gate()) : json({ error: 'Open the demo and sign in.' }, 401)
    const room = env.ROOMS.get(env.ROOMS.idFromName(id))
    if (path === '/api/studio-runner' || path === '/api/assistant/live' || path === '/api/assistant/client')
      return noAccess()
    if (path === '/demo-codex.mjs' && get) {
      const file = await env.ASSETS.fetch(request)
      if (!file.ok) return new Response('Launcher unavailable', { status: 404 })
      return new Response(file.body, {
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="demo-codex.mjs"',
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      })
    }
    if (path === '/demo/connect' && get) return connection(origin, await sign(env, 'mcp', id))
    if (path === '/api/logout' && request.method === 'POST') {
      await room.expire(Number(id.split('.')[1]))
      return json({ ok: true }, 200, { 'Set-Cookie': cookieHeader('', 0) })
    }
    if (path === '/' || path === '/index.html' || path.startsWith('/assets/')) {
      if (!get) return noAccess()
      const asset = await env.ASSETS.fetch(request)
      const res = new Response(asset.body, asset)
      res.headers.set('Cache-Control', 'private, no-store')
      res.headers.set('X-Robots-Tag', 'noindex, nofollow')
      return res
    }
    if (
      /^\/api\/(?:login|invites|members|inbound|checkout|twilio|stripe|unsubscribe|recovery|mail\/(?:send|recovery|device|import|routes)|providers\/(?!status)|assistant\/connection|website\/read|support\/)/.test(
        path,
      ) ||
      path === '/api/mcp-access' ||
      /^\/api\/(?:mcp-oauth|calendar-native-sync|mail-sync|modules|collections|workflow-destinations|contact-cleanup|record-audit|team-views)(?:\/|$)/.test(
        path,
      ) ||
      (path === '/api/calendar-links' && !get) ||
      path.startsWith('/api/calendar-feed/') ||
      path === '/api/assistant/apply' ||
      path === '/api/website/github' ||
      path === '/api/assistant/agenda' ||
      path === '/api/updates' ||
      path.startsWith('/api/import') ||
      path.startsWith('/api/report-data/') ||
      path.startsWith('/api/reports/feeds') ||
      path.startsWith('/api/voice') ||
      path.startsWith('/api/social/media') ||
      (path === '/api/assistant' && !get)
    )
      return noAccess()
    if (!(
      path.startsWith('/api/') ||
      path.startsWith('/agent/modules/') ||
      mcp ||
      path === '/site' ||
      path.startsWith('/site/') ||
      path.startsWith('/landing/') ||
      path === '/support' ||
      path === '/support/chat'
    ))
      return new Response('Not found', { status: 404 })
    const req = new Request(request)
    req.headers.delete('cookie')
    req.headers.set('X-Demo-Id', id)
    req.headers.set('X-Demo-Session', (await digest('demo-user:' + id)).slice(0, 43))
    return room.fetch(req)
  },
}
export class DemoRoom extends DurableObject {
  async expire(until) {
    await this.ctx.storage.deleteAll()
    await this.ctx.storage.put('revoked', true)
    await this.ctx.storage.setAlarm(until)
  }
  async alarm() {
    await this.ctx.storage.deleteAll()
  }
  async fetch(request) {
    const storage = this.ctx.storage
    const id = request.headers.get('X-Demo-Id')
    const until = Number(id.split('.')[1])
    const memberToken = request.headers.get('X-Demo-Session')
    const hash = await digest(memberToken)
    const url = new URL(request.url)
    const ok = await this.ctx.blockConcurrencyWhile(async () => {
      if (until <= Date.now() || (await storage.get('revoked'))) return false
      const versions = await storage.get(['ready', 'studioReady'])
      const ready = versions.get('ready')
      const studioReady = versions.get('studioReady') ?? 0
      if (ready) {
        // Older demo rooms stored a boolean after the first 14 migrations.
        // Keep an active visitor's data when a release adds tables or columns.
        if (ready !== schema.length || studioReady !== studioSchema.length) {
          const count = ready === true ? 14 : ready
          storage.transactionSync(() => {
            for (const migration of schema.slice(count)) storage.sql.exec(migration)
            for (const migration of studioSchema.slice(studioReady)) storage.sql.exec(migration)
          })
          await storage.put({ ready: schema.length, studioReady: studioSchema.length })
        }
        return true
      }
      await storage.setAlarm(until)
      const sql = storage.sql
      storage.transactionSync(() => {
        for (const migration of [...schema, ...studioSchema]) sql.exec(migration)
        const workspace = fictionalWorkspace({
          id: 'administrator',
          role: 'admin',
          email: '',
          quotaGB: 5,
          active: true,
          access: [...sections],
        })
        workspace.members.find((m) => m.id === 'demo-owner').name = 'Alex Morgan'
        const now = new Date().toISOString()
        sql.exec(
          'INSERT INTO workspace_state VALUES(1,?,1,?,?)',
          JSON.stringify({ ...workspace, contacts: [], deals: [] }),
          crypto.randomUUID(),
          now,
        )
        sql.exec(
          'INSERT INTO member_sessions(token_hash,member_id,member_email,created_at,expires_at) VALUES(?,?,?,?,?)',
          hash,
          'demo-owner',
          ownerEmail,
          now,
          new Date(until).toISOString(),
        )
        for (const entity of ['contacts', 'deals'])
          for (const row of workspace[entity])
            sql.exec(
              'INSERT INTO crm_' + entity + ' (id,data,updated) VALUES(?,?,?)',
              row.id,
              JSON.stringify(row),
              now,
            )
        for (const m of inboxRows(workspace))
          sql.exec(
            'INSERT INTO mailbox (id,member_id,sent,is_read,message) VALUES (?,?,?,?,?)',
            m.id,
            m.memberId,
            Number(m.direction === 'sent'),
            Number(m.read),
            JSON.stringify(m),
          )
        sql.exec('UPDATE diagnostics_settings SET enabled=0,share=0 WHERE id=1')
      })
      await storage.put({ ready: schema.length, studioReady: studioSchema.length })
      return true
    })
    if (!ok) return json({ error: 'Demo expired.' }, 401)
    const req = new Request(request)
    req.headers.delete('X-Demo-Session')
    req.headers.delete('X-Demo-Id')
    if (url.pathname !== '/mcp') req.headers.set('Cookie', 'execution_session=' + memberToken)
    const env = {
      DB: demoDB(storage),
      FILES: demoFiles(storage),
      MCP_TOKEN: await sign(this.env, 'mcp', id),
      MCP_SCOPES: scopes,
      PUBLIC_URL: url.origin,
    }
    // Demo rooms have no minute job. Retire old editor blobs before the next upload.
    if (req.method === 'POST' && url.pathname.startsWith('/api/files')) await pruneFiles(env)
    return app.fetch(req, env)
  }
}
