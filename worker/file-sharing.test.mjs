import { beforeEach, afterEach, it, expect } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../vm/storage.mjs'
import { initializeWorkspace, requireWorkspace, mutateWorkspace, fullSnapshot } from './platform'
import { fileSharing } from './file-sharing'
import { listFiles } from './file-catalog'
import { driveRoute } from './drive'
import { downloadFile } from './files'

let env, dir, owner
const person = (id, access = ['Files']) => ({
  id,
  name: id,
  email: id + '@example.org',
  role: 'member',
  quotaGB: 1,
  active: true,
  access,
})
const request = (body, path = '') =>
  new Request(
    'https://crm.example.org/api/files' + path,
    body
      ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      : {},
  )
async function auth(id = owner) {
  const state = await requireWorkspace(env)
  return { state, member: state.workspace.members.find((m) => m.id === id), sessionHash: id }
}
async function share(ids, team = false, id = 'original', actor = owner, revision) {
  const context = await auth(actor)
  return fileSharing(request({ ids, team, revision: revision ?? context.state.revision }), env, context, id)
}
async function list(id, query = '') {
  return (await listFiles(env, await auth(id), request(undefined, query))).json()
}
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'file-sharing-'))
  env = {
    DB: openDatabase(dir),
    ADMIN_EMAIL: 'owner@example.org',
    FILES: { get: async () => ({ body: new Response('read').body, size: 4 }) },
  }
  owner = (await initializeWorkspace(env)).workspace.members[0].id
  const state = await mutateWorkspace(env, (ws) => ({
    members: [...ws.members, person('alex'), person('sam'), person('pat', [])],
  }))
  for (const m of state.workspace.members)
    await env.DB.prepare(
      "INSERT INTO member_sessions(token_hash,member_id,member_email,created_at,expires_at) VALUES(?,?,?,'2020','2099')",
    )
      .bind(m.id, m.id, m.email)
      .run()
  for (const [id, flag] of [
    ['original', 0],
    ['mail', null],
  ]) {
    await env.DB.prepare(
      "INSERT INTO workspace_files(id,name,owner_id,size,media_type,created_at,drive_shared) VALUES(?,?,?,4,'text/plain','2000',?)",
    )
      .bind(id, id + '.txt', owner, flag)
      .run()
  }
})
afterEach(() => {
  env.DB.close()
  rmSync(dir, { recursive: true, force: true })
})

it('keeps selected people separate from Team folders, protects mail and checks old editor versions', async () => {
  const settings = await (await fileSharing(request(), env, await auth(), 'original')).json()
  expect(settings.people.map((p) => p.id)).toEqual(['alex', 'sam'])
  for (const ids of [['pat'], [owner], ['alex', 'alex'], ['missing']])
    await expect(share(ids)).rejects.toMatchObject({ status: 400 })
  await expect(share(['alex'], true)).rejects.toMatchObject({ status: 400 })
  await expect(share(['alex'], false, 'mail')).rejects.toMatchObject({ status: 404 })
  const version = async () =>
    (await downloadFile(request(), env, await auth(), 'original')).headers.get('X-File-Version')
  const initial = await version()
  await share(['alex'])
  expect(await version()).not.toBe(initial)
  await expect(share([], true, 'original', owner, settings.revision)).rejects.toMatchObject({ status: 409 })
  await expect(share([], true, 'original', 'alex')).rejects.toMatchObject({ status: 404 })
  expect((await list('alex')).files).toMatchObject([{ id: 'original', limited: true, shared: false }])
  expect((await list('sam')).files).toEqual([])
  const alex = await auth('alex')
  const star = { action: 'file', fileId: 'original', folderId: '', starred: true }
  await driveRoute(request(star), env, alex)
  expect((await (await driveRoute(request(), env, alex)).json()).items).toHaveLength(1)
  expect((await (await driveRoute(request(undefined, '?space=team'), env, alex)).json()).items).toHaveLength(
    0,
  )
  await share(['sam'])
  await expect(downloadFile(request(), env, alex, 'original')).rejects.toMatchObject({ status: 404 })
  expect((await list('alex')).files).toEqual([])
  expect((await list('sam')).files).toHaveLength(1)
  await share([], true)
  expect((await list('alex')).files[0].shared).toBe(true)
  await share([])
  expect((await list('sam')).files).toEqual([])
})

it('finds a restricted file beyond both preview and catalog page boundaries', async () => {
  await env.DB.prepare(
    "WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<251) INSERT INTO workspace_files(id,name,owner_id,size,media_type,created_at,drive_shared) SELECT 'f'||n,'other.txt',?,4,'text/plain','2020',1 FROM ids",
  )
    .bind(owner)
    .run()
  await share(['alex'])
  const ctx = await auth('alex')
  expect((await fullSnapshot(env, ctx.state, ctx.member)).fileCount).toBe(252)
  const { more } = await list('alex')
  expect((await list('alex', '?before=' + more)).files.at(-1)).toMatchObject({
    id: 'original',
    limited: true,
  })
  await expect(list('sam', '?id=original')).rejects.toMatchObject({ status: 404 })
  expect((await list('alex', '?id=original')).file.limited).toBe(true)
})
it('clears named grants after loss of access, account reassignment or file deletion', async () => {
  const update = (patch) =>
    mutateWorkspace(env, (ws) => ({
      members: ws.members.map((m) => (m.id === 'alex' ? { ...m, ...patch } : m)),
    }))
  await share(['alex', 'sam'])
  await update({ access: [] })
  await update({ access: ['Files'] })
  expect((await list('alex')).files).toEqual([])
  expect((await list('sam')).files).toHaveLength(1)
  await share(['alex', 'sam'])
  await update({ email: 'new@example.org' })
  expect((await list('alex')).files).toEqual([])
  await env.DB.prepare("DELETE FROM workspace_files WHERE id='original'").run()
  expect(await env.DB.prepare('SELECT 1 FROM file_shares').first()).toBeNull()
})
