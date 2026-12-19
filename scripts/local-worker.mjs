// Rehearse the actual stack on an isolated local stage. No account, profile or deployed state.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { launchChromium } from './pilot-lib.mjs'

const secret = () => randomBytes(32).toString('hex')
const stage = 'test_' + randomBytes(5).toString('hex')
const envFile = `.alchemy/${stage}.env`
const token = secret()
const mcp = secret()
await mkdir('.alchemy', { recursive: true })
await writeFile(envFile, `ADMIN_TOKEN=${token}\nCREDENTIALS_KEY=${secret()}\nMCP_TOKEN=${mcp}\n`, {
  mode: 0o600,
})
const server = spawn('alchemy', ['dev', '--stage', stage, '--env-file', envFile, '--no-input'], {
  detached: true,
  env: { PATH: process.env.PATH, HOME: process.env.HOME, DEV_SERVER_HOST: '127.0.0.1' },
  stdio: ['ignore', 'inherit', 'inherit'],
})
const stopped = once(server, 'exit')
const origin = 'http://127.0.0.1:8787'
let browser
try {
  const deadline = Date.now() + 90_000
  while (true) {
    const response = await fetch(origin + '/api/health', {
      redirect: 'error',
      signal: AbortSignal.timeout(2000),
    }).catch(() => null)
    if (response?.ok && (await response.json()).ok) break
    if (Date.now() >= deadline) throw Error('Local Alchemy stage did not become healthy')
    await Promise.race([
      delay(400),
      stopped.then(() => {
        throw Error('Alchemy dev exited early')
      }),
    ])
  }
  browser = await launchChromium()
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(8000)
  await page.route(
    (url) => url.origin !== origin,
    (route) => route.abort(),
  )
  await page.goto(origin)
  await page.getByRole('button', { name: 'Admin sign in' }).click()
  await page.getByLabel('Admin token').fill(token)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByText('Use my AI agent').waitFor()
  const upload = await page.request.post(origin + '/api/files', {
    multipart: { file: { name: 'probe.txt', mimeType: 'text/plain', buffer: Buffer.from(stage) } },
  })
  assert.equal(upload.ok(), true, `R2 upload: HTTP ${upload.status()}`)
  const { file } = await upload.json()
  const download = await page.request.get(origin + '/api/files/' + file.id)
  assert.equal(await download.text(), stage)
  const tools = await page.request.post(origin + '/mcp', {
    headers: { Authorization: `Bearer ${mcp}` },
    data: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
  })
  assert.ok((await tools.json()).result.tools.some((tool) => tool.name === 'workspace_context'))
  console.log('Local Alchemy journey passed: mobile login, D1, R2 round trip, MCP discovery.')
} finally {
  await browser?.close()
  if (server.pid && server.exitCode === null && server.signalCode === null) {
    process.kill(-server.pid, 'SIGTERM')
    await stopped
  }
  await rm(envFile, { force: true })
}
