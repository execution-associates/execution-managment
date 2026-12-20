import { build } from 'esbuild'
import { Miniflare } from 'miniflare'
import { officeFile } from '../src/modules/office-format'
import { beforeAll, afterAll, expect, it } from 'vitest'
const origin = 'https://crm-demo.execution.associates'
let mf
beforeAll(async () => {
  const result = await build({
    stdin: {
      contents: `
 import demo,{DemoRoom} from './hosted-demo/worker.mjs'
 export {DemoRoom}
 export default {fetch(request,env){return demo.fetch(request,{...env,DEMO_PASSWORD:"synthetic-test-only",SESSION_KEY:"00000000000000000000000000000000",ATTEMPTS:{limit:async()=>({success:true})}})}}
 `,
      resolveDir: process.cwd(),
    },
    bundle: true,
    loader: { '.sql': 'text' },
    write: false,
    format: 'esm',
    external: ['cloudflare:workers'],
  })
  mf = new Miniflare({
    enableDevRegistry: false,
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          name: 'hosted-check',
          compatibilityDate: '2026-12-01',
          manifest: {
            mainModule: 'worker.js',
            modules: { 'worker.js': { type: 'esm', contents: result.outputFiles[0].text } },
          },
          exports: { DemoRoom: { type: 'durable-object', storage: 'sqlite' } },
          env: {
            SESSION_KEY: { type: 'text', value: '00000000000000000000000000000000' },
            ROOMS: { type: 'durable-object', worker: 'hosted-check', exportName: 'DemoRoom' },
          },
        },
      },
    ],
  })
}, 30000)
afterAll(async () => await mf?.dispose())
const get = (path, cookie = '', body, extra = {}) =>
  mf.dispatchFetch(origin + path, {
    method: body ? 'POST' : 'GET',
    headers: { cookie, origin, 'Content-Type': 'application/json', ...extra },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  })
const login = async (password = 'synthetic-test-only', section = '') =>
  mf.dispatchFetch(origin + '/demo/login', {
    method: 'POST',
    body: new URLSearchParams({ password, section }).toString(),
    headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
    redirect: 'manual',
  })
async function visitor() {
  const r = await login()
  expect(r.status).toBe(303)
  return r.headers.get('set-cookie').split(';')[0]
}
it('only opens the chosen demo screen and preserves that choice on a password error', async () => {
  const page = await (await get('/')).text()
  expect(page).toContain('Harborlight')
  expect(page).toContain('value="Overview" checked')
  const failed = await login('secret-that-must-not-be-echoed', 'Pipeline')
  expect(failed.status).toBe(401)
  const retry = await failed.text()
  expect(retry).toContain('value="Pipeline" checked')
  expect(retry).not.toContain('secret-that-must-not-be-echoed')
  for (const [choice, target] of [
    ['Inbox', '/#Inbox'],
    ['Pipeline', '/#Pipeline'],
    ['Overview', '/'],
    ['//example.org', '/'],
    ['constructor', '/'],
  ]) {
    const response = await login(undefined, choice)
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe(target)
  }
})
it('gates the actual workspace, scopes MCP per session and revokes it at logout', async () => {
  const gate = await get('/')
  expect(gate.status).toBe(200)
  // A no-referrer policy can turn a browser form POST's Origin into "null".
  expect(gate.headers.get('Referrer-Policy')).toBe('same-origin')
  expect(await gate.text()).not.toContain('name="referrer"')
  expect((await login('wrong')).status).toBe(401)
  expect((await get('/api/workspace')).status).toBe(401)
  const a = await visitor(),
    b = await visitor()
  expect((await get('/api/updates', a)).status).toBe(403)
  expect((await get('/api/updates', a, { action: 'check' })).status).toBe(403)
  const res = await get('/api/workspace', a)
  if (res.status !== 200) throw Error((await res.text()).slice(0, 600))
  expect(res.status).toBe(200)
  const first = await res.json()
  expect(first.workspace.contacts.length).toBe(24)
  expect(first.workspace.deals.length).toBe(18)
  expect(first.workspace.projects.length).toBe(4)
  expect((await (await get('/api/mail/count', a)).json()).unread).toBeGreaterThan(0)
  expect((await get('/api/providers/configure', a, {})).status).toBe(403)
  expect((await get('/api/mail/send', a, {})).status).toBe(403)
  expect((await get('/api/assistant', a, {})).status).toBe(403)
  expect((await get('/api/website/github', a, {})).status).toBe(403)
  expect((await get('/api/social/media', a, {})).status).toBe(403)
  expect((await get('/api/voice', a, {})).status).toBe(403)
  const token = (await (await get('/demo/connect', a)).text()).match(/readonly value="([^"]+)"/)[1]
  const mcp = (name, params = {}) =>
    get('/mcp', '', { jsonrpc: '2.0', id: 1, method: name, params }, { Authorization: 'Bearer ' + token })
  const tools = await (await mcp('tools/list')).json()
  expect(tools.result.tools.map((t) => t.name)).toContain('studio_read')
  expect((await get('/api/workspace', '__Host-exa-demo=' + token)).status).toBe(401)
  const code = crypto.randomUUID()
  const ask = await get('/api/assistant/pair', a, {
    action: 'ask',
    message: 'Try a test pipeline.',
    code,
    section: 'Overview',
  })
  expect(ask.status).toBe(200)
  const info = await (await mcp('tools/call', { name: 'studio_read', arguments: { code } })).json()
  expect(JSON.stringify(info)).toContain('Try a test pipeline')
  const save = await mf.dispatchFetch(origin + '/api/workspace', {
    method: 'PUT',
    headers: { origin, cookie: a, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      workspace: { ...first.workspace, company: 'Test isolation' },
      revision: first.revision,
    }),
  })
  expect(save.status).toBe(200)
  expect((await (await get('/api/workspace', b)).json()).workspace.company).not.toBe('Test isolation')
  expect((await get('/api/logout', a, {})).status).toBe(200)
  expect((await mcp('tools/list')).status).toBe(401)
  expect((await get('/api/workspace', a)).status).toBe(401)
}, 30000)

