import { afterEach, beforeEach, expect, it } from 'vitest'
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
const manage = async (method, body, id = 'video', who = 'alex') =>
  (
    await fileLinkRoute(
      new Request(origin + '/api/files/' + id + '/link', {
        method,
        ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
      }),
      env,
      await auth(who),
      id,
    )
  ).json()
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
  env.DB.close()
  rmSync(dir, { recursive: true, force: true })
})

it('plays a linked video without a session and stores only the digest of its address', async () => {
  expect(await manage('GET')).toEqual({ link: null })
  const { url, link } = await manage('POST', { days: 7 })
  expect(url).toMatch(/^https:\/\/crm\.example\.org\/share\/[\w-]{43}$/)
  expect(link.expiresAt - link.createdAt).toBe(7 * 86400_000)
  expect(await manage('GET')).toEqual({ link })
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
  const second = (await manage('POST', { days: 7 })).url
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
