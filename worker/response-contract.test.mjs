import { Effect } from 'effect'
import { expect, it } from 'vitest'
import { AccessInfo } from '../src/contracts'
import { personalTools } from '../src/mcp-policy'
import { reply } from './http'

it('rejects unexpected stored MCP tool names before sending a successful response', async () => {
  const access = { grants: personalTools, version: 'v1', connected: true }
  const allowed = await Effect.runPromise(reply(AccessInfo, access))
  expect(await allowed.json()).toEqual(access)
  const failure = await Effect.runPromise(Effect.flip(reply(AccessInfo, { ...access, lastTool: 'invalid-private-value' })))
  expect(failure.status).toBe(500)
  expect(failure.message).not.toContain('invalid-private-value')
})
