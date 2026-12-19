import * as Fx from './effects'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { localFiles, openDatabase } from '../vm/storage.mjs'
import { emptyWorkspace } from '../src/model'
import { officeFile } from '../src/modules/office-format'
import { requireWorkspace } from './platform'
import { usedBytes } from './storage-quota'
import { downloadFile, deleteFile, pruneFiles, replaceFile, uploadFile } from './files'
import { sendMail } from './mail'
import { driveRoute } from './drive'

const url = 'https://crm.example.com/api/files'
const owner = {
  id: 'alice',
  email: 'alice@example.com',
  name: 'Alice',
  role: 'member',
  access: ['Files', 'Inbox'],
  active: true,
  quotaGB: 1,
}
const teammate = { ...owner, id: 'administrator', role: 'admin', email: 'admin@example.com' }
let dir, env

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'crm-test-file-'))
  env = {
    DB: openDatabase(dir),
    FILES: localFiles(dir),
    INBOX_SEND_DOMAIN: 'example.com',
    EMAIL: { send: vi.fn().mockResolvedValue({ messageId: 'fixture' }) },
  }
  await env.DB.prepare("INSERT INTO workspace_state VALUES(1,?,0,'','')")
    .bind(
      JSON.stringify({
        ...emptyWorkspace(),
        members: [owner, teammate],
      }),
    )
    .run()
  await env.DB.prepare(
    "INSERT INTO member_sessions(token_hash,member_id,member_email,created_at,expires_at) VALUES('test',?,?,'','2099-01-01')",
  )
    .bind(owner.id, owner.email)
    .run()
})
afterEach(() => {
  env.DB.close()
  rmSync(dir, { recursive: true, force: true })
})

const auth = async (member = owner) => ({ member, state: await requireWorkspace(env), sessionHash: 'test' })
const doc = (text = 'hello') =>
  officeFile('Notes', { kind: 'docx', paragraphs: [{ style: 'p', runs: [{ text }] }] })
const sheet = (value = '100') => officeFile('Pricing', { kind: 'xlsx', cells: { A1: value } })
function post(file, id, revision, version) {
  const body = new FormData()
  body.append('file', file)
  body.append('shared', String(!id))
  if (revision !== undefined) body.append('expectedRevision', String(revision))
  if (version !== undefined) body.append('expectedVersion', version)
  return new Request(url + (id ? '/' + id + '/replace' : ''), { method: 'POST', body })
}
async function upload(file) {
  return (await Fx.run(uploadFile(post(file), env, await auth()))).json()
}
async function replace({ file, revision }, value, member = owner) {
  return (await Fx.run(replaceFile(post(value, file.id, revision), env, await auth(member), file.id))).json()
}
async function read(file, member = owner) {
  return (
    await Fx.run(downloadFile(new Request(url + '/' + file.id), env, await auth(member), file.id))
  ).arrayBuffer()
}
const deletion = (id, revision) =>
  new Request(url + '/' + id + '?expectedRevision=' + revision, { method: 'DELETE' })
async function recovery(file, action, id, member = owner) {
  const request = new Request(
    'https://crm.example.com/api/drive?space=recovery' + (file ? '&file=' + file : ''),
    action
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, id }),
        }
      : {},
  )
  return (
    await Fx.run(driveRoute(request, env, {
      ...(await auth(member)),
      sessionHash: member === owner ? 'test' : 'admin',
    }))
  ).json()
}

it('allows independent tabs to save different files and protects same-size revisions', async () => {
  const first = await upload(doc('one'))
  const second = await upload(sheet())
  const id = first.file.id
  const current = await Fx.run(downloadFile(new Request(url + '/' + id), env, await auth(), id))
  expect(current.headers.get('X-File-Version')).toEqual(first.fileVersion)
  await current.arrayBuffer()
  const update = await Fx.run(replaceFile(
    post(doc('two'), id, first.revision, first.fileVersion),
    env,
    await auth(),
    id,
  ))
  const latest = await update.json()
  expect(latest.fileVersion).not.toEqual(first.fileVersion)
  await expect(
    Fx.run(replaceFile(post(doc('six'), id, latest.revision, first.fileVersion), env, await auth(), id)),
  ).rejects.toMatchObject({ status: 409 })
  expect(
    (
      await Fx.run(replaceFile(
        post(sheet('111'), second.file.id, second.revision, second.fileVersion),
        env,
        await auth(),
        second.file.id,
      ))
    ).ok,
  ).toBe(true)
})

