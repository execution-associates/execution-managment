import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { localFiles, openDatabase } from '../vm/storage.mjs'
import app from './index'
import { fileLinkRoute } from './file-links'
import { deleteFile } from './files'
import { initializeWorkspace, mutateWorkspace, requireWorkspace } from './platform'

const origin = 'https://crm.example.org'
let env, dir
const auth = async (id) => {
  const state = await requireWorkspace(env)
  return { state, member: state.workspace.members.find((m) => m.id === id), sessionHash: id }
}
const manage = async (method, body, id = 'video', who = 'alex', query = '') =>
  (
    await fileLinkRoute(
      new Request(origin + '/api/files/' + id + '/link' + query, {
        method,
        ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
      }),
      env,
      await auth(who),
      id,
    )
  ).json()
const tokenOf = (url) => url.split('/').at(-1)
const row = () => env.DB.prepare('SELECT * FROM file_links').first()
const turnOff = (version, who) =>
  manage('DELETE', undefined, 'video', who, '?version=' + encodeURIComponent(version))
// A link saved by the release before addresses could be recovered.
async function legacy(days = null) {
  const made = await manage('POST', { days })
  await env.DB.prepare('UPDATE file_links SET iv=NULL, ciphertext=NULL').run()
  return made
}
// Runs a competing change just before the route's next write that starts with this SQL.
function before(sql, action) {
  const db = env.DB
  env.DB = {
    ...db,
    prepare(text) {
      const wrap = (statement) => ({
        ...statement,
        bind: (...args) => wrap(statement.bind(...args)),
        run: async () => {
          if (text.trim().startsWith(sql)) {
            env.DB = db
            await action()
          }
          return statement.run()
        },
      })
      return wrap(db.prepare(text))
    },
  }
}
const open = (url, init) => app.fetch(new Request(url, init), env)
const status = async (url) => [(await open(url)).status, (await open(url + '/file')).status]
const change = (patch) =>
  mutateWorkspace(env, (ws) => ({
    members: ws.members.map((m) => (m.id === 'alex' ? { ...m, ...patch } : m)),
  }))

async function add(id, name, type, text, drive = 0) {
  await env.FILES.put('workspace/' + id, text)
  await env.DB.prepare(
    "INSERT INTO workspace_files(id,name,owner_id,size,media_type,created_at,drive_shared) VALUES(?,?,'alex',?,?,'2026',?)",
  )
    .bind(id, name, text.length, type, drive)
    .run()
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'file-links-'))
  env = {
    DB: openDatabase(dir),
    FILES: localFiles(dir),
    ADMIN_EMAIL: 'owner@example.org',
    PUBLIC_URL: origin,
    CREDENTIALS_KEY: 'synthetic-file-link-credentials-key-1',
    WEBSITE_ORIGIN: 'https://www.example.org',
  }
  await initializeWorkspace(env)
  const member = { role: 'member', quotaGB: 1, active: true, access: ['Files'] }
  await mutateWorkspace(env, (ws) => ({
    members: [
      ...ws.members,
      { ...member, id: 'alex', name: 'Alex', email: 'alex@example.org' },
      { ...member, id: 'sam', name: 'Sam', email: 'sam@example.org' },
    ],
  }))
  await env.DB.prepare(
    "INSERT INTO member_sessions VALUES('alex','alex','alex@example.org','','2099',NULL)",
  ).run()
  await add('video', 'Tour <1>.mp4', 'video/mp4', '0123456789')
  await add('page', 'page.html', 'text/html', '<script>alert(1)</script>')
  await add('mail', 'original-message.eml', 'message/rfc822', 'private', null)
})
afterEach(() => {
  vi.restoreAllMocks()
  env.DB.close()
  rmSync(dir, { recursive: true, force: true })
})

