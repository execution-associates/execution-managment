import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import { createServer as createTLS } from 'node:https'
import { tmpdir } from 'node:os'
import { join, resolve as absolute } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { localFiles, openDatabase } from '../vm/storage.mjs'

const local = '127.0.0.1'
const secret = () => randomBytes(32).toString('hex')
export const cloud = process.env.CRM_E2E_TARGET === 'alchemy'
async function listen(server) {
  server.listen(0, local)
  await once(server, 'listening')
  return server.address().port
}
async function close(server) {
  if (!server?.listening) return
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
}

// Only the external service is simulated. This listener has no CRM routes or
// application state and can never forward a request to a real provider.
async function providers(options, token, failures) {
  const server = createServer(async (req, res) => {
    if (req.method === 'HEAD' && req.url === '/' + token) return res.writeHead(204).end()
    if (req.method !== 'POST' || req.url !== '/' + token) return res.writeHead(403).end()
    try {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const { url, method, headers, body, form } = JSON.parse(Buffer.concat(chunks))
      assert(options.fetch, 'Unexpected outbound request: ' + url)
      const response = await options.fetch(url, {
        method,
        headers,
        body: form ? new URLSearchParams(body) : body,
      })
      res.writeHead(response.status, Object.fromEntries(response.headers))
      res.end(Buffer.from(await response.arrayBuffer()))
    } catch (error) {
      failures.push(error)
      res.writeHead(500).end()
    }
  })
  return { server, address: `http://${local}:${await listen(server)}/${token}` }
}

// An actual TLS origin exercises Secure cookies, exact Origin checks and the
// signed assertion supplied by the edge without changing the app's trust policy.
async function edgeProxy(dir, port, assertion) {
  const key = join(dir, 'key.pem'),
    cert = join(dir, 'cert.pem')
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-keyout',
      key,
      '-out',
      cert,
    ],
    { stdio: 'ignore' },
  )
  return createTLS({ key: await readFile(key), cert: await readFile(cert) }, (req, res) => {
    const headers = { ...req.headers }
    delete headers['cf-access-jwt-assertion']
    if (assertion) headers['cf-access-jwt-assertion'] = assertion
    const upstream = request(
      { hostname: local, port, method: req.method, path: req.url, headers },
      (reply) => {
        res.writeHead(reply.statusCode, reply.headers)
        reply.pipe(res)
      },
    )
    upstream.on('error', () => res.writeHead(502).end())
    req.pipe(upstream)
  })
}

