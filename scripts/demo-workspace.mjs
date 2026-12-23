// Local, loopback-only demo workspace backed by the real VM server build.
// Everything private lives in test-results/demo-local/ (gitignored). No secret is printed.
//
//   node scripts/demo-workspace.mjs init      create private config and fictional data (first run)
//   node scripts/demo-workspace.mjs start     start hidden in the background on 127.0.0.1
//   node scripts/demo-workspace.mjs stop      stop the background server
//   node scripts/demo-workspace.mjs restart   stop then start (use after a rebuild)
//   node scripts/demo-workspace.mjs status    non-secret health and record counts
//   node scripts/demo-workspace.mjs login     write a fresh one-time sign-in link to the private folder
//   node scripts/demo-workspace.mjs codex     write a Codex launcher that adds this demo's MCP for one session
//   node scripts/demo-workspace.mjs support [--once]   run the optional support runner with Codex
//   node scripts/demo-workspace.mjs reset --yes        stop and delete the demo data and private config
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const home = join(repo, 'test-results', 'demo-local')
const paths = {
  env: join(home, 'demo.env'),
  data: join(home, 'data'),
  log: join(home, 'server.log'),
  pid: join(home, 'server.pid'),
  seeded: join(home, 'seeded.json'),
  link: join(home, 'open-demo.url'),
  codex: join(home, 'codex-demo.ps1'),
  readme: join(home, 'README.md'),
}
const preferredPort = 8798
import { ownerEmail, fictionalWorkspace, inboxRows } from '../hosted-demo/fixtures.mjs'
const self = 'node scripts/demo-workspace.mjs'

function readConfig() {
  if (!existsSync(paths.env)) throw Error('No demo yet. Run: ' + self + ' init')
  const config = {}
  for (const line of readFileSync(paths.env, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z_]+)=(.*)$/)
    if (match) config[match[1]] = match[2]
  }
  return config
}
const origin = (config) => 'http://127.0.0.1:' + config.PORT

async function portFree(port) {
  const server = createServer()
  server.listen(port, '127.0.0.1')
  try {
    await Promise.race([once(server, 'listening'), once(server, 'error').then(() => Promise.reject())])
    return true
  } catch {
    return false
  } finally {
    server.close()
  }
}

function serverEnv(config) {
  // Explicit allow-list: the user's shell environment (and any provider keys in it) never reaches the app.
  return {
    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
    ...config,
    HOST: '127.0.0.1',
    PUBLIC_URL: origin(config),
    ENVIRONMENT: 'development',
    DATA_DIR: paths.data,
    AUTOMATION_SEND_ENABLED: 'false',
    SOCIAL_PUBLISH_ENABLED: 'false',
    INBOX_SEND_DOMAIN: '',
    AUTOMATION_PUBLIC_URL: '',
  }
}

async function health(config) {
  try {
    const response = await fetch(origin(config) + '/api/health', { signal: AbortSignal.timeout(3000) })
    return response.ok && (await response.json()).ok === true
  } catch {
    return false
  }
}

function runningPid() {
  if (!existsSync(paths.pid)) return null
  const pid = Number(readFileSync(paths.pid, 'utf8').trim())
  if (!Number.isSafeInteger(pid) || pid <= 0) return null
  try {
    process.kill(pid, 0)
  } catch {
    return null
  }
  if (process.platform === 'win32') {
    const out = spawnSync('tasklist', ['/FI', 'PID eq ' + pid, '/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
      windowsHide: true,
    }).stdout
    if (!/^"node\.exe"/i.test(out.trim())) return null
  }
  return pid
}

async function start() {
  const config = readConfig()
  if (runningPid() && (await health(config))) {
    console.log('Already running at ' + origin(config))
    return config
  }
  if (!existsSync(join(repo, 'build', 'server.mjs')) || !existsSync(join(repo, 'dist', 'index.html')))
    throw Error('Missing build. Run npm run build, then ' + self + ' start')
  if (!(await portFree(Number(config.PORT))))
    throw Error(
      'Port ' + config.PORT + ' is busy. Stop the other process or edit PORT in the private demo.env.',
    )
  mkdirSync(paths.data, { recursive: true })
  const log = openSync(paths.log, 'a')
  const child = spawn(process.execPath, ['build/server.mjs'], {
    cwd: repo,
    env: serverEnv(config),
    detached: true,
    windowsHide: true,
    stdio: ['ignore', log, log],
  })
  closeSync(log)
  writeFileSync(paths.pid, String(child.pid))
  child.unref()
  for (let i = 0; i < 60; i++) {
    if (await health(config)) {
      console.log('Running at ' + origin(config) + ' (pid ' + child.pid + ', loopback only)')
      return config
    }
    if (child.exitCode !== null) break
    await sleep(500)
  }
  throw Error('The server did not become healthy. See ' + paths.log)
}

async function stop() {
  const pid = runningPid()
  if (!pid) {
    console.log('Not running.')
    rmSync(paths.pid, { force: true })
    return
  }
  process.kill(pid)
  for (let i = 0; i < 20 && runningPid(); i++) await sleep(250)
  rmSync(paths.pid, { force: true })
  console.log('Stopped.')
}

