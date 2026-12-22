// Standalone desktop agent helper. No dependencies, secrets in config or CRM business reads at setup.
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, constants, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

class SetupError extends Error {}
const fail = (message) => {
  throw new SetupError(message)
}
const grants = 'Ask your admin to grant the required module and tools in Team → MCP access.'
const fallback =
  'Open Profile → Personal MCP → Check key. Use a desktop client with secure bearer storage or ask your admin for help.'
const isKey = (key) => /^exa_mcp_[\w-]{43}$/.test(key)
const scope = (endpoint) => createHash('sha256').update(endpoint).digest('hex').slice(0, 20)

export function target(endpoint, previous, confirmed) {
  let url
  try {
    url = new URL(endpoint)
  } catch {
    fail('Copy the exact HTTPS address from Profile → Personal MCP.')
  }
  if (url.protocol !== 'https:' || endpoint !== url.origin + '/mcp')
    fail('Copy the exact HTTPS address ending in /mcp from Profile → Personal MCP.')
  if (previous && new URL(previous).origin !== url.origin && confirmed !== endpoint)
    fail('Confirm which workspace to use once before opening a private key field. No connection attempted.')
  return endpoint
}
const run = (exe, args, input) =>
  spawnSync(exe, args, {
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 15000,
    windowsHide: true,
    shell: false,
  })
export function detect(choice, execute = run, env = process.env) {
  if (!['auto', 'codex', 'claude'].includes(choice)) fail('Unsupported client. ' + fallback)
  const names = choice === 'auto' ? ['codex', 'claude'] : [choice]
  const installed = names.filter((name) => execute(name, ['--version']).status === 0)
  if (!installed.length) fail('Native desktop client unavailable. ' + fallback)
  if (installed.length > 1 && Boolean(env.CODEX_THREAD_ID) !== Boolean(env.CLAUDECODE))
    return env.CODEX_THREAD_ID ? 'codex' : 'claude'
  if (installed.length > 1)
    fail(
      'Both clients are installed. Select Codex or Claude Code in Personal MCP and copy the matching instructions.',
    )
  return installed[0]
}

async function rpc(endpoint, key, message, request) {
  let response
  try {
    response = await request(endpoint, {
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.timeout(30000),
      headers: {
        Authorization: 'Bearer ' + key,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify(message),
    })
  } catch {
    fail('Could not reach the confirmed workspace. Check its address and retry there.')
  }
  if (response.status === 401) fail('Key rejected. Check your active personal key on this domain. ' + grants)
  if (response.status === 403) fail('Access denied. ' + grants)
  if (!response.ok) fail('MCP endpoint unavailable. ' + fallback)
  if (message.id === undefined) return
  const data = await response.json().catch(() => null)
  if (data?.jsonrpc !== '2.0' || data.id !== message.id) fail('Invalid MCP response. ' + fallback)
  return data
}
export async function check(endpoint, key, request = fetch) {
  target(endpoint)
  if (!isKey(key))
    fail('Use a Personal MCP key from the confirmed workspace. Pairing codes cannot connect here.')
  const init = await rpc(
    endpoint,
    key,
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'crm-connect', version: '1' },
      },
    },
    request,
  )
  if (init.result?.serverInfo?.name !== 'execution-managment')
    fail('Unexpected server. Verify the workspace address in Profile → Personal MCP.')
  await rpc(endpoint, key, { jsonrpc: '2.0', method: 'notifications/initialized' }, request)
  const listed = await rpc(endpoint, key, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, request)
  const tools = listed.result?.tools
  if (!Array.isArray(tools) || !tools.length) fail('No tools available. ' + grants)
  if (tools.some((tool) => !tool || !/^[a-z][a-z_0-9]{0,80}$/.test(tool.name))) fail('Invalid tool list.')
  return tools.map((tool) => tool.name)
}

