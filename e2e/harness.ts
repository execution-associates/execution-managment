import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Page } from 'playwright-core'
import { Effect, Option } from 'effect'
import type { Schema } from 'effect'
import { Headers, HttpClient, HttpClientRequest } from 'effect/http'
import {
  BrowserStepError,
  ContractError,
  HarnessError,
  HttpStepError,
  McpEnvelopeSchema,
  McpToolFailure,
  RuntimeErrorSchema,
  ToolResultSchema,
  decode,
  messageOf,
  parseJson,
  type McpEnvelope,
  type ToolResult,
} from './contracts.ts'

export const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))
const localProtocols: Record<string, true> = {
  'about:': true,
  'data:': true,
  'blob:': true,
  'file:': true,
}

const chromeArgs = [
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-client-side-phishing-detection',
  '--disable-domain-reliability',
  '--no-default-browser-check',
  '--no-first-run',
  '--no-pings',
]

export function chromeExecutable(): string {
  const candidates = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    chromium.executablePath(),
  ].filter((candidate): candidate is string => Boolean(candidate))
  const found = candidates.find((candidate) => existsSync(candidate))
  if (!found) throw new Error('No Chrome executable found. Install Google Chrome or set CHROME_PATH.')
  return found
}

export interface GuardState {
  readonly blocked: string[]
  readonly pageErrors: string[]
}

export const newGuardState = (): GuardState => ({ blocked: [], pageErrors: [] })

export interface HttpOutcome {
  readonly status: number
  readonly text: string
  readonly wwwAuthenticate: string | null
}

export interface RunningServer {
  readonly url: string
  readonly dataDir: string
  readonly env: Readonly<Record<string, string>>
  restart: () => Effect.Effect<void, HarnessError | HttpStepError, HttpClient.HttpClient>
  stop: () => Promise<void>
}

export interface ServerOptions {
  readonly env?: Readonly<Record<string, string>>
}

const secret = () => randomBytes(32).toString('hex')

async function reservePort(): Promise<string> {
  const { promise, reject, resolve } = Promise.withResolvers<string>()
  const reservation = createServer()
  reservation.once('error', reject)
  reservation.listen(0, '127.0.0.1', () => {
    const address = reservation.address()
    if (address === null || typeof address === 'string') {
      reservation.close()
      reject(new Error('Could not reserve a local port.'))
      return
    }
    const port = String(address.port)
    reservation.close((error) => (error ? reject(error) : resolve(port)))
  })
  return promise
}

class ServerProcess {
  readonly url: string
  readonly dataDir: string
  readonly env: Record<string, string>
  private child: ChildProcess | null = null
  private output = ''
  private spawnError: string | null = null

  constructor(url: string, dataDir: string, env: Record<string, string>) {
    this.url = url
    this.dataDir = dataDir
    this.env = env
  }

  exitedMessage(): string | null {
    if (this.spawnError !== null) return this.spawnError
    if (!this.child) return null
    if (this.child.exitCode !== null || this.child.signalCode !== null) {
      const tail = this.output.slice(-4000).trim()
      return `Server exited (${this.child.exitCode ?? this.child.signalCode})${tail ? `: ${tail}` : ''}`
    }
    return null
  }

  spawnEffect(): Effect.Effect<void, HarnessError> {
    return Effect.try({
      try: () => {
        if (!existsSync(join(repoRoot, 'build/server.mjs')))
          throw new Error('Run npm run build before running e2e journeys.')
        this.spawnError = null
        const child = spawn(process.execPath, ['build/server.mjs'], {
          cwd: repoRoot,
          env: this.env,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        this.child = child
        const collect = (chunk: Buffer) => {
          this.output = (this.output + chunk.toString('utf8')).slice(-16000)
        }
        child.stdout?.on('data', collect)
        child.stderr?.on('data', collect)
        child.once('error', (error) => {
          this.spawnError = `Server process error: ${error.message}`
        })
      },
      catch: (cause) => new HarnessError({ step: 'spawn server', message: messageOf(cause), cause }),
    })
  }

  waitForHealth(client: HttpClient.HttpClient): Effect.Effect<void, HarnessError | HttpStepError> {
    const self = this
    return Effect.gen(function* () {
      for (let attempt = 0; attempt < 240; attempt++) {
        const failure = self.exitedMessage()
        if (failure !== null)
          return yield* Effect.fail(
            new HarnessError({
              step: 'start server',
              message: failure,
              cause: new Error(failure),
            }),
          )
        const status = yield* client.get(self.url + '/api/health').pipe(
          Effect.map((response) => response.status),
          Effect.match({
            onFailure: () => null,
            onSuccess: (value) => value,
          }),
        )
        if (status === 200) return
        yield* Effect.sleep('50 millis')
      }
      const tail = self.output.slice(-2000).trim()
      return yield* Effect.fail(
        new HarnessError({
          step: 'start server',
          message: `Health check timed out.${tail ? ` ${tail}` : ''}`,
          cause: new Error('Health check timed out.'),
        }),
      )
    })
  }

  async stopChild(): Promise<void> {
    const child = this.child
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      this.child = null
      return
    }
    const exited = once(child, 'exit').then(() => undefined)
    child.kill('SIGTERM')
    const timedOut = Promise.withResolvers<void>()
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      timedOut.resolve()
    }, 3000)
    timer.unref?.()
    await Promise.race([exited, timedOut.promise])
    clearTimeout(timer)
    this.child = null
  }
}