async function session(config) {
  const response = await fetch(origin(config) + '/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: config.ADMIN_TOKEN }),
  })
  if (!response.ok) throw Error('Admin sign-in failed with status ' + response.status)
  const cookie = response.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .find((value) => value.startsWith('execution_session='))
  return async (path, method = 'GET', body) => {
    const result = await fetch(origin(config) + path, {
      method,
      headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (!result.ok)
      throw Error(
        method + ' ' + path + ' returned ' + result.status + ': ' + (await result.text()).slice(0, 200),
      )
    return result.status === 204 ? null : result.json()
  }
}

// ---------- fictional data ----------
async function seed(config) {
  if (existsSync(paths.seeded)) return
  const call = await session(config)
  const snap = await call('/api/workspace')
  const admin = snap.workspace.members.find((m) => m.id === 'administrator')
  const workspace = fictionalWorkspace(admin)
  // Events are owner-only and payments come only from Stripe through the API, so the
  // validated PUT carries everything else and those two fixtures are written directly below.
  await call('/api/workspace', 'PUT', {
    revision: snap.revision,
    workspace: { ...workspace, events: [], payments: [] },
  })
  await call('/api/support', 'POST', {
    action: 'settings',
    settings: {
      name: 'Harborlight helper',
      instructions:
        'Fictional demo company Harborlight Events Co. plans corporate events. Answer briefly, never promise prices or dates, and hand off to a person for bookings.',
      engine: 'cli',
      model: '',
      web: true,
      email: false,
      sms: false,
      messenger: false,
      automatic: false,
    },
  })
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(join(paths.data, 'workspace.sqlite'))
  db.exec('PRAGMA busy_timeout=5000')
  db.prepare(
    "UPDATE workspace_state SET document=json_set(document,'$.events',json(?),'$.payments',json(?)), revision=revision+1, last_write=?, updated_at=? WHERE id=1",
  ).run(
    JSON.stringify(workspace.events),
    JSON.stringify(workspace.payments),
    randomBytes(16).toString('hex'),
    new Date().toISOString(),
  )
  const insert = db.prepare(
    'INSERT OR IGNORE INTO mailbox(id,member_id,sent,is_read,message) VALUES (?,?,?,?,?)',
  )
  for (const row of inboxRows(workspace))
    insert.run(row.id, row.memberId, row.direction === 'sent' ? 1 : 0, row.read ? 1 : 0, JSON.stringify(row))
  db.close()
  writeFileSync(
    paths.seeded,
    JSON.stringify({ seededAt: new Date().toISOString(), company: workspace.company }, null, 2),
  )
  console.log('Seeded fictional data for ' + workspace.company + '.')
}

async function login() {
  const config = readConfig()
  if (!(await health(config))) throw Error('Not running. Run: ' + self + ' start')
  const call = await session(config)
  const invite = await call('/api/invites', 'POST', { memberId: 'demo-owner', manual: true })
  const link = origin(config) + '/#invite=' + encodeURIComponent(invite.token)
  writeFileSync(paths.link, '[InternetShortcut]\r\nURL=' + link + '\r\n', { mode: 0o600 })
  console.log('One-time sign-in link written to ' + paths.link)
  console.log('Double-click it (or open it in your browser), then choose a passphrase of 16+ characters.')
  console.log(
    'It expires ' +
      invite.expiresAt +
      ' and works once. Later sign-ins: ' +
      ownerEmail +
      ' + your passphrase.',
  )
}

function writeCodexLauncher(config) {
  const url = origin(config) + '/mcp'
  writeFileSync(
    paths.codex,
    [
      '# Starts Codex with the local demo CRM MCP server for this session only.',
      '# It does not edit ~/.codex/config.toml or your Codex sign-in. The token stays in this process.',
      '$ErrorActionPreference = "Stop"',
      '$line = Get-Content -LiteralPath (Join-Path $PSScriptRoot "demo.env") | Where-Object { $_ -like "MCP_TOKEN=*" }',
      '$env:EXECUTION_DEMO_MCP_TOKEN = $line.Substring(10)',
      `codex -c 'mcp_servers.execution_demo.url="${url}"' -c 'mcp_servers.execution_demo.bearer_token_env_var="EXECUTION_DEMO_MCP_TOKEN"' @args`,
      '',
    ].join('\r\n'),
  )
  console.log('Codex launcher written to ' + paths.codex)
  console.log('Run: powershell -ExecutionPolicy Bypass -File "' + paths.codex + '"')
}

function writeReadme(config) {
  writeFileSync(
    paths.readme,
    `# Local demo CRM (private, gitignored)

Fictional company **Harborlight Events Co. (demo)** at ${origin(config)} (loopback only).
Secrets are in \`demo.env\` in this folder. Never paste them into chats or logs.
All outbound sending is off: no provider keys are configured, AUTOMATION_SEND_ENABLED=false,
SOCIAL_PUBLISH_ENABLED=false and support automatic replies are off.

Run these from the CFcrm folder:

| Task | Command |
| --- | --- |
| Start (hidden, background) | \`${self} start\` |
| Stop | \`${self} stop\` |
| Restart after \`npm run build\` | \`${self} restart\` |
| Health and counts (no secrets) | \`${self} status\` |
| New one-time sign-in link | \`${self} login\` then open \`open-demo.url\` |
| Codex with demo MCP (session only) | \`powershell -ExecutionPolicy Bypass -File test-results\\demo-local\\codex-demo.ps1\` |
| Support runner, one pass | \`${self} support --once\` |
| Delete everything | \`${self} reset --yes\` |

Sign in later with ${ownerEmail} and the passphrase you chose. Server log: \`server.log\`.
See docs/demo.md for details.
`,
  )
}

async function init() {
  mkdirSync(home, { recursive: true })
  if (existsSync(paths.env)) {
    console.log('Private config already exists; keeping it.')
  } else {
    let port = preferredPort
    while (!(await portFree(port))) port++
    const secret = () => randomBytes(32).toString('base64url')
    const config = {
      PORT: String(port),
      ADMIN_TOKEN: secret(),
      CREDENTIALS_KEY: secret(),
      MCP_TOKEN: secret(),
      MCP_SCOPES:
        'contacts:read,contacts:write,tasks:read,tasks:write,deals:read,workflows:draft,social:draft,modules:read,website:draft,studio:chat',
      SUPPORT_TOKEN: secret(),
      AUTOMATION_UNSUBSCRIBE_SECRET: secret(),
    }
    writeFileSync(
      paths.env,
      Object.entries(config)
        .map(([k, v]) => k + '=' + v + '\n')
        .join(''),
      { flag: 'wx', mode: 0o600 },
    )
    console.log('Created private config in ' + home)
  }
  const config = await start()
  await seed(config)
  writeReadme(config)
  writeCodexLauncher(config)
  await login()
}

async function status() {
  const config = readConfig()
  const pid = runningPid()
  const ok = await health(config)
  console.log('URL:     ' + origin(config) + ' (bound to 127.0.0.1)')
  console.log('Process: ' + (pid ? 'running, pid ' + pid : 'not running'))
  console.log('Health:  ' + (ok ? '{"ok":true}' : 'unreachable'))
  const file = join(paths.data, 'workspace.sqlite')
  if (existsSync(file)) {
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(file, { readOnly: true })
    const row = db.prepare('SELECT document FROM workspace_state WHERE id=1').get()
    const mail = db.prepare('SELECT count(*) AS n FROM mailbox').get()
    const countsByTable = db.prepare("SELECT name FROM sqlite_master WHERE name='crm_contacts'").get()
      ? db
          .prepare(
            'SELECT (SELECT count(*) FROM crm_contacts) AS contacts,(SELECT count(*) FROM crm_deals) AS deals',
          )
          .get()
      : {}
    db.close()
    if (row) {
      const w = JSON.parse(row.document)
      const counts = [
        'members',
        'contacts',
        'deals',
        'projects',
        'tasks',
        'events',
        'posts',
        'payments',
        'rules',
      ]
        .map((k) => k + ' ' + (countsByTable[k] ?? w[k].length))
        .join(', ')
      console.log('Data:    ' + w.company + ': ' + counts + ', inbox ' + mail.n)
    }
  }
}

async function support() {
  const config = readConfig()
  if (!(await health(config))) throw Error('Not running. Run: ' + self + ' start')
  const passthrough = {}
  for (const k of [
    'PATH',
    'HOME',
    'USERPROFILE',
    'LOCALAPPDATA',
    'APPDATA',
    'SystemRoot',
    'TEMP',
    'TMP',
    'LANG',
    'CODEX_HOME',
  ])
    if (process.env[k]) passthrough[k] = process.env[k]
  const child = spawn(process.execPath, ['scripts/support-cli.mjs', 'codex', ...process.argv.slice(3)], {
    cwd: repo,
    env: { ...passthrough, CRM_URL: origin(config), SUPPORT_TOKEN: config.SUPPORT_TOKEN },
    windowsHide: true,
    stdio: 'inherit',
  })
  const [code] = await once(child, 'exit')
  process.exitCode = code ?? 1
}

const commands = {
  init,
  start: async () => {
    const config = await start()
    await seed(config)
  },
  stop,
  restart: async () => {
    await stop()
    const config = await start()
    await seed(config)
  },
  status,
  login,
  codex: async () => writeCodexLauncher(readConfig()),
  support,
  reset: async () => {
    if (!process.argv.includes('--yes'))
      throw Error('This deletes the demo data and secrets. Add --yes to confirm.')
    await stop()
    rmSync(home, { recursive: true, force: true })
    console.log('Removed ' + home)
  },
}
const command = commands[process.argv[2]]
if (!command) {
  console.log('Usage: ' + self + ' <init|start|stop|restart|status|login|codex|support [--once]|reset --yes>')
  process.exitCode = 1
} else
  command().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