export async function startHost(extraEnv = {}, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'crm-pilot-'))
  const stage = 'test_' + randomBytes(6).toString('hex')
  const token = secret(),
    failures = []
  let child, stopped, edge, bridge
  async function shutdown() {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      if (cloud) process.kill(-child.pid, 'SIGTERM')
      else child.kill()
      await stopped
    }
  }
  async function stop() {
    await shutdown()
    await Promise.all([close(edge), close(bridge?.server)])
    await rm(dataDir, { recursive: true, force: true, maxRetries: 3 })
    if (failures.length) throw new AggregateError(failures, 'External fixture failed: ' + failures[0])
  }
  try {
    const reservation = createServer()
    const port = await listen(reservation)
    await close(reservation)
    const backend = `http://${local}:${port}`
    if (options.https) edge = await edgeProxy(dataDir, port, options.assertion)
    const url = edge ? `https://${local}:${await listen(edge)}` : backend
    const env = {
      INBOUND_EMAIL_SECRET: secret(),
      ADMIN_TOKEN: secret(),
      CREDENTIALS_KEY: secret(),
      BETTER_AUTH_SECRET: secret(),
      MCP_TOKEN: secret(),
      ...(typeof extraEnv === 'function' ? await extraEnv({ url, dataDir }) : extraEnv),
      PUBLIC_URL: url,
      ENVIRONMENT: 'development',
    }
    if (options.fetch) bridge = await providers(options, token, failures)
    const fixtures = options.fixtures || bridge || options.manualCron || edge
    const flags = {
      ...(bridge && { CRM_PROVIDER_URL: bridge.address }),
      ...(options.manualCron && { CRM_MANUAL_CRON: '1' }),
      ...(options.publicPage && { CRM_PUBLIC_PAGE: '1' }),
    }
    const envFile = join(dataDir, 'worker.env')
    if (cloud)
      await writeFile(
        envFile,
        Object.entries(env)
          .map(([k, v]) => `${k}=${v}\n`)
          .join(''),
        { mode: 0o600 },
      )
    async function start() {
      child = cloud
        ? spawn(
            absolute('node_modules/.bin/alchemy'),
            ['dev', '--stage', stage, '--env-file', envFile, '--no-input'],
            {
              detached: true,
              env: {
                PATH: process.env.PATH,
                HOME: dataDir,
                ALCHEMY_DIR: join(dataDir, 'state'),
                DEV_SERVER_HOST: local,
                DEV_SERVER_PORT: String(port),
                ...(fixtures && { CRM_FIXTURE_TOKEN: token }),
                ...flags,
              },
              stdio: ['ignore', 'pipe', 'pipe'],
            },
          )
        : spawn(
            process.execPath,
            [
              ...(bridge || options.manualCron ? ['--import', './e2e/node-providers.mjs'] : []),
              'build/server.mjs',
            ],
            {
              env: { ...env, ...flags, DATA_DIR: dataDir, HOST: local, PORT: String(port) },
              stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
              windowsHide: true,
            },
          )
      await once(child, 'spawn')
      stopped = once(child, 'exit')
      let output = ''
      const log = (bytes) => {
        output = (output + bytes).slice(-3000)
      }
      child.stdout.on('data', log)
      child.stderr.on('data', log)
      const deadline = Date.now() + (cloud ? 90000 : 15000)
      while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) {
        // Use the same Host as the edge. A split website/CRM VM deliberately
        // rejects requests to its private listener's own host:port.
        const healthy = await new Promise((resolve) => {
          const probe = request(
            backend + '/api/health',
            {
              headers: { Host: new URL(url).host },
              signal: AbortSignal.timeout(2000),
            },
            (response) => {
              response.resume()
              resolve(response.statusCode === 200)
            },
          )
          probe.on('error', () => resolve(false))
          probe.end()
        })
        if (healthy) return
        await delay(cloud ? 250 : 50)
      }
      throw Error(`CRM did not become healthy at ${backend}: ${output}`)
    }
    await start()
    async function fixture(action, data) {
      const response = await fetch(backend + '/api/__fixture/' + action, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token },
        body: JSON.stringify(data),
      })
      assert.equal(response.status, 200, `Fixture ${action}: ${await response.text()}`)
    }
    if (cloud && bridge) await fixture('providers', {})
    let offset = 0
    async function tick(advance = 0) {
      assert(options.manualCron)
      offset += advance
      if (cloud) {
        await fixture('clock', { offset })
        const result = await fetch(backend + '/cdn-cgi/handler/scheduled?cron=*+*+*+*+*&format=json', {
          method: 'POST',
        })
        assert.equal((await result.json()).outcome, 'ok')
      } else {
        const done = once(child, 'message', { signal: AbortSignal.timeout(20000) })
        child.send({ offset })
        assert.equal((await done)[0], 'dispatched')
      }
    }
    async function seedFiles(keys) {
      if (cloud) return fixture('inventory', { keys })
      const store = localFiles(dataDir)
      for (const key of keys) await store.put(key, new TextEncoder().encode('hello'))
    }
    async function ageVisit(enteredAt) {
      if (cloud) return fixture('age', { enteredAt })
      const db = openDatabase(dataDir)
      try {
        const update = await db
          .prepare("UPDATE crm_stage_visits SET entered_at=? WHERE deal_id='tracked'")
          .bind(enteredAt)
          .run()
        assert.equal(update.meta.changes, 1)
      } finally {
        db.close()
      }
    }
    return {
      url,
      env,
      dataDir,
      stop,
      tick,
      seedFiles,
      ageVisit,
      stage,
      async restart() {
        await shutdown()
        await start()
      },
    }
  } catch (error) {
    await stop()
    throw error
  }
}