// Use current-user OS protection. Never fall back to a plaintext token file.
export function vault(id, dir, key, execute = run, platform = process.platform) {
  if (!/^crm_[0-9a-f]{20}_[0-9a-f]{12}$/.test(id) || (key !== undefined && !isKey(key)))
    fail('Invalid connection.')
  const store = (exe, args, input) => {
    const result = execute(exe, args, input)
    if (result.status !== 0) fail('Unlock your operating system’s credential store and retry. ' + fallback)
    return result.stdout.trim()
  }
  let value
  if (platform === 'win32') {
    const file = join(dir, 'protected')
    const exe = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const ps = (command, input) =>
      store(
        exe,
        ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop'; " + command],
        input,
      )
    if (key) {
      const encrypted = ps(
        'ConvertFrom-SecureString (ConvertTo-SecureString ([Console]::ReadLine()) -AsPlainText -Force)',
        key,
      )
      if (!/^[0-9a-f]{80,}$/i.test(encrypted)) fail('Windows protection unavailable. ' + fallback)
      writeFileSync(file, encrypted, { flag: 'wx', mode: 0o600 })
      return
    }
    value = ps(
      "([System.Net.NetworkCredential]::new('',(ConvertTo-SecureString ([Console]::ReadLine())))).Password",
      readFileSync(file, 'utf8'),
    )
  } else if (platform === 'linux') {
    const attrs = ['application', 'execution-managment', 'server', id]
    if (key) {
      store('/usr/bin/secret-tool', ['store', '--label=Personal CRM', ...attrs], key)
      return
    }
    value = store('/usr/bin/secret-tool', ['lookup', ...attrs])
  } else if (platform === 'darwin') {
    if (key) {
      store(
        '/usr/bin/security',
        ['-i'],
        'add-generic-password -a ' + id + ' -s execution-managment -w ' + key + '\n',
      )
      return
    }
    value = store('/usr/bin/security', ['find-generic-password', '-a', id, '-s', 'execution-managment', '-w'])
  } else fail(fallback)
  if (!isKey(value)) fail('Saved credential unavailable. ' + fallback)
  return value
}

export function register(client, id, script, endpoint, execute = run) {
  const args = [id, '--', process.execPath, script, 'serve', endpoint, id]
  const add = client === 'codex' ? ['mcp', 'add', ...args] : ['mcp', 'add', '--scope', 'user', ...args]
  if (execute(client, add).status !== 0)
    fail('The key works, but the app did not save the connection. ' + fallback)
  const result = execute(client, ['mcp', 'get', id])
  if (result.status !== 0 || !result.stdout.includes(endpoint) || !result.stdout.includes(id))
    fail(
      'The key works, but registration is unconfirmed. Refresh MCP connections in your app and check this workspace.',
    )
}
export async function connect({ endpoint, client, previous, confirmed, secret }, deps = {}) {
  target(endpoint, previous, confirmed)
  const app = detect(client, deps.execute)
  const execute = deps.execute || run
  const login = execute(app, app === 'codex' ? ['login', 'status'] : ['auth', 'status'])
  if (login.status !== 0)
    fail(
      'Open ' +
        (app === 'codex' ? 'Codex' : 'Claude Code') +
        ' and sign in. Retry from Profile → Personal MCP or use a compatible desktop app.',
    )
  const key = secret()
  await check(endpoint, key, deps.request)
  const id = 'crm_' + scope(endpoint) + '_' + randomUUID().replaceAll('-', '').slice(0, 12)
  const dir = join(deps.home || homedir(), '.execution-managment', id)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const script = join(dir, 'connector.mjs')
  copyFileSync(import.meta.filename, script, constants.COPYFILE_EXCL)
  const protect = deps.vault || vault
  protect(id, dir, key)
  const saved = protect(id, dir)
  if (saved !== key) fail('The secure store did not retain this key. ' + fallback)
  const tools = await check(endpoint, saved, deps.request)
  register(app, id, script, endpoint, deps.execute)
  return {
    status: 'Connected',
    client: app,
    endpoint,
    server: id,
    tools,
    next: 'Refresh MCP connections in the app to load the tools.',
  }
}
async function serve(endpoint, id) {
  target(endpoint)
  if (
    !id?.startsWith('crm_' + scope(endpoint) + '_') ||
    import.meta.dirname !== join(homedir(), '.execution-managment', id)
  )
    fail('Workspace mismatch.')
  const key = vault(id, import.meta.dirname)
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    let msg
    try {
      msg = JSON.parse(line)
      const answer = await rpc(endpoint, key, msg, fetch)
      if (answer) console.log(JSON.stringify(answer))
    } catch (error) {
      if (msg?.id !== undefined)
        console.log(
          JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            error: {
              code: -32000,
              message: error instanceof SetupError ? error.message : 'Connection unavailable. ' + fallback,
            },
          }),
        )
    }
  }
}
if (import.meta.main) {
  try {
    const [, , mode, client, endpoint, file, previous, confirmed] = process.argv
    if (mode === 'serve') await serve(client, endpoint)
    else if (mode === 'connect') {
      const status = await connect({
        client,
        endpoint,
        previous,
        confirmed,
        secret: () => {
          if (!file || isKey(file)) fail('Request a private input field in your desktop agent.')
          const info = lstatSync(file)
          if (!info.isFile() || info.size > 256 || (process.platform !== 'win32' && info.mode & 0o077))
            fail('Use protected file delivery from a private input field.')
          return readFileSync(file, 'utf8').trim()
        },
      })
      console.log(JSON.stringify(status))
    } else fail(fallback)
  } catch (error) {
    console.error(
      error instanceof SetupError ? error.message : 'Connection could not be verified. ' + fallback,
    )
    process.exitCode = 1
  }
}
