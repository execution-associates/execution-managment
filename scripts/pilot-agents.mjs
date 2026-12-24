import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdirSync } from 'node:fs'
import { startPilot } from './pilot-lib.mjs'

// Connects a made-up desktop agent the way a real one does: discover, register, sign in, use tools.
const { browser, url, env, stop } = await startPilot()
const context = await browser.newContext({ viewport: { width: 1440, height: 920 } })
const page = await context.newPage()
page.setDefaultTimeout(8000)
const button = (tab, name) => tab.getByRole('button', { name, exact: true })
const errors = []
const shots = process.env.CRM_PILOT_SCREENSHOTS
async function shot(tab, name) {
  if (!shots) return
  mkdirSync('test-results/agents', { recursive: true })
  await tab.evaluate(() => document.fonts.ready)
  await tab.screenshot({ path: `test-results/agents/${name}.png`, animations: 'disabled' })
}
let returned
const listener = createServer((req, res) => {
  if (req.url.startsWith('/callback')) returned = new URL(req.url, 'http://127.0.0.1')
  res.end('You can close this tab.')
})
await new Promise((done) => listener.listen(0, '127.0.0.1', done))
const redirect_uri = `http://127.0.0.1:${listener.address().port}/callback`
const json = async (response) => {
  assert.ok(response.ok, response.status + ' ' + response.url)
  return response.json()
}
try {
  await page.goto(url)
  await button(page, 'Admin sign in').click()
  await page.getByLabel('Admin token').fill(env.ADMIN_TOKEN)
  await button(page, 'Sign in').click()
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.welcome').waitFor()

  const refused = await fetch(url + '/mcp', { method: 'POST' })
  assert.equal(refused.status, 401)
  const metadata = refused.headers.get('www-authenticate').match(/resource_metadata="([^"]+)"/)[1]
  const { resource, authorization_servers } = await json(await fetch(metadata))
  const server = await json(await fetch(authorization_servers[0] + '/.well-known/oauth-authorization-server'))
  const { client_id } = await json(
    await fetch(server.registration_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'Sample agent', redirect_uris: [redirect_uri] }),
    }),
  )
  const verifier = randomBytes(32).toString('base64url')
  const start =
    server.authorization_endpoint +
    '?' +
    new URLSearchParams({
      client_id,
      redirect_uri,
      response_type: 'code',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      state: 'sample',
      resource,
    })

  // Someone who is not signed in sees the normal sign-in first.
  const visitor = await (await browser.newContext()).newPage()
  await visitor.goto(start)
  await visitor.getByRole('heading', { name: 'Welcome back' }).waitFor()
  assert.equal(await button(visitor, 'Allow').count(), 0)
  await visitor.close()

  const tab = await context.newPage()
  tab.on('pageerror', (e) => errors.push(e.message))
  tab.on('console', (m) => /Content Security Policy|Refused to/.test(m.text()) && errors.push(m.text()))
  await tab.setViewportSize({ width: 390, height: 844 })
  await tab.goto(start)
  await tab.getByRole('heading', { name: 'Let Sample agent act as you?' }).waitFor()
  assert.ok(
    await tab.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
    ),
  )
  await shot(tab, 'approve')
  await button(tab, 'Allow').click()
  await tab.getByText('You can close this tab.').waitFor()
  assert.equal(returned.searchParams.get('state'), 'sample')
  await tab.close()

  const tokens = await json(
    await fetch(server.token_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: returned.searchParams.get('code'),
        client_id,
        redirect_uri,
        code_verifier: verifier,
      }),
    }),
  )
  const rpc = (method, params) =>
    fetch(url + '/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + tokens.access_token },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
  const use = async (name, args) => {
    const { result, error } = await json(await rpc('tools/call', { name, arguments: args }))
    assert.ok(result && !result.isError, JSON.stringify(error ?? result))
    const [content] = result.content
    return content.resource ?? JSON.parse(content.text)
  }
  const run = (action, rest) => use('run_action', { action, ...rest })
  await use('change_records', { collection: 'contacts', save: [{ name: 'Juniper Mills' }] })

  // Two parts, so the file store sees a real multipart upload.
  const partSize = 8 * 1024 ** 2
  const bytes = Buffer.alloc(partSize + 1000, 'a')
  const upload = await run('start_large_upload', {
    body: { name: 'large.txt', type: 'text/plain', size: bytes.length, shared: false },
  })
  assert.equal(upload.partSize, partSize)
  for (const part of [1, 2])
    await run('upload_part', {
      params: { id: upload.id, part: String(part) },
      file: { base64: bytes.subarray((part - 1) * partSize, part * partSize).toString('base64') },
    })
  assert.equal((await run('finish_large_upload', { params: { id: upload.id } })).complete, true)
  const end = await run('download_file', {
    params: { id: upload.id },
    headers: { Range: `bytes=${partSize}-` },
  })
  assert.equal(Buffer.from(end.blob, 'base64').length, 1000)

  // The person sees the agent in their profile and can end it.
  await page.reload()
  await page.getByRole('button', { name: /Profile and appearance/ }).click()
  await button(page, 'Personal MCP').click()
  const connected = page.getByRole('region', { name: 'Connected agents' })
  await connected.getByText('Sample agent').waitFor()
  await shot(page, 'connections')
  page.once('dialog', (d) => d.accept())
  await connected.getByRole('button', { name: 'Disconnect' }).click()
  await connected.getByText('No agents are signed in as you.').waitFor()
  assert.equal((await rpc('tools/list')).status, 401)
  assert.deepEqual(errors, [])
  console.log('Agent sign-in pilot passed.')
} finally {
  listener.close()
  await stop()
}
