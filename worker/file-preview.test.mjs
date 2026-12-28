import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { localFiles, openDatabase } from '../vm/storage.mjs'
import { canPreview } from '../src/modules/FilePreview'
import app from './index'
import { fileLinkRoute } from './file-links'
import { downloadFile, viewable } from './files'
import { initializeWorkspace, mutateWorkspace, requireWorkspace } from './platform'

const origin = 'https://crm.example.org'
const pdf = '%PDF-1.4 synthetic'
let env, dir
const auth = async (id) => {
  const state = await requireWorkspace(env)
  return { state, member: state.workspace.members.find((m) => m.id === id), sessionHash: id }
}
const get = async (id, query = '', init, who = 'alex') =>
  downloadFile(new Request(origin + '/api/files/' + id + query, init), env, await auth(who), id)

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'file-preview-'))
  env = {
    DB: openDatabase(dir),
    FILES: localFiles(dir),
    ADMIN_EMAIL: 'owner@example.org',
    PUBLIC_URL: origin,
    CREDENTIALS_KEY: 'synthetic'.repeat(4),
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
  for (const [id, type, text] of [
    ['pdf', 'application/pdf', pdf],
    ['html', 'text/html', '<script>alert(1)</script>'],
    ['svg', 'image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg"/>'],
    ['video', 'video/mp4', '0123456789'],
  ]) {
    await env.FILES.put('workspace/' + id, text)
    await env.DB.prepare(
      "INSERT INTO workspace_files(id,name,owner_id,size,media_type,created_at,drive_shared) VALUES(?,?,'alex',?,?,'2026',0)",
    )
      .bind(id, id + '.bin', text.length, type)
      .run()
  }
})
afterEach(() => {
  env.DB.close()
  rmSync(dir, { recursive: true, force: true })
})

it('shows a PDF inline only when a member asks for the preview', async () => {
  const preview = await get('pdf', '?preview=1')
  expect(preview.headers.get('Content-Type')).toBe('application/pdf')
  expect(preview.headers.get('Content-Disposition')).toBe("inline; filename*=UTF-8''pdf.bin")
  expect(preview.headers.get('X-Content-Type-Options')).toBe('nosniff')
  expect(preview.headers.get('Content-Security-Policy')).toBe(
    "default-src 'none'; sandbox; frame-ancestors 'self'",
  )
  expect(await preview.text()).toBe(pdf)
  const part = await get('pdf', '?preview=1', { headers: { Range: 'bytes=0-3' } })
  expect([part.status, part.headers.get('Content-Type'), await part.text()]).toEqual([
    206,
    'application/pdf',
    '%PDF',
  ])
  for (const query of ['', '?download=1', '?preview=1&download=1']) {
    const response = await get('pdf', query)
    expect(response.headers.get('Content-Type')).toBe('application/octet-stream')
    expect(response.headers.get('Content-Disposition')).toMatch(/^attachment/)
    await response.body.cancel()
  }
})

it('never previews active content or files the member cannot open', async () => {
  for (const id of ['html', 'svg']) {
    const response = await get(id, '?preview=1')
    expect(response.headers.get('Content-Type')).toBe('application/octet-stream')
    expect(response.headers.get('Content-Disposition')).toMatch(/^attachment/)
    await response.body.cancel()
  }
  await expect(get('pdf', '?preview=1', undefined, 'sam')).rejects.toMatchObject({ status: 404 })
  expect((await app.fetch(new Request(origin + '/api/files/pdf?preview=1'), env)).status).toBe(401)
})

it('keeps PDFs on public links as downloads', async () => {
  const request = new Request(origin + '/api/files/pdf/link', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ days: 7 }),
  })
  const { url } = await (await fileLinkRoute(request, env, await auth('alex'), 'pdf')).json()
  const response = await app.fetch(new Request(url + '/file?preview=1'), env)
  expect(response.headers.get('Content-Type')).toBe('application/octet-stream')
  expect(response.headers.get('Content-Disposition')).toMatch(/^attachment/)
  await response.body.cancel()
})

it('offers a preview for exactly the types the server shows inline, plus PDF', () => {
  const types = [
    ...['png', 'jpeg', 'gif', 'webp', 'avif', 'svg+xml', 'heic'].map((t) => 'image/' + t),
    ...['mpeg', 'mp4', 'ogg', 'wav', 'x-m4a', 'x-wav'].map((t) => 'audio/' + t),
    ...['mp4', 'webm', 'quicktime'].map((t) => 'video/' + t),
    'text/html',
    'application/xhtml+xml',
    'application/octet-stream',
    'constructor',
  ]
  for (const type of types) expect([type, canPreview({ type })]).toEqual([type, viewable(type)])
  expect(canPreview({ type: 'application/pdf' })).toBe(true)
  expect(viewable('application/pdf')).toBe(false)
})