const serverResource = (options: ServerOptions = {}) =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient
      if (!existsSync(join(repoRoot, 'build/server.mjs')))
        return yield* Effect.fail(
          new HarnessError({
            step: 'start server',
            message: 'Run npm run build before running e2e journeys.',
            cause: new Error('build/server.mjs is missing'),
          }),
        )
      const dataDir = yield* Effect.tryPromise({
        try: () => mkdtemp(join(tmpdir(), 'execution-e2e-')),
        catch: (cause) => new HarnessError({ step: 'create data dir', message: messageOf(cause), cause }),
      })
      const start = Effect.gen(function* () {
        const port = yield* Effect.tryPromise({
          try: () => reservePort(),
          catch: (cause) => new HarnessError({ step: 'reserve port', message: messageOf(cause), cause }),
        })
        const url = 'http://127.0.0.1:' + port
        const env: Record<string, string> = {
          ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
          INBOUND_EMAIL_SECRET: secret(),
          ADMIN_TOKEN: secret(),
          CREDENTIALS_KEY: secret(),
          BETTER_AUTH_SECRET: secret(),
          MCP_TOKEN: secret(),
          ...options.env,
          HOST: '127.0.0.1',
          PORT: port,
          PUBLIC_URL: url,
          ENVIRONMENT: 'development',
          DATA_DIR: dataDir,
        }
        const processHandle = new ServerProcess(url, dataDir, env)
        const stop = async () => {
          await processHandle.stopChild()
          await rm(dataDir, { recursive: true, force: true, maxRetries: 3 })
        }
        const handle: RunningServer = {
          url,
          dataDir,
          env,
          stop,
          restart: () =>
            Effect.gen(function* () {
              const activeClient = yield* HttpClient.HttpClient
              yield* Effect.promise(() => processHandle.stopChild())
              yield* processHandle.spawnEffect()
              yield* processHandle.waitForHealth(activeClient)
            }),
        }
        yield* Effect.gen(function* () {
          yield* processHandle.spawnEffect()
          yield* processHandle.waitForHealth(client)
        }).pipe(
          Effect.tapError(() =>
            Effect.promise(() =>
              processHandle
                .stopChild()
                .then(() => rm(dataDir, { recursive: true, force: true }))
                .catch(() => undefined),
            ),
          ),
        )
        return handle
      })
      return yield* start.pipe(
        Effect.tapError(() =>
          Effect.promise(() => rm(dataDir, { recursive: true, force: true }).catch(() => undefined)),
        ),
      )
    }),
    (server) => Effect.promise(() => server.stop().catch(() => undefined)),
  )

const browserResource = Effect.acquireRelease(
  Effect.tryPromise({
    try: () => chromium.launch({ executablePath: chromeExecutable(), headless: true, args: chromeArgs }),
    catch: (cause) => new HarnessError({ step: 'launch browser', message: messageOf(cause), cause }),
  }),
  (browser) => Effect.promise(() => browser.close().catch(() => undefined)),
)

const createPage = async (
  browser: Browser,
  origin: string,
  guard: GuardState,
  viewport: { width: number; height: number },
): Promise<Page> => {
  const page = await browser.newPage({ viewport })
  page.setDefaultTimeout(8000)
  page.on('pageerror', (error) => guard.pageErrors.push(error.message))
  await page.route(
    (url) => localProtocols[url.protocol] !== true && url.origin !== origin,
    async (route) => {
      guard.blocked.push(route.request().url())
      await route.abort('blockedbyclient')
    },
  )
  return page
}

