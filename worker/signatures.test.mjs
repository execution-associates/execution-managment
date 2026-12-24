import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Miniflare } from 'miniflare'
import { degrees, PDFDocument, StandardFonts } from 'pdf-lib'
import { localFiles, openDatabase } from '../vm/storage.mjs'
import { permissions, personalTools } from '../src/mcp-policy'
import { officeFile } from '../src/modules/office-format'
import runtime from './runtime'
import { digest } from './http'
import { initializeWorkspace, mutateWorkspace } from './platform'
import { ProviderError } from './providers'
import { sha256 } from './sign-store'

const origin = 'https://crm.example.org'
const ASSETS = {
  fetch: async (request) => {
    const name = new URL(request.url).pathname
    return /^\/fonts\/[\w-]+\.ttf$/.test(name)
      ? new Response(readFileSync('public' + name))
      : new Response('', { status: 404 })
  },
}
const person = (id, access, role = 'member') => ({
  id,
  name: id[0].toUpperCase() + id.slice(1),
  email: id + '@example.org',
  role,
  quotaGB: 1,
  active: true,
  access,
})
const drawn = {
  kind: 'drawn',
  strokes: [
    [10, 40, 60, 10, 90, 50, 140, 20],
    [20, 60, 150, 62],
  ],
}
const typed = (text) => ({ kind: 'typed', text })

async function contract(pages = 2, rotate = 0) {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage([612, 792])
    page.drawText('Made-up agreement, page ' + (i + 1), { x: 72, y: 700, size: 12, font })
    page.setRotation(degrees(rotate))
  }
  return doc.save()
}

