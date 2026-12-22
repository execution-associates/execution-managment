import { it, expect, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { check, connect, detect, target } from '../public/crm-mcp.mjs'
import { chatPrompt, personalPrompt } from '../src/personal-connection'
const previous = 'https://exa.example.org/mcp'
const endpoint = 'https://chamber.example.org/mcp'
const key = 'exa_mcp_' + 'q'.repeat(43)
const secret = () => key
const rpc = (tools = ['list_team']) =>
  vi.fn(async (url, init) => {
    expect(url).toBe(endpoint)
    expect(init.redirect).toBe('error')
    expect(init.credentials).toBe('omit')
    expect(init.headers.Authorization).toBe('Bearer ' + key)
    const { id, method } = JSON.parse(init.body)
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    const result =
      method === 'initialize'
        ? { serverInfo: { name: 'execution-managment' } }
        : { tools: tools.map((name) => ({ name })) }
    return Response.json({ jsonrpc: '2.0', id, result })
  })
it('preserves a supplied domain and stops before any credential, process or network access until a mismatch is confirmed', async () => {
  const obtain = vi.fn(secret),
    execute = vi.fn(),
    request = rpc()
  await expect(
    connect({ endpoint, previous, secret: obtain, client: 'codex' }, { execute, request }),
  ).rejects.toThrow(/Confirm/)
  expect(obtain).not.toHaveBeenCalled()
  expect(execute).not.toHaveBeenCalled()
  expect(request).not.toHaveBeenCalled()
  expect(target(endpoint, previous, endpoint)).toBe(endpoint)
  expect(target(endpoint, endpoint)).toBe(endpoint)
  for (const bad of [
    endpoint + '?key=test',
    endpoint + '#test',
    endpoint + '/',
    endpoint.replace('https', 'http'),
    endpoint.replace('chamber', 'exa@chamber'),
  ])
    expect(() => target(bad)).toThrow()
})
it.each(['codex', 'claude'])(
  'connects only the confirmed second workspace using %s and lists tools without calling them',
  async (client) => {
    const home = mkdtempSync(join(tmpdir(), 'crm-connect-test-'))
    const request = rpc()
    const execute = vi.fn((app, args) => {
      expect(app).toBe(client)
      expect(JSON.stringify(args)).not.toContain(key)
      return { status: 0, stdout: args[1] === 'get' ? args[2] + ' ' + endpoint : '' }
    })
    const vault = vi.fn(() => key)
    try {
      const result = await connect(
        { endpoint, previous, confirmed: endpoint, client, secret },
        { request, execute, vault, home },
      )
      expect(result.status).toBe('Connected')
      expect(result.tools).toEqual(['list_team'])
      expect(JSON.stringify(result)).not.toContain(key)
      expect(execute.mock.calls[0][1]).toEqual(['--version'])
      expect(execute.mock.calls[1][1]).toContain('status')
      expect(execute.mock.calls[2][1]).toContain(endpoint)
      expect(execute.mock.calls[2][1]).not.toContain(previous)
      expect(request.mock.calls.map(([, req]) => JSON.parse(req.body).method)).toEqual([
        ...Array(2).fill(['initialize', 'notifications/initialized', 'tools/list']).flat(),
      ])
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  },
)
it('rejects wrong credentials, revoked grants and unsupported clients with a UI next step', async () => {
  const obtain = vi.fn(secret)
  await expect(
    connect(
      { endpoint, client: 'codex', secret: obtain },
      { execute: (_, args) => ({ status: args[0] === '--version' ? 0 : 1 }) },
    ),
  ).rejects.toThrow(/Open Codex and sign in/)
  expect(obtain).not.toHaveBeenCalled()
  expect(detect('auto', (app) => ({ status: app === 'codex' ? 0 : 1 }))).toBe('codex')
  expect(() => detect('auto', () => ({ status: 1 }))).toThrow(/Profile/)
  expect(() => detect('other')).toThrow(/Profile/)
  await expect(check(endpoint, key, rpc([]))).rejects.toThrow(/Team → MCP access/)
  await expect(check(endpoint, key, async () => new Response('private', { status: 401 }))).rejects.toThrow(
    /active personal key/,
  )
  await expect(
    check(endpoint, key, async () => {
      throw Error('private')
    }),
  ).rejects.toThrow(/confirmed workspace/)
  await expect(check(endpoint, 'service-token', rpc())).rejects.toThrow(/Personal MCP/)
})
it('keeps the personal and chat prompts separate and free of credentials', () => {
  const prompt = personalPrompt(endpoint, 'codex')
  expect(prompt).toContain(endpoint)
  expect(prompt).toContain('request_secret')
  expect(prompt).toContain('tools/list')
  expect(prompt).toContain('already confirmed')
  expect(prompt).not.toContain(key)
  expect(prompt).not.toContain(previous)
  const chat = chatPrompt(new URL(endpoint).origin, 'claude')
  expect(chat).toContain('one-time pairing code')
  expect(chat).not.toContain('crm-mcp.mjs')
  expect(chat).not.toContain(key)
})