it.each([
  ['docx', doc],
  ['xlsx', sheet],
])('replaces %s in place, preserves visibility and cleans retired versions only', async (_, make) => {
  const first = await upload(make('123'))
  const next = make('2026')
  const updated = await replace(first, next)
  expect(updated.revision).toBe(first.revision + 1)
  expect(updated.file).toEqual({ ...first.file, size: next.size })
  expect(updated.workspace.files).toEqual([updated.file])
  expect(await usedBytes(env, owner.id)).toBe(first.file.size + next.size)
  expect(await read(updated.file, teammate)).toEqual(await next.arrayBuffer())
  await expect(replace(first, make('late'))).rejects.toMatchObject({ status: 409 })
  const { id } = updated.file
  const latest = await replace(updated, make('3000'))
  const stored = await env.DB.prepare('SELECT blob_id FROM workspace_files WHERE id=?').bind(id).first()
  await env.DB.prepare("INSERT INTO file_cleanup VALUES(?, '')").bind(stored.blob_id).run()
  await Fx.run(pruneFiles(env))
  expect((await recovery(id)).items).toHaveLength(2)
  expect(await read(latest.file)).toEqual(await make('3000').arrayBuffer())
  await expect(Fx.run(deleteFile(env, await auth(), id, deletion(id, first.revision)))).rejects.toMatchObject({
    status: 409,
  })
  await expect(Fx.run(deleteFile(env, await auth(), id))).rejects.toMatchObject({ status: 409 })
  await Fx.run(deleteFile(env, await auth(), id, deletion(id, latest.revision)))
  await expect(read(latest.file)).rejects.toMatchObject({ status: 404 })
  const trash = (await recovery()).items[0]
  expect(trash.fileId).toBe(id)
  await recovery(null, 'purge', trash.id)
  await Fx.run(pruneFiles(env))
  expect(await env.FILES.get('workspace/' + stored.blob_id)).toBeNull()
  expect(await usedBytes(env, owner.id)).toBe(0)
})

it('blocks non-owners, non-office files, invalid content, mismatched types and missing revisions', async () => {
  const file = await upload(doc())
  await expect(replace(file, doc(), teammate)).rejects.toMatchObject({ status: 404 })
  await expect(replace(file, sheet())).rejects.toMatchObject({ status: 415 })
  await expect(replace({ ...file, revision: undefined }, doc())).rejects.toMatchObject({ status: 409 })
  await expect(replace(file, new File(['junk'], 'x.docx', { type: doc().type }))).rejects.toMatchObject({
    status: 415,
  })
  const plain = await upload(new File(['test'], 'test.txt', { type: 'text/plain' }))
  await expect(replace(plain, doc())).rejects.toMatchObject({ status: 415 })
  await expect(replace({ ...file, file: { id: 'original-message' } }, doc())).rejects.toMatchObject({
    status: 404,
  })
  expect(await read(file.file)).toEqual(await doc().arrayBuffer())
})

it('charges for version history and preserves the old file when storage is full', async () => {
  const file = await upload(doc())
  await env.DB.prepare(
    "INSERT INTO workspace_files(id, owner_id, name, media_type, size, created_at) VALUES ('other', ?, 'full','text/plain',?, '')",
  )
    .bind(owner.id, 1024 ** 3 - file.file.size)
    .run()
  await expect(replace(file, doc('a'.repeat(100)))).rejects.toMatchObject({ status: 413 })
  await expect(replace(file, doc('a'))).rejects.toMatchObject({ status: 413 })
  expect(await read(file.file)).toEqual(await doc().arrayBuffer())
  await env.DB.prepare("DELETE FROM workspace_files WHERE id='other'").run()
  const updated = await replace(file, doc('a'))
  expect(await read(updated.file)).toEqual(await doc('a').arrayBuffer())
})

