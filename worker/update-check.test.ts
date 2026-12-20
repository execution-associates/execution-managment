import * as Fx from './effects'
import { afterEach, it, expect, vi } from 'vitest'
import { emptyWorkspace } from '../src/model'
import { upgradePrompt, compareStable, readReceipt, stableVersion } from '../src/update-check'
import { updateRoute, installation } from './update-check'
import type { AuthContext, Env } from './platform'

const env = { RUNTIME_HOST: 'VM' } as Env
const auth = {
  state: {
    workspace: { ...emptyWorkspace(), company: 'Sensitive company' },
    contactCount: 52000,
    dealCount: 201,
    revision: 100,
  },
  member: { role: 'admin' },
  sessionHash: 'privateSessionHash',
} as AuthContext
const call = (body?: object, who = auth) =>
  Fx.run(updateRoute(
    new Request('https://desk.example/api/updates', {
      method: body ? 'POST' : 'GET',
      headers: { cookie: 'secret', origin: 'https://desk.example', 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    }),
    env,
    who,
  ))
afterEach(() => vi.unstubAllGlobals())
it('reads full counts locally without disclosing records or identifiers', async () => {
  const f = vi.fn()
  vi.stubGlobal('fetch', f)
  const summary = (await (await call()).json()) as ReturnType<typeof installation>
  expect(summary.receipt.counts.contacts).toBe(52000)
  expect(summary.receipt.counts.deals).toBe(201)
  expect(Object.keys(summary.receipt.counts)).toHaveLength(10)
  expect(readReceipt(JSON.stringify({ ...summary.receipt, notes: 'extras' }))).toEqual(summary.receipt)
  expect(JSON.stringify(summary)).not.toMatch(/Sensitive|secret|privateSessionHash/)
  expect(f).not.toHaveBeenCalled()
})
it('checks one fixed public endpoint on request and strips release metadata', async () => {
  const f = vi.fn().mockResolvedValue(
    Response.json({
      tag_name: 'v0.10.2',
      draft: false,
      prerelease: false,
      body: 'untrusted',
      html_url: 'https://example.org',
    }),
  )
  vi.stubGlobal('fetch', f)
  const reply = (await (await call({ action: 'check', url: 'https://desk.example' })).json()) as {
    latest: string
  }
  expect(reply.latest).toBe('v0.10.2')
  expect(JSON.stringify(reply)).not.toMatch(/untrusted|example.org/)
  expect(f).toHaveBeenCalledTimes(1)
  expect(f.mock.calls[0][0]).toBe(
    'https://api.github.com/repos/execution-associates/execution-managment/releases/latest',
  )
  expect(f.mock.calls[0][1].redirect).toBe('error')
  expect(JSON.stringify(f.mock.calls[0])).not.toMatch(/Sensitive|secret|desk.example|52000|cookie/i)
})
it('never interprets errors, redirects, prereleases or invalid versions as current', async () => {
  for (const response of [
    Response.redirect('https://example.org'),
    new Response(null, { status: 429 }),
    Response.json({ tag_name: 'v1.0.0', draft: false, prerelease: true }),
    Response.json({ tag_name: 'v1.0.0/unsafe', draft: false, prerelease: false }),
  ]) {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response))
    await expect(call({ action: 'check' })).rejects.toMatchObject({ status: 502 })
  }
})
it('returns 502 for malformed, non-response or failed release responses including null', async () => {
  const cases = [
    () => Response.json(null),
    () => Response.json([]),
    () => Response.json('v1.0.0'),
    () => Response.json({ tag_name: null, draft: false, prerelease: false }),
    () => Response.json({ tag_name: 'v1.0.0', draft: 'false', prerelease: false }),
    () => new Response('not json', { status: 200 }),
    () => new Response('', { status: 200 }),
    () => new Response(null, { status: 200 }),
    () => Promise.resolve(null),
    () => Promise.reject(new Error('network unreachable')),
    () => {
      throw new Error('synchronous provider failure')
    },
  ]
  for (const make of cases) {
    vi.stubGlobal('fetch', vi.fn(make))
    await expect(call({ action: 'check' })).rejects.toMatchObject({ status: 502 })
  }
})
it('denies non-admin checks and never executes install actions', async () => {
  const f = vi.fn()
  vi.stubGlobal('fetch', f)
  const member = { ...auth, member: { ...auth.member, role: 'manager' as const } }
  await expect(call(undefined, member)).rejects.toMatchObject({ status: 403 })
  await expect(call({ action: 'check' }, member)).rejects.toMatchObject({ status: 403 })
  await expect(call({ action: 'upgrade' })).rejects.toMatchObject({ status: 400 })
  expect(f).not.toHaveBeenCalled()
})
it('compares numbers and keeps upgrade instructions free of counts and injected links', () => {
  const info = installation(env, auth)
  expect(compareStable('v0.10.0', 'v0.9.8')).toBe(1)
  expect(compareStable('v1.0.0', 'v1.0.1')).toBe(-1)
  expect(compareStable('v0.9.8', 'v0.9.8')).toBe(0)
  expect(stableVersion('v1.02.1')).toBe(false)
  expect(upgradePrompt(info, 'v1.2.3')).toContain('releases/tag/v1.2.3')
  expect(upgradePrompt(info, 'v1.2.3')).toContain('on VM')
  expect(upgradePrompt(info, 'evil.example')).not.toMatch(/52000|evil|privateSessionHash|Sensitive/)
  for (const k of [-1, 0.5, '5', null])
    expect(() =>
      readReceipt(JSON.stringify({ ...info.receipt, counts: { ...info.receipt.counts, deals: k } })),
    ).toThrow()
  expect(() => readReceipt(' '.repeat(5000))).toThrow()
})