export const pageResource = (
  browser: Browser,
  origin: string,
  guard: GuardState,
  viewport: { width: number; height: number } = { width: 1440, height: 920 },
) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: () => createPage(browser, origin, guard, viewport),
      catch: (cause) => new BrowserStepError({ step: 'open page', message: messageOf(cause), cause }),
    }),
    (page) => Effect.promise(() => page.close().catch(() => undefined)),
  )

// One Promise boundary per Playwright SDK call, mapped into a typed error.
export const browserOp = <A>(step: string, operation: () => Promise<A>): Effect.Effect<A, BrowserStepError> =>
  Effect.tryPromise({
    try: operation,
    catch: (cause) => new BrowserStepError({ step, message: messageOf(cause), cause }),
  })

export const goto = (page: Page, url: string, step = 'navigate'): Effect.Effect<void, BrowserStepError> =>
  browserOp(step, () => page.goto(url).then(() => undefined))

export const clickButton = (
  page: Page,
  name: string,
  step = `click ${name}`,
): Effect.Effect<void, BrowserStepError> =>
  browserOp(step, () => page.getByRole('button', { name, exact: true }).click())

export const clickText = (
  page: Page,
  text: string,
  step = `click text ${text}`,
): Effect.Effect<void, BrowserStepError> =>
  browserOp(step, () => page.getByText(text, { exact: true }).first().click())

export const fillLabel = (page: Page, label: string, value: string): Effect.Effect<void, BrowserStepError> =>
  browserOp(`fill ${label}`, () => page.getByLabel(label, { exact: true }).fill(value))

export const waitText = (
  page: Page,
  text: string,
  step = `wait for ${text}`,
): Effect.Effect<void, BrowserStepError> =>
  browserOp(step, () =>
    page
      .getByText(text, { exact: true })
      .first()
      .waitFor()
      .then(() => undefined),
  )

export const waitButton = (
  page: Page,
  name: string,
  step = `wait for button ${name}`,
): Effect.Effect<void, BrowserStepError> =>
  browserOp(step, () =>
    page
      .getByRole('button', { name, exact: true })
      .waitFor()
      .then(() => undefined),
  )

export const navigateTo = (page: Page, name: string): Effect.Effect<void, BrowserStepError> =>
  Effect.gen(function* () {
    const button = (label: string) => page.getByRole('button', { name: label, exact: true })
    yield* browserOp('wait for topbar', () =>
      page
        .locator('.topbar')
        .waitFor()
        .then(() => undefined),
    )
    if (yield* browserOp('check open navigation', () => button('Open navigation').isVisible()))
      yield* browserOp('open navigation', () => button('Open navigation').click())
    const target = page.locator('nav').getByRole('button', {
      name: new RegExp('^' + name + '(?: \\d+\\+?)?$'),
    })
    const visible = yield* browserOp(`${name} navigation visibility`, () => target.isVisible())
    if (!visible) {
      if (yield* browserOp('more pages visibility', () => button('More pages').isVisible()))
        yield* browserOp('open more pages', () => button('More pages').click())
    }
    yield* browserOp(`navigate to ${name}`, () => target.click())
  })

export const sendRequest = (
  step: string,
  request: HttpClientRequest.HttpClientRequest,
): Effect.Effect<HttpOutcome, HttpStepError, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const response = yield* client
      .execute(request)
      .pipe(
        Effect.mapError((cause) => new HttpStepError({ step, status: 0, message: messageOf(cause), cause })),
      )
    const text = yield* response.text.pipe(
      Effect.mapError(
        (cause) => new HttpStepError({ step, status: response.status, message: messageOf(cause), cause }),
      ),
    )
    const wwwAuthenticate = Option.getOrUndefined(Headers.get(response.headers, 'www-authenticate')) ?? null
    return { status: response.status, text, wwwAuthenticate }
  })

export interface McpPostOptions {
  readonly token?: string
  readonly authorization?: string
  readonly origin?: string
  readonly protocolVersion?: string
}

export const mcpPost = (
  serverUrl: string,
  body: unknown,
  options: McpPostOptions = {},
): Effect.Effect<HttpOutcome, HttpStepError, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    let request = HttpClientRequest.post(serverUrl + '/mcp').pipe(
      HttpClientRequest.setHeader('Content-Type', 'application/json'),
      HttpClientRequest.setHeader('Accept', 'application/json'),
      HttpClientRequest.bodyJsonUnsafe(body),
    )
    if (options.authorization !== undefined)
      request = HttpClientRequest.setHeader('Authorization', options.authorization)(request)
    else if (options.token !== undefined)
      request = HttpClientRequest.setHeader('Authorization', 'Bearer ' + options.token)(request)
    if (options.origin !== undefined) request = HttpClientRequest.setHeader('Origin', options.origin)(request)
    if (options.protocolVersion !== undefined)
      request = HttpClientRequest.setHeader('MCP-Protocol-Version', options.protocolVersion)(request)
    return yield* sendRequest('POST /mcp', request)
  })