it('pins the latest bytes upon send and protects historical Sent copies', async () => {
  const latest = doc('version two')
  const file = await replace(await upload(doc()), latest)
  const request = new Request('https://crm.example.com/api/mail/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      to: 'test@example.org',
      body: 'Here you go',
      subject: 'Attachment',
      requestId: crypto.randomUUID(),
      fileIds: [file.file.id],
    }),
  })
  await Fx.run(sendMail(request, env, await auth()))
  const content = env.EMAIL.send.mock.calls[0][0].attachments[0].content
  expect(Buffer.from(content, 'base64')).toEqual(Buffer.from(await latest.arrayBuffer()))
  await expect(replace(file, doc('edited'))).rejects.toMatchObject({
    status: 409,
    message: expect.stringContaining('Save a copy'),
  })
  await env.DB.prepare('DELETE FROM inbox_mail_deliveries').run()
  await expect(replace(file, doc('edited'))).rejects.toMatchObject({ status: 409 })
  const id = file.file.id
  await expect(
    Fx.run(deleteFile(env, await auth(), id, deletion(id, (await auth()).state.revision))),
  ).rejects.toMatchObject({ status: 409, message: expect.stringContaining('attached') })
})

it('restores private copies, rejects stale receipts and keeps history owner-only', async () => {
  await env.DB.prepare("INSERT INTO member_sessions VALUES('admin',?,?,'','2099',NULL)")
    .bind(teammate.id, teammate.email)
    .run()
  const update = await replace(await upload(doc('first')), doc('last'))
  const id = update.file.id
  const receipt = (await recovery(id)).items[0]
  expect((await recovery(id, null, null, teammate)).items).toEqual([])
  await expect(recovery(null, 'restore', receipt.id, teammate)).rejects.toMatchObject({ status: 404 })
  const copy = (await recovery(null, 'restore', receipt.id)).file
  expect(copy.name).toEqual('Recovered Notes.docx')
  expect(copy.shared).toBe(false)
  expect(copy.id).not.toBe(id)
  expect(await read(copy)).toEqual(await doc('first').arrayBuffer())
  expect(await read(update.file)).toEqual(await doc('last').arrayBuffer())
  await expect(recovery(null, 'restore', receipt.id)).rejects.toMatchObject({ status: 404 })
  await Fx.run(deleteFile(env, await auth(), id, deletion(id, (await auth()).state.revision)))
  const trash = (await recovery()).items[0]
  await expect(recovery(null, 'purge', trash.id, teammate)).rejects.toMatchObject({ status: 404 })
  const restored = (await recovery(null, 'restore', trash.id)).file
  await expect(read(restored, teammate)).rejects.toMatchObject({ status: 404 })
  expect(await read(restored)).toEqual(await doc('last').arrayBuffer())
})

it('caps history at twenty and expires old objects without touching live files', async () => {
  let latest = await upload(sheet())
  for (let i = 1; i <= 22; i++) latest = await replace(latest, sheet(String(i)))
  expect((await recovery(latest.file.id)).items).toHaveLength(20)
  await env.DB.prepare('UPDATE file_recovery SET expires_at=1').run()
  await Fx.run(pruneFiles(env))
  expect(await usedBytes(env, owner.id)).toEqual(latest.file.size)
  expect(await read(latest.file)).toEqual(await sheet('22').arrayBuffer())
})

it('rolls back a staged replacement if a mail claim wins the race', async () => {
  const file = await upload(doc())
  const put = env.FILES.put
  let staged
  env.FILES.put = async (key, value) => {
    staged = key
    await put(key, value)
    await env.DB.prepare(
      `INSERT INTO inbox_mail_deliveries(member_id,request_id,message_id,payload_hash,status,created_at,file_ids)
      VALUES('other','request','message','hash','sending',123,?)`,
    )
      .bind(JSON.stringify([file.file.id]))
      .run()
  }
  await expect(replace(file, doc('overtaken'))).rejects.toMatchObject({ status: 409 })
  expect(await env.FILES.get(staged)).toBeNull()
  expect(await read(file.file)).toEqual(await doc().arrayBuffer())
  expect((await requireWorkspace(env)).revision).toBe(file.revision)
})
