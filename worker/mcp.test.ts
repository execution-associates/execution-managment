import { Cause, Effect, Exit } from 'effect'
import { expect, it, vi } from 'vitest'
import { Bindings } from './effects'
import { handleMcpEffect } from './mcp'
import type { Env } from './platform'

vi.mock('./site', async () => {
  const { Effect } = await import('effect')
  const { HttpError } = await import('./http')
  return {
    draftLandingPage: (_env: unknown, args: Record<string, unknown>) => {
      if (args.slug === 'defect') return Effect.die(new Error('provider defect'))
      if (args.slug === 'interrupt') return Effect.interrupt
      if (args.slug === 'invalid') return Effect.fail(new HttpError(400, 'Bad input.'))
      if (args.slug === 'typed') return Effect.fail(new Error('unexpected typed error'))
      return Effect.succeed({ status: 'draft' })
    },
  }
})

const token = 'm'.repeat(32)
const env = {
  MCP_TOKEN: token,
  MCP_SCOPES: 'website:draft',
  DB: {
    prepare: () => ({
      first: async () => ({ block_shared: 0 }),
    }),
  },
} as unknown as Env

const call = (slug: string, id: string | number = 1) =>
  handleMcpEffect(
    new Request('https://crm.example.org/mcp', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: {
          name: 'draft_landing_page',
          arguments: {
            slug,
            copy: { headline: 'Headline', introduction: 'Intro', action: 'Act' },
          },
        },
      }),
    }),
  ).pipe(Effect.provideService(Bindings, env))

it('turns MCP tool defects into JSON-RPC -32603 with the request id, not HTTP 500', async () => {
  const response = await Effect.runPromise(call('defect', 'request-7'))
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({
    jsonrpc: '2.0',
    id: 'request-7',
    error: { code: -32603, message: 'The tool failed.' },
  })
})

it('keeps typed MCP tool failures separate from defects', async () => {
  const http = await Effect.runPromise(call('invalid', 2))
  expect(await http.json()).toEqual({
    jsonrpc: '2.0',
    id: 2,
    result: { content: [{ type: 'text', text: '{"error":"Bad input."}' }], isError: true },
  })
  const typed = await Effect.runPromise(call('typed', 3))
  expect(await typed.json()).toEqual({
    jsonrpc: '2.0',
    id: 3,
    error: { code: -32603, message: 'The tool failed.' },
  })
})

it('preserves interruption of an MCP tool call', async () => {
  const exit = await Effect.runPromiseExit(call('interrupt', 4))
  expect(Exit.isFailure(exit)).toBe(true)
  if (Exit.isFailure(exit)) expect(Cause.hasInterruptsOnly(exit.cause)).toBe(true)
})
