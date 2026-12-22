import { spawn } from 'node:child_process'
import { stdin as input, stdout as output } from 'node:process'
const origin = 'https://crm-demo.execution.associates'
if (process.argv[2] !== origin || !input.isTTY) {
  console.error('Open Settings → AI agents → Connect Codex to this demo for guided setup.')
  process.exit(1)
}
const key = await new Promise((resolve) => {
  output.write('Paste the temporary key from Settings > AI agents (hidden): ')
  input.setRawMode(true)
  input.setEncoding('utf8')
  input.resume()
  let value = ''
  function read(chunk) {
    for (const c of chunk) {
      if (c === '\x03') {
        input.setRawMode(false)
        process.exit(1)
      }
      if (c === '\r' || c === '\n' || value.length === 101) {
        input.off('data', read)
        input.setRawMode(false)
        input.pause()
        output.write('\n')
        resolve(value)
        return
      }
      if (c === '\b' || c === '\x7f') value = value.slice(0, -1)
      else if (/[a-zA-Z0-9_.-]/.test(c)) value += c
    }
  }
  input.on('data', read)
})
if (!/^[\w-]{43}\.\d{13}\.[\w-]{43}$/.test(key)) {
  console.error('Copy the entire temporary key.')
  process.exit(1)
}
const check = await fetch(origin + '/mcp', {
  method: 'POST',
  redirect: 'error',
  signal: AbortSignal.timeout(10000),
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
})
if (!check.ok || !(await check.json()).result?.tools?.length) {
  console.error('This key is invalid or expired. Reopen the demo.')
  process.exit(1)
}
const child = spawn(
  'codex',
  [
    '-c',
    'mcp_servers.execution_demo.url="' + origin + '/mcp"',
    '-c',
    'mcp_servers.execution_demo.bearer_token_env_var="EXECUTION_DEMO_MCP_TOKEN"',
  ],
  { stdio: 'inherit', shell: false, env: { ...process.env, EXECUTION_DEMO_MCP_TOKEN: key } },
)
child.on('error', () => {
  console.error('Install the native Codex executable or use WSL.')
  process.exitCode = 1
})
child.on('exit', (status) => {
  process.exitCode = status ?? 1
})