it('reclaims purged blobs before the next upload in a room without cron', async () => {
  const cookie = await visitor()
  const headers = { cookie, origin }
  const payload = new FormData()
  payload.append('file', new Blob([new Uint8Array(1024 * 1024)]), 'one.bin')
  const form = new Response(payload)
  const body = await form.arrayBuffer()
  const upload = () =>
    mf.dispatchFetch(origin + '/api/files', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': form.headers.get('Content-Type') },
      body,
    })
  const first = await upload()
  expect(first.status).toBe(201)
  const { file } = await first.json()
  for (let i = 1; i < 8; i++) expect((await upload()).status).toBe(201)
  expect((await upload()).status).toBe(413)
  const remove = await mf.dispatchFetch(origin + '/api/files/' + file.id, { method: 'DELETE', headers })
  expect(remove.status).toBe(200)
  const recovery = '/api/drive?space=recovery'
  const { items } = await (await get(recovery, cookie)).json()
  expect(items[0].fileId).toBe(file.id)
  expect((await get(recovery, cookie, { action: 'purge', id: items[0].id })).status).toBe(200)
  expect((await upload()).status).toBe(201)
  expect((await get('/api/files/uploads', cookie, {})).status).toBe(403)
  expect((await get('/api/files/adopt', cookie, {})).status).toBe(403)
}, 30000)

it('keeps personal folders and in-place office saves within a single hosted demo room', async () => {
  const a = await visitor(),
    b = await visitor()
  const folder = await get('/api/drive', a, { action: 'create', name: 'My work', parentId: '' })
  expect(folder.status).toBe(200)
  expect((await (await get('/api/drive', b)).json()).folders).toEqual([])
  async function save(value, previous) {
    const body = new FormData()
    body.append('file', officeFile('Figures', { kind: 'xlsx', cells: { A1: value } }))
    if (previous) body.append('expectedVersion', previous.fileVersion)
    const upload = new Response(body)
    const res = await mf.dispatchFetch(
      origin + '/api/files' + (previous ? '/' + previous.file.id + '/replace' : ''),
      {
        method: 'POST',
        headers: { origin, cookie: a, 'Content-Type': upload.headers.get('Content-Type') },
        body: await upload.arrayBuffer(),
      },
    )
    const text = await res.text()
    expect(res.ok, text).toBe(true)
    return JSON.parse(text)
  }
  const created = await save('100')
  const changed = await save('200', created)
  expect(changed.file.id).toBe(created.file.id)
  expect(changed.fileVersion).not.toEqual(created.fileVersion)
  expect((await get('/api/files/' + created.file.id, b)).status).toBe(404)
})