it('plays a linked video without a session and stores no readable address', async () => {
  expect(await manage('GET')).toEqual({ link: null })
  const { url, link } = await manage('POST', { days: 7 })
  expect(url).toMatch(/^https:\/\/crm\.example\.org\/share\/[\w-]{43}$/)
  expect(link.expiresAt - link.createdAt).toBe(7 * 86400_000)
  expect(await manage('GET')).toEqual({ link, url })
  const rows = await env.DB.prepare('SELECT * FROM file_links').all()
  expect(JSON.stringify(rows.results)).not.toContain(url.split('/').at(-1))

  const page = await open(url)
  const html = await page.text()
  expect(page.status).toBe(200)
  expect(page.headers.get('Content-Security-Policy')).toContain("default-src 'none'")
  expect(page.headers.get('X-Robots-Tag')).toContain('noindex')
  expect(html).toContain('<video controls')
  expect(html).toContain('Tour &#60;1&#62;.mp4')
  expect(html).not.toContain('<1>')

  const part = await open(url + '/file', { headers: { Range: 'bytes=2-5' } })
  expect([part.status, part.headers.get('Content-Range'), await part.text()]).toEqual([
    206,
    'bytes 2-5/10',
    '2345',
  ])
  expect(part.headers.get('Content-Type')).toBe('video/mp4')
  expect(part.headers.get('X-Workspace-Revision')).toBeNull()
  expect((await open(url + '/file', { headers: { Range: 'bytes=20-' } })).status).toBe(416)
  expect((await open(url + '/file?download=1')).headers.get('Content-Disposition')).toMatch(/^attachment/)
  const head = await open(url + '/file', { method: 'HEAD' })
  expect([head.headers.get('Content-Length'), await head.text()]).toEqual(['10', ''])
  expect((await open(url, { method: 'POST' })).status).toBe(404)
})

it('never renders active content and keeps links off the public website', async () => {
  const { url } = await manage('POST', { days: null }, 'page')
  expect(await (await open(url)).text()).not.toContain('<script')
  const file = await open(url + '/file')
  expect(file.headers.get('Content-Type')).toBe('application/octet-stream')
  expect(file.headers.get('Content-Disposition')).toMatch(/^attachment/)
  expect((await open(url.replace(origin, 'https://www.example.org') + '/file')).status).toBe(404)
})

it('lets only the owner manage links to Drive files', async () => {
  await expect(manage('POST', { days: 7 }, 'video', 'sam')).rejects.toMatchObject({ status: 404 })
  await expect(manage('POST', { days: 7 }, 'mail')).rejects.toMatchObject({ status: 404 })
  await expect(manage('POST', { days: 365 })).rejects.toMatchObject({ status: 400 })
  await expect(manage('POST', {})).rejects.toMatchObject({ status: 400 })
  const { url } = await manage('POST', { days: 7 })
  await expect(manage('DELETE', undefined, 'video', 'sam')).rejects.toMatchObject({ status: 404 })
  expect(await status(url)).toEqual([200, 200])
})

it('ends a link when it is replaced, turned off, expired or its file is removed', async () => {
  const first = (await manage('POST', { days: 7 })).url
  const { version } = (await manage('GET')).link
  const second = (await manage('POST', { days: 7, version })).url
  expect(await status(first)).toEqual([404, 404])
  expect(await status(second)).toEqual([200, 200])
  await env.DB.prepare('UPDATE file_links SET expires_at=?')
    .bind(Date.now() - 1)
    .run()
  expect(await status(second)).toEqual([404, 404])
  expect(await manage('GET')).toEqual({ link: null })
  const third = (await manage('POST', { days: null })).url
  expect(await manage('DELETE')).toEqual({ link: null })
  expect(await status(third)).toEqual([404, 404])
  const fourth = (await manage('POST', { days: null })).url
  await deleteFile(env, await auth('alex'), 'video')
  expect(await status(fourth)).toEqual([404, 404])
  expect(await env.DB.prepare('SELECT 1 FROM file_links').first()).toBeNull()
})

it('ends links when the owner is disabled, loses Files access or changes address', async () => {
  for (const [patch, back] of [
    [{ access: [] }, { access: ['Files'] }],
    [{ active: false }, { active: true }],
    [{ email: 'new@example.org' }, { email: 'alex@example.org' }],
  ]) {
    const { url } = await manage('POST', { days: null })
    expect(await status(url)).toEqual([200, 200])
    await change(patch)
    expect(await status(url)).toEqual([404, 404])
    await change(back)
    expect(await status(url)).toEqual([404, 404])
  }
})

it('returns the same working address after a reload, encrypted for that file and link', async () => {
  const made = await manage('POST', { days: 30 })
  expect(await manage('GET')).toEqual(made)
  expect(await manage('GET')).toEqual(made)
  expect(await status(made.url)).toEqual([200, 200])
  const saved = await row()
  expect(saved.iv && saved.ciphertext).toBeTruthy()
  for (const secret of [tokenOf(made.url), saved.token_hash])
    expect(JSON.stringify(made.link)).not.toContain(secret)
  expect(JSON.stringify(saved)).not.toContain(tokenOf(made.url))

  // Ciphertext moved from another file or link never decrypts to an address.
  const other = await manage('POST', { days: 30 }, 'page')
  await env.DB.prepare(
    `UPDATE file_links SET (iv,ciphertext)=(SELECT iv,ciphertext FROM file_links WHERE file_id='page')
     WHERE file_id='video'`,
  ).run()
  expect(await manage('GET')).toEqual({ link: made.link })
  expect(await manage('GET', undefined, 'page')).toEqual(other)
})