describe.each(['VM SQLite', 'Cloudflare D1 and R2'])('Signing on %s', (adapter) => {
  let env, dir, mf, mail
  beforeAll(async () => {
    env = {
      ASSETS,
      PUBLIC_URL: origin,
      INBOX_SEND_DOMAIN: 'example.org',
      EMAIL_FROM: 'crm@example.org',
      CREDENTIALS_KEY: 'a'.repeat(64),
      EMAIL: { send: (message) => deliver(message) },
    }
    if (adapter === 'VM SQLite') {
      dir = mkdtempSync(join(tmpdir(), 'crm-sign-'))
      Object.assign(env, { DB: openDatabase(dir), FILES: localFiles(dir) })
    } else {
      mf = new Miniflare({
        enableDevRegistry: false,
        telemetry: { enabled: false },
        workers: [
          {
            config: {
              name: 'sign-test',
              compatibilityDate: '2026-12-01',
              manifest: {
                mainModule: 'worker.js',
                modules: {
                  'worker.js': { type: 'esm', contents: 'export default {fetch(){return new Response()}}' },
                },
              },
              env: { DB: { type: 'd1', id: 'sign-test' }, FILES: { type: 'r2', name: 'sign-test' } },
            },
          },
        ],
      })
      Object.assign(env, { DB: await mf.getD1Database('DB'), FILES: await mf.getR2Bucket('FILES') })
      const statements = readdirSync('migrations')
        .filter((name) => name.endsWith('.sql'))
        .sort()
        .flatMap((name) => readFileSync('migrations/' + name, 'utf8').split(';'))
        .filter((sql) => sql.trim())
      await env.DB.batch(statements.map((sql) => env.DB.prepare(sql)))
    }
    await initializeWorkspace(env)
    const state = await mutateWorkspace(env, (ws) => ({
      company: 'Harborlight Events Co.',
      members: [
        ...ws.members,
        person('alex', ['Files', 'Inbox', 'Contacts', 'Pipeline'], 'manager'),
        person('sam', ['Files']),
        person('pat', ['Contacts']),
      ],
    }))
    for (const m of state.workspace.members)
      await env.DB.prepare(
        "INSERT INTO member_sessions(token_hash,member_id,member_email,created_at,expires_at) VALUES(?,?,?,'2020-01-01T00:00:00.000Z','2099-01-01T00:00:00.000Z')",
      )
        .bind(await digest(token(m.id)), m.id, m.email)
        .run()
  }, 30_000)
  afterAll(async () => {
    await mf?.dispose()
    if (dir) {
      env.DB.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
  let deliver
  beforeEach(async () => {
    mail = []
    deliver = async (message) => {
      mail.push(message)
      return { messageId: crypto.randomUUID() }
    }
    await env.DB.prepare('UPDATE sign_mail SET created_at=0').run()
  })
  const token = (id) => (id + '-session-').padEnd(43, 'x')
  const call = (path, who, init = {}) =>
    runtime.fetch(
      new Request(origin + '/api/' + path, {
        ...init,
        headers: {
          origin,
          ...(who ? { cookie: 'execution_session=' + token(who) } : {}),
          'cf-connecting-ip': '203.0.113.9',
          'user-agent': 'Test browser',
          ...init.headers,
        },
      }),
      env,
      {},
    )
  const post = async (path, body, who = 'alex') => {
    const response = await call(path, who, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { status: response.status, ...(await response.json()) }
  }
  const get = async (path, who = 'alex') => (await call(path, who)).json()
  const signer = (link, action, body = {}) => post('sign', { token: link, action, ...body }, null)
  async function upload(bytes, name = 'Agreement.pdf', shared = false, who = 'alex') {
    const form = new FormData()
    form.append('file', new File([bytes], name, { type: 'application/pdf' }))
    form.append('shared', String(shared))
    const response = await call('files', who, { method: 'POST', body: form })
    return (await response.json()).file.id
  }
  const link = (address, from = mail) =>
    from
      .findLast((m) => m.to === address && m.text.includes('/sign.html#'))
      .text.match(/sign\.html#([\w-]{43})/)[1]
  const field = (signerId, kind, y, page = 0) => ({ signerId, kind, page, x: 0.1, y, w: 0.3, h: 0.04 })
  async function draft(options = {}) {
    const { id } = await post('signatures', { fileId: options.fileId ?? (await upload(await contract())) })
    const current = await get('signatures/' + id)
    const saved = await post('signatures/' + id, {
      action: 'save',
      revision: current.revision,
      title: 'Tidepool agreement',
      message: 'Please sign by Friday.',
      days: 14,
      ordered: false,
      shared: false,
      signers: [
        { id: 'a', name: 'Juniper Mills', email: 'juniper@client.test' },
        { id: 'b', name: 'Alex Morgan', email: 'alex@example.org' },
      ],
      fields: [
        field('a', 'signature', 0.5, 1),
        field('a', 'name', 0.56, 1),
        field('a', 'title', 0.62, 1),
        field('a', 'date', 0.68, 1),
        field('b', 'signature', 0.8, 1),
      ],
      ...options.save,
    })
    expect(saved.error).toBeUndefined()
    return saved
  }
  const sendDraft = (d) => post('signatures/' + d.id, { action: 'send', revision: d.revision })
  async function signAs(address, body = {}) {
    const t = link(address)
    const view = await signer(t, 'view')
    await signer(t, 'consent', { agree: true })
    return signer(t, 'sign', {
      hash: view.hash,
      name: view.me.name,
      title: 'Owner',
      mark: typed(view.me.name),
      timeZone: 'America/Los_Angeles',
      ...body,
    })
  }

  it('sends private links, records consent and signatures, and files one locked copy for everyone', async () => {
    const original = await contract()
    const d = await draft({ fileId: await upload(original) })
    expect(d.hash).toBe(await sha256(original))
    const sent = await sendDraft(d)
    expect(sent).toMatchObject({ status: 'sent', signers: [{ mail: 'accepted' }, { mail: 'accepted' }] })
    expect(mail.map((m) => [m.from, m.to])).toEqual([
      ['alex@example.org', 'juniper@client.test'],
      ['alex@example.org', 'alex@example.org'],
    ])
    const [first, second] = [link('juniper@client.test'), link('alex@example.org')]
    expect(first).not.toBe(second)
    // Neither the team page nor another signer ever receives a link.
    expect(JSON.stringify(sent)).not.toContain(first)
    const view = await signer(first, 'view')
    expect(view).toMatchObject({
      state: 'sign',
      company: 'Harborlight Events Co.',
      me: { email: 'juniper@client.test' },
    })
    expect(view.fields).toHaveLength(4)
    expect(JSON.stringify(view)).not.toContain('alex-session')
    expect(JSON.stringify(view)).not.toContain(second)
    const shown = await call('sign', null, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: first, action: 'document' }),
    })
    expect(await sha256(new Uint8Array(await shown.arrayBuffer()))).toBe(d.hash)

    const answer = {
      hash: view.hash,
      name: 'Juniper Mills',
      title: 'Owner',
      mark: drawn,
      timeZone: 'America/Los_Angeles',
    }
    expect((await signer(first, 'sign', answer)).error).toMatch(/Agree/)
    expect((await signer(first, 'consent', { agree: false })).status).toBe(400)
    await signer(first, 'consent', { agree: true })
    expect((await signer(first, 'sign', { ...answer, hash: 'f'.repeat(64) })).status).toBe(409)
    expect((await signer(first, 'sign', { ...answer, title: '' })).status).toBe(400)
    expect(
      (await signer(first, 'sign', { ...answer, mark: { kind: 'drawn', strokes: [[1, 1]] } })).status,
    ).toBe(400)
    expect((await signer(first, 'sign', { ...answer, mark: typed('署名') })).error).toMatch(/Draw/)
    expect((await signer(first, 'sign', answer)).state).toBe('signed')
    // The second signer sees the first signature in place.
    expect((await signer(second, 'view')).filled).toHaveLength(4)
    expect((await signAs('alex@example.org')).state).toBe('completed')

    const done = await get('signatures/' + d.id)
    expect(done).toMatchObject({ status: 'completed' })
    const juniper = done.signers.find((s) => s.name === 'Juniper Mills').id
    const events = done.events.filter((e) => e.signerId === juniper)
    expect(events.map((e) => e.kind)).toEqual(['emailed', 'opened', 'consented', 'signed'])
    expect(events[3]).toMatchObject({ ip: '203.0.113.9', agent: 'Test browser' })
    expect(events[3].detail).toContain(d.hash)
    const copies = mail.filter((m) => m.subject.startsWith('Completed'))
    expect(copies.map((m) => m.to)).toEqual(['juniper@client.test', 'alex@example.org', 'alex@example.org'])
    const bytes = Buffer.from(copies[0].attachments[0].content, 'base64')
    expect(await sha256(new Uint8Array(bytes))).toBe(done.finalHash)
    expect((await PDFDocument.load(bytes)).getPageCount()).toBeGreaterThan(2)
    const stored = await call('files/' + done.finalFileId, 'alex')
    expect(await sha256(new Uint8Array(await stored.arrayBuffer()))).toBe(done.finalHash)
    expect((await call('files/' + done.finalFileId, 'alex', { method: 'DELETE' })).status).toBe(409)
    // A finished document cannot be signed, declined, cancelled or edited again.
    expect((await signer(first, 'decline')).status).toBe(409)
    expect((await post('signatures/' + d.id, { action: 'cancel' })).status).toBe(409)
    expect((await post('signatures/' + d.id, { action: 'discard' })).status).toBe(409)
    expect((await post('signatures/' + d.id, { action: 'verify' })).ok).toBe(true)
  }, 20_000)

  describe('through a personal MCP key', () => {
    async function connect(who, grants) {
      const access = () => call('mcp-access', who).then((r) => r.json())
      if (grants) {
        const path = 'mcp-access?member=' + who
        const { version } = await get(path, 'administrator')
        expect((await post(path, { action: 'grant', version, grants }, 'administrator')).ok).toBe(true)
      }
      const issued = await post('mcp-access', { action: 'issue', version: (await access()).version }, who)
      return issued.token
    }
    const rpc = async (key, method, params) => {
      const response = await runtime.fetch(
        new Request(origin + '/mcp', {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + key,
            'content-type': 'application/json',
            'cf-connecting-ip': '203.0.113.20',
            'user-agent': 'Test agent',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        }),
        env,
        {},
      )
      return response.json()
    }
    const use = async (key, name, args = {}) => {
      const { result, error } = await rpc(key, 'tools/call', { name, arguments: args })
      if (error) return { rpcError: error.message }
      const [content] = result.content
      return content.type === 'resource' ? content.resource : JSON.parse(content.text)
    }
    const all = personalTools.filter((k) => permissions[k].group === 'Signatures')

    it('does everything the web page does, with the same rules', async () => {
      const key = await connect('alex', [...all, 'list_files'])
      const { result } = await rpc(key, 'tools/list')
      expect(result.tools.map((t) => t.name).sort()).toEqual([...all, 'list_files'].sort())
      const fileId = await upload(await contract(), 'By agent.pdf')
      expect((await use(key, 'list_files')).map((f) => f.id)).toContain(fileId)
      const { id } = await use(key, 'prepare_signature_request', { fileId })
      let d = await use(key, 'get_signature_request', { id })
      const pdf = await use(key, 'read_signature_document', { id })
      expect(await sha256(new Uint8Array(Buffer.from(pdf.blob, 'base64')))).toBe(d.hash)
      const save = {
        id,
        title: 'Agent agreement',
        days: 14,
        signers: [{ id: 'a', name: 'Juniper Mills', email: 'juniper@client.test' }],
        fields: [field('a', 'signature', 0.5, 1)],
      }
      expect((await use(key, 'save_signature_draft', { ...save, revision: 'old' })).error).toMatch(/changed/)
      d = await use(key, 'save_signature_draft', { ...save, revision: d.revision })
      expect(d).toMatchObject({ title: 'Agent agreement', status: 'draft' })
      expect(mail).toEqual([])
      const sent = await use(key, 'send_signature_request', { id, revision: d.revision })
      expect(sent).toMatchObject({ status: 'sent', signers: [{ mail: 'accepted' }] })
      expect(sent.events.find((e) => e.kind === 'sent')).toMatchObject({
        detail: 'By Alex, through a connected AI app',
        ip: '203.0.113.20',
        agent: 'Test agent',
      })
      const seen = JSON.stringify([sent, await use(key, 'get_signature_request', { id })])
      expect(seen).not.toContain(link('juniper@client.test'))
      const signerId = sent.signers[0].id
      expect((await use(key, 'remind_signer', { id, signerId })).error).toMatch(/10 minutes/)
      await env.DB.prepare('UPDATE sign_mail SET created_at=0').run()
      expect((await use(key, 'remind_signer', { id, signerId })).status).toBe('sent')
      expect(mail.map((m) => m.to)).toEqual(['juniper@client.test', 'juniper@client.test'])
      expect((await signAs('juniper@client.test')).state).toBe('completed')
      const signed = await use(key, 'read_signature_document', { id, copy: 'signed' })
      const done = await use(key, 'get_signature_request', { id })
      expect(await sha256(new Uint8Array(Buffer.from(signed.blob, 'base64')))).toBe(done.finalHash)
      expect((await use(key, 'check_signature_copies', { id })).ok).toBe(true)
      expect((await use(key, 'list_signature_requests')).requests.map((r) => r.id)).toContain(id)

      const other = await draft()
      await sendDraft(other)
      expect((await use(key, 'cancel_signature_request', { id: other.id })).status).toBe('cancelled')
      const spare = await draft()
      expect((await use(key, 'discard_signature_draft', { id: spare.id })).discarded).toBe(true)
    }, 20_000)

    it('stops at the member’s own access and at a revoked key', async () => {
      const d = await draft()
      const sam = await connect('sam', all)
      expect((await use(sam, 'get_signature_request', { id: d.id })).error).toMatch(/not found/)
      const fileId = await upload(await contract(), 'Sam.pdf', false, 'sam')
      const { id } = await use(sam, 'prepare_signature_request', { fileId })
      const { revision } = await use(sam, 'get_signature_request', { id })
      expect((await use(sam, 'send_signature_request', { id, revision })).error).toMatch(/Inbox/)
      // Sending is not part of a manager's automatic tools.
      const { defaults } = await get('mcp-access')
      expect(defaults).toContain('save_signature_draft')
      for (const name of ['send_signature_request', 'remind_signer', 'cancel_signature_request'])
        expect(defaults).not.toContain(name)
      const { version } = await get('mcp-access', 'sam')
      expect((await post('mcp-access', { action: 'revoke', version }, 'sam')).ok).toBe(true)
      expect((await rpc(sam, 'tools/list')).error).toMatch(/authentication/)
      expect(mail).toEqual([])
    }, 20_000)
  })

  it('emails the next signer only after the previous one signs', async () => {
    const d = await draft({ save: { ordered: true } })
    const sent = await sendDraft(d)
    expect(mail.map((m) => m.to)).toEqual(['juniper@client.test'])
    expect(
      (await post('signatures/' + d.id, { action: 'remind', signerId: sent.signers[1].id })).status,
    ).toBe(400)
    await signAs('juniper@client.test')
    expect(mail.at(-1).to).toBe('alex@example.org')
    expect((await signAs('alex@example.org')).state).toBe('completed')
  }, 20_000)

  it('finishes once when the last two people sign together', async () => {
    const d = await draft()
    await sendDraft(d)
    const states = await Promise.all([signAs('juniper@client.test'), signAs('alex@example.org')])
    expect(states.some((s) => s.state === 'completed')).toBe(true)
    const done = await get('signatures/' + d.id)
    expect(done.events.filter((e) => e.kind === 'completed')).toHaveLength(1)
    expect(mail.filter((m) => m.subject.startsWith('Completed'))).toHaveLength(3)
  }, 20_000)

  it('never changes a sent document and refuses one whose stored bytes changed', async () => {
    const d = await draft()
    const sent = await sendDraft(d)
    expect((await post('signatures/' + d.id, { ...d, action: 'save', revision: sent.revision })).status).toBe(
      409,
    )
    expect((await sendDraft(d)).status).toBe(409)
    const { blob_id } = await env.DB.prepare('SELECT blob_id FROM sign_requests WHERE id=?')
      .bind(d.id)
      .first()
    await env.FILES.put('workspace/' + blob_id, await contract(3))
    const t = link('juniper@client.test')
    expect((await signer(t, 'document')).status).toBe(409)
    await signer(t, 'consent', { agree: true })
    expect((await signer(t, 'sign', { hash: d.hash, name: 'J', title: 'T', mark: drawn })).status).toBe(409)
    expect((await post('signatures/' + d.id, { action: 'verify' })).status).toBe(409)
  }, 20_000)

  it('stops links on cancel, decline and expiry, and tells the sender about a decline', async () => {
    const one = await draft()
    await sendDraft(one)
    const cancelled = link('juniper@client.test')
    expect((await post('signatures/' + one.id, { action: 'cancel' })).status).toBe('cancelled')
    expect(await signer(cancelled, 'view')).toMatchObject({
      state: 'cancelled',
      pages: [],
      fields: [],
      filled: [],
    })
    expect((await signer(cancelled, 'document')).status).toBe(409)

    const two = await draft()
    await sendDraft(two)
    const declined = link('juniper@client.test')
    expect((await signer(declined, 'decline', { reason: 'Wrong percentage' })).state).toBe('declined')
    expect(mail.at(-1)).toMatchObject({ to: 'alex@example.org', subject: 'Declined: Tidepool agreement' })
    expect(
      (await signer(link('alex@example.org', mail.slice(0, -1)), 'consent', { agree: true })).status,
    ).toBe(409)
    expect((await get('signatures/' + two.id)).events.at(-1).detail).toBe('Wrong percentage')

    const three = await draft()
    await sendDraft(three)
    const late = link('juniper@client.test')
    await signer(late, 'consent', { agree: true })
    await env.DB.prepare('UPDATE sign_requests SET expires_at=1 WHERE id=?').bind(three.id).run()
    expect(
      (await signer(late, 'sign', { hash: three.hash, name: 'J', title: 'T', mark: drawn })).status,
    ).toBe(409)
    expect((await signer(late, 'view')).state).toBe('expired')
    expect((await get('signatures/' + three.id)).events.at(-1).kind).toBe('expired')
    for (const bad of ['', 'x', 'x'.repeat(43)]) expect((await signer(bad, 'view')).status).toBe(404)
    expect((await call('sign')).status).toBe(405)
  }, 20_000)

  it('keeps drafts private, follows the shared setting and checks who may send', async () => {
    const d = await draft({ save: { shared: true } })
    expect((await call('signatures/' + d.id, 'sam')).status).toBe(404)
    expect((await call('signatures', 'pat')).status).toBe(403)
    expect((await call('signatures')).status).toBe(401)
    await sendDraft(d)
    expect(await get('signatures/' + d.id, 'sam')).toMatchObject({ own: false, status: 'sent' })
    expect((await post('signatures/' + d.id, { action: 'cancel' }, 'sam')).status).toBe(403)
    const hidden = await draft()
    await sendDraft(hidden)
    expect((await get('signatures', 'sam')).requests.map((r) => r.id)).not.toContain(hidden.id)
    const own = await post(
      'signatures',
      { fileId: await upload(await contract(), 'Mine.pdf', false, 'sam') },
      'sam',
    )
    expect((await get('signatures/' + own.id, 'sam')).blocker).toMatch(/Inbox/)
    expect((await post('signatures/' + own.id, { action: 'send' }, 'sam')).status).toBe(403)
    expect((await post('signatures', { fileId: await upload(await contract()) }, 'sam')).status).toBe(404)
    expect((await post('signatures/' + own.id, { action: 'discard' }, 'sam')).discarded).toBe(true)
  }, 20_000)

  it('checks signers and fields before sending', async () => {
    const signers = [{ id: 'a', name: 'Juniper Mills', email: 'juniper@client.test' }]
    for (const [save, message] of [
      [{ signers: [], fields: [] }, /at least one signer/],
      [{ signers, fields: [] }, /signature field/],
      [
        { signers: [{ ...signers[0], email: 'nope' }], fields: [field('a', 'signature', 0.5)] },
        /valid email/,
      ],
      [{ signers: [{ ...signers[0], name: '' }], fields: [field('a', 'signature', 0.5)] }, /name/],
    ]) {
      const d = await draft({ save })
      expect((await sendDraft(d)).error).toMatch(message)
    }
    const d = await draft()
    const save = (change) => post('signatures/' + d.id, { ...d, action: 'save', ...change })
    expect((await save({ fields: [{ ...d.fields[0], page: 9 }] })).status).toBe(400)
    expect((await save({ fields: [{ ...d.fields[0], x: 0.9 }] })).status).toBe(400)
    expect(
      (await save({ signers: d.signers.map((s) => ({ ...s, email: 'same@client.test' })) })).status,
    ).toBe(400)
    expect((await save({ dealId: 'missing' })).status).toBe(400)
    expect(mail).toEqual([])
  }, 20_000)

  it('retries refused mail, never repeats an unknown outcome and recovers an interrupted finish', async () => {
    const accept = deliver
    deliver = async () => {
      throw new ProviderError('Busy', 503, 'retry')
    }
    const d = await draft()
    expect((await sendDraft(d)).signers[0].mail).toBe('queued')
    deliver = accept
    await env.DB.prepare('UPDATE sign_mail SET due=0 WHERE request_id=?').bind(d.id).run()
    await runtime.scheduled({}, env, {})
    expect(mail.map((m) => m.to).sort()).toEqual(['alex@example.org', 'juniper@client.test'])

    await signAs('juniper@client.test')
    const fonts = env.ASSETS
    let reads = 0
    // The first three fonts check the typed name. The fourth belongs to the final copy.
    env.ASSETS = { fetch: (r) => (++reads > 3 ? new Response('', { status: 500 }) : fonts.fetch(r)) }
    const last = await signAs('alex@example.org')
    env.ASSETS = fonts
    expect(last.state).toBe('signed')
    expect((await get('signatures/' + d.id)).status).toBe('finishing')
    deliver = async () => {
      throw Error('Connection lost')
    }
    await runtime.scheduled({}, env, {})
    expect((await get('signatures/' + d.id)).status).toBe('completed')
    deliver = accept
    mail = []
    await runtime.scheduled({}, env, {})
    expect(mail).toEqual([])
  }, 20_000)

  it('keeps the frozen copy through file cleanup and refuses to send without mail', async () => {
    const d = await draft()
    const { blob_id } = await env.DB.prepare('SELECT blob_id FROM sign_requests WHERE id=?')
      .bind(d.id)
      .first()
    await env.DB.prepare("INSERT INTO file_cleanup(id,delete_after) VALUES(?,'2000')").bind(blob_id).run()
    await runtime.scheduled({}, env, {})
    expect((await call('signatures/' + d.id + '/document', 'alex')).status).toBe(200)
    const { EMAIL } = env
    delete env.EMAIL
    expect((await sendDraft(d)).status).toBe(503)
    env.EMAIL = EMAIL
    expect((await get('signatures/' + d.id)).status).toBe('draft')
  }, 20_000)

  it('prepares documents made in the CRM and refuses files it cannot show faithfully', async () => {
    const word = officeFile('Letter', {
      kind: 'docx',
      paragraphs: [
        { style: 'h1', runs: [{ text: 'Letter of agreement' }] },
        { style: 'p', runs: [{ text: 'Both sides agree to the made-up terms.', bold: true }] },
      ],
    })
    const made = await post('signatures', { fileId: await upload(await word.arrayBuffer(), 'Letter.docx') })
    expect((await get('signatures/' + made.id)).pages).toEqual([{ w: 612, h: 792 }])
    for (const [bytes, name] of [
      ['not a pdf', 'Fake.pdf'],
      ['not a word file', 'Fake.docx'],
      ['text', 'Notes.txt'],
      ['old', 'Old.doc'],
    ])
      expect((await post('signatures', { fileId: await upload(bytes, name) })).status).toBe(415)
    const turned = await draft({ fileId: await upload(await contract(2, 90)) })
    expect(turned.pages[0]).toEqual({ w: 792, h: 612 })
  }, 20_000)
})