export const envelopeOf = (label: string, outcome: HttpOutcome): Effect.Effect<McpEnvelope, ContractError> =>
  Effect.gen(function* () {
    const raw = yield* parseJson(label, outcome.text)
    return yield* decode(McpEnvelopeSchema, label, raw)
  })

export const rpcResult = <S extends Schema.ConstraintDecoder<unknown>>(
  label: string,
  schema: S,
  envelope: McpEnvelope,
): Effect.Effect<S['Type'], ContractError> =>
  Effect.gen(function* () {
    if (envelope.error)
      return yield* Effect.fail(
        new ContractError({ schema: label, message: 'Unexpected JSON-RPC error: ' + envelope.error.message }),
      )
    if (envelope.result === undefined)
      return yield* Effect.fail(new ContractError({ schema: label, message: 'Missing result.' }))
    return yield* decode(schema, label, envelope.result)
  })

export const rpcCall = (
  serverUrl: string,
  token: string | null,
  method: string,
  params: unknown,
  id = 1,
): Effect.Effect<McpEnvelope, ContractError | HttpStepError, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const outcome = yield* mcpPost(
      serverUrl,
      {
        jsonrpc: '2.0',
        id,
        method,
        ...(params === undefined ? {} : { params }),
      },
      token === null ? {} : { token },
    )
    return yield* envelopeOf(`mcp ${method}`, outcome)
  })

export const toolSuccess = <S extends Schema.ConstraintDecoder<unknown>>(
  label: string,
  schema: S,
  envelope: McpEnvelope,
): Effect.Effect<S['Type'], ContractError | McpToolFailure> =>
  Effect.gen(function* () {
    if (envelope.error)
      return yield* Effect.fail(new McpToolFailure({ tool: label, message: envelope.error.message }))
    if (envelope.result === undefined)
      return yield* Effect.fail(new ContractError({ schema: label, message: 'Missing result.' }))
    const result: ToolResult = yield* decode(ToolResultSchema, label, envelope.result)
    const text = result.content[0]?.text
    if (text === undefined)
      return yield* Effect.fail(new ContractError({ schema: label, message: 'Empty tool result.' }))
    if (result.isError === true) {
      const rawError = yield* parseJson(label + ' error', text)
      const error = yield* decode(RuntimeErrorSchema, label + ' error', rawError)
      return yield* Effect.fail(new McpToolFailure({ tool: label, message: error.error }))
    }
    const raw = yield* parseJson(label, text)
    return yield* decode(schema, label, raw)
  })

export const toolError = (label: string, envelope: McpEnvelope): Effect.Effect<string, ContractError> =>
  Effect.gen(function* () {
    if (envelope.error)
      return yield* Effect.fail(
        new ContractError({
          schema: label,
          message: 'Expected a tool error, got ' + envelope.error.message,
        }),
      )
    if (envelope.result === undefined)
      return yield* Effect.fail(new ContractError({ schema: label, message: 'Missing result.' }))
    const result = yield* decode(ToolResultSchema, label, envelope.result)
    const text = result.content[0]?.text
    if (result.isError !== true || text === undefined)
      return yield* Effect.fail(
        new ContractError({ schema: label, message: 'Expected the tool to refuse the input.' }),
      )
    const raw = yield* parseJson(label + ' error', text)
    const error = yield* decode(RuntimeErrorSchema, label + ' error', raw)
    return error.error
  })

export const rpcErrorOf = (
  label: string,
  envelope: McpEnvelope,
): Effect.Effect<{ code: number; message: string }, ContractError> =>
  Effect.gen(function* () {
    if (!envelope.error)
      return yield* Effect.fail(
        new ContractError({ schema: label, message: 'Expected a JSON-RPC error response.' }),
      )
    return envelope.error
  })

export const runtimeErrorOf = (label: string, outcome: HttpOutcome): Effect.Effect<string, ContractError> =>
  Effect.gen(function* () {
    const raw = yield* parseJson(label, outcome.text)
    const body = yield* decode(RuntimeErrorSchema, label, raw)
    return body.error
  })

export const snapshotOf = (page: Page, baseUrl: string): Effect.Effect<unknown, BrowserStepError> =>
  browserOp('read workspace snapshot', async () => {
    const response = await page.request.get(baseUrl + '/api/workspace')
    return (await response.json()) as unknown
  })

export { browserResource, serverResource }