it('keeps the link manageable but hides its address when the key is missing or changed', async () => {
  const { link, url } = await manage('POST', { days: 7 })
  for (const key of [undefined, 'short', 'another-synthetic-credentials-key-22']) {
    env.CREDENTIALS_KEY = key
    expect(await manage('GET')).toEqual({ link })
    expect(await status(url)).toEqual([200, 200])
  }
  expect(await turnOff(link.version)).toEqual({ link: null })
  expect(await status(url)).toEqual([404, 404])
})

it('creates, replaces and restores nothing without an encryption key', async () => {
  const { link, url } = await legacy()
  const saved = await row()
  for (const key of [undefined, 'short']) {
    env.CREDENTIALS_KEY = key
    for (const body of [
      { days: 7, version: link.version },
      { restoreUrl: url, version: link.version },
    ])
      await expect(manage('POST', body)).rejects.toMatchObject({ status: 503 })
    await expect(manage('POST', { days: 7 }, 'page')).rejects.toMatchObject({ status: 503 })
  }
  expect((await env.DB.prepare('SELECT * FROM file_links').all()).results).toEqual([saved])
  expect(await status(url)).toEqual([200, 200])
})

it('never replaces an active link without its current version', async () => {
  const first = await manage('POST', { days: 7 })
  await expect(manage('POST', { days: 7 })).rejects.toMatchObject({ status: 409 })
  for (const version of ['', null, 5])
    await expect(manage('POST', { days: 7, version })).rejects.toMatchObject({ status: 400 })
  const second = await manage('POST', { days: 90, version: first.link.version })
  expect(second.link.version).not.toBe(first.link.version)
  await expect(manage('POST', { days: 7, version: first.link.version })).rejects.toMatchObject({
    status: 409,
  })
  await expect(turnOff(first.link.version)).rejects.toMatchObject({ status: 409 })
  await expect(turnOff('')).rejects.toMatchObject({ status: 409 })
  expect(await manage('GET')).toEqual(second)
  expect(await status(first.url)).toEqual([404, 404])
  expect(await status(second.url)).toEqual([200, 200])
  expect(await turnOff(second.link.version)).toEqual({ link: null })
  expect(await turnOff(second.link.version)).toEqual({ link: null })
  await expect(manage('POST', { days: 7, version: second.link.version })).rejects.toMatchObject({
    status: 409,
  })
  expect(await row()).toBeNull()
})

it('creates over an expired link but does not replace or restore one', async () => {
  const old = await manage('POST', { days: 7 })
  await env.DB.prepare('UPDATE file_links SET expires_at=?')
    .bind(Date.now() - 1)
    .run()
  expect(await manage('GET')).toEqual({ link: null })
  const { version } = old.link
  for (const body of [
    { days: 7, version },
    { restoreUrl: old.url, version },
  ])
    await expect(manage('POST', body)).rejects.toMatchObject({ status: 409 })
  const made = await manage('POST', { days: null })
  expect(await manage('GET')).toEqual(made)
  expect(await status(old.url)).toEqual([404, 404])
})

it('lets the first of two competing changes win', async () => {
  let winner
  before('INSERT INTO file_links', async () => (winner = await manage('POST', { days: 7 })))
  await expect(manage('POST', { days: 90 })).rejects.toMatchObject({ status: 409 })
  expect(await manage('GET')).toEqual(winner)

  const replace = async () => {
    const { version } = (await manage('GET')).link
    winner = await manage('POST', { days: 30, version })
  }
  for (const [sql, attempt] of [
    ['UPDATE file_links', ({ version }) => manage('POST', { days: 90, version })],
    ['UPDATE file_links', ({ version }, url) => manage('POST', { restoreUrl: url, version })],
    ['DELETE FROM file_links', ({ version }) => turnOff(version)],
  ]) {
    const { link, url } = await manage('GET')
    before(sql, replace)
    await expect(attempt(link, url)).rejects.toMatchObject({ status: 409 })
    expect(await manage('GET')).toEqual(winner)
    expect(await status(winner.url)).toEqual([200, 200])
  }
})

it('does not bring a link back when it is turned off or access ends during a change', async () => {
  for (const end of [() => manage('DELETE'), () => change({ access: [] })]) {
    const { link, url } = await manage('POST', { days: null })
    for (const body of [
      { restoreUrl: url, version: link.version },
      { days: 7, version: link.version },
    ]) {
      if (!(await row())) break
      before('UPDATE file_links', end)
      await expect(manage('POST', body)).rejects.toMatchObject({ status: 409 })
    }
    expect(await row()).toBeNull()
    expect(await status(url)).toEqual([404, 404])
    await change({ access: ['Files'] })
  }
  before('INSERT INTO file_links', () => change({ access: [] }))
  await expect(manage('POST', { days: 7 })).rejects.toMatchObject({ status: 409 })
  expect(await row()).toBeNull()
})

it('keeps older links working and restores their address without changing them', async () => {
  const { link, url } = await legacy(30)
  const old = await row()
  expect(await manage('GET')).toEqual({ link })
  expect(await status(url)).toEqual([200, 200])
  expect(await manage('POST', { restoreUrl: url + '/file?download=1', version: link.version })).toEqual({
    link,
    url,
  })
  expect(await manage('GET')).toEqual({ link, url })
  expect(await row()).toEqual({ ...old, iv: expect.any(String), ciphertext: expect.any(String) })
  expect(await status(url)).toEqual([200, 200])
})

it('replaces an older link only when asked with its version', async () => {
  const { link, url } = await legacy()
  await expect(manage('POST', { days: 7 })).rejects.toMatchObject({ status: 409 })
  expect(await status(url)).toEqual([200, 200])
  const next = await manage('POST', { days: 7, version: link.version })
  expect(await manage('GET')).toEqual(next)
  expect(await status(url)).toEqual([404, 404])
})

it('restores only the exact current address on this origin', async () => {
  const { link, url } = await legacy()
  const { version } = link
  const other = await manage('POST', { days: 7 }, 'page')
  const saved = await row()
  const wrong = 'A'.repeat(43)
  for (const restoreUrl of [
    other.url,
    origin + '/share/' + wrong,
    url.replace(origin, 'https://evil.example.net'),
    url.replace('https:', 'http:'),
    url.replace('/share/', '/other/'),
    tokenOf(url),
    url + '?' + 'x'.repeat(2048),
    '',
    null,
    7,
  ]) {
    const error = await manage('POST', { restoreUrl, version }).catch((e) => e)
    expect(error).toMatchObject({ status: 400 })
    for (const token of [url, other.url].map(tokenOf)) expect(error.message).not.toContain(token)
  }
  await expect(manage('POST', { restoreUrl: url })).rejects.toMatchObject({ status: 400 })
  await expect(manage('POST', { restoreUrl: url, version, days: 7 })).rejects.toMatchObject({ status: 400 })
  await expect(manage('POST', { restoreUrl: url, version: 'stale' })).rejects.toMatchObject({ status: 409 })
  expect(await row()).toEqual(saved)
})

it('hides links from teammates and administrators, even when the file is shared with them', async () => {
  const { link, url } = await manage('POST', { days: 7 })
  await env.DB.prepare("UPDATE workspace_files SET drive_shared=1 WHERE id='video'").run()
  await env.DB.prepare("INSERT INTO file_shares(file_id,member_id,version) VALUES('video','sam','v')").run()
  const admin = (await requireWorkspace(env)).workspace.members.find((m) => m.role === 'admin').id
  for (const who of ['sam', admin]) {
    for (const [method, body] of [
      ['GET'],
      ['POST', { days: 7, version: link.version }],
      ['POST', { restoreUrl: url, version: link.version }],
      ['DELETE'],
    ])
      await expect(manage(method, body, 'video', who)).rejects.toMatchObject({ status: 404 })
    await expect(turnOff(link.version, who)).rejects.toMatchObject({ status: 404 })
  }
  await change({ access: [] })
  await expect(manage('GET')).rejects.toMatchObject({ status: 404 })
  await change({ access: ['Files'] })
  expect(await manage('GET')).toEqual({ link: null })
  expect((await open(origin + '/api/files/video/link')).status).toBe(401)
})

it('logs no address, token or digest', async () => {
  const logs = ['log', 'info', 'warn', 'error', 'debug'].map((name) =>
    vi.spyOn(console, name).mockImplementation(() => {}),
  )
  const { link, url } = await legacy()
  await manage('POST', { restoreUrl: url, version: link.version })
  await manage('POST', { restoreUrl: url + 'x', version: link.version }).catch(() => {})
  await env.DB.prepare("UPDATE file_links SET iv='!', ciphertext='!'").run()
  expect(await manage('GET')).toEqual({ link })
  await open(url)
  for (const log of logs) expect(log).not.toHaveBeenCalled()
})
