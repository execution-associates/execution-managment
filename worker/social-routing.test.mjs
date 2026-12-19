import * as Fx from './effects'
import { draftDestination } from './tiktok-destination'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { openDatabase } from '../vm/storage.mjs'
import { dispatchSocialPosts, publishingAccounts } from './integrations'
import * as adaptlypost from './adaptlypost'
import * as robinreach from './robinreach'
import * as zernio from './social-provider'
import { publishLinkedIn } from './providers'

vi.mock('./adaptlypost', () => ({
  listAccounts: vi.fn(),
  preparePost: vi.fn(),
  submitPost: vi.fn(),
  checkPost: vi.fn(),
}))
vi.mock('./robinreach', () => ({
  listAccounts: vi.fn(),
  preparePost: vi.fn(),
  submitPost: vi.fn(),
  checkPost: vi.fn(),
}))
vi.mock('./social-provider', () => ({
  listZernioAccounts: vi.fn(),
  prepareZernioPost: vi.fn(),
  submitZernioPost: vi.fn(),
  checkZernioPost: vi.fn(),
}))
vi.mock('./providers', async (original) => ({ ...(await original()), publishLinkedIn: vi.fn() }))

const shared = { id: 'shared-account', label: 'Example', platform: 'LinkedIn' }
const routes = [
  { provider: 'adaptlypost', api: adaptlypost, other: robinreach, variable: 'ADAPTLYPOST_API_KEY' },
  { provider: 'robinreach', api: robinreach, other: adaptlypost, variable: 'ROBINREACH_API_KEY' },
]
let dir, env
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Outbound requests are forbidden in this test')))
  dir = mkdtempSync(join(tmpdir(), 'crm-social-routing-'))
  env = {
    DB: openDatabase(dir),
    SOCIAL_PUBLISH_ENABLED: 'true',
    ADAPTLYPOST_API_KEY: 'adaptly-key',
    ROBINREACH_API_KEY: 'robin-key',
    ZERNIO_API_KEY: 'zernio-key',
  }
  zernio.listZernioAccounts.mockResolvedValue([shared])
  for (const { api } of routes)
    api.listAccounts.mockResolvedValue([shared, { ...shared, platform: 'TikTok' }])
})
it('verifies the requested TikTok publisher without choosing a different one or leaking profiles', async () => {
  const args = { platform: 'TikTok', provider: 'adaptlypost' }
  expect(await draftDestination(env, args)).toEqual({ provider: 'adaptlypost', accountId: shared.id })
  expect(robinreach.listAccounts).not.toHaveBeenCalled()
  const a = { ...shared, platform: 'TikTok' }
  adaptlypost.listAccounts.mockResolvedValue([a, { ...a, id: 'new' }])
  await expect(draftDestination(env, args)).rejects.toThrow()
  await expect(draftDestination(env, { ...args, accountId: 'wrong' })).rejects.toThrow()
  expect(await draftDestination(env, { ...args, accountId: 'new' })).toEqual({
    provider: 'adaptlypost',
    accountId: 'new',
  })
})
afterEach(() => {
  env.DB.close()
  rmSync(dir, { recursive: true, force: true })
  const network = globalThis.fetch
  vi.unstubAllGlobals()
  expect(network).not.toHaveBeenCalled()
  expect(publishLinkedIn).not.toHaveBeenCalled()
  expect(zernio.prepareZernioPost).not.toHaveBeenCalled()
  expect(zernio.submitZernioPost).not.toHaveBeenCalled()
  expect(zernio.checkZernioPost).not.toHaveBeenCalled()
})

async function schedule(provider) {
  const post = {
    id: 'post-1',
    text: 'Same caption',
    platform: shared.platform,
    accountId: shared.id,
    fileId: '',
    provider,
    status: 'scheduled',
    scheduledAt: '2025-01-01T00:00:00.000Z',
  }
  await env.DB.prepare(
    "INSERT INTO workspace_state (id, document, revision, last_write, updated_at) VALUES (1, ?, 0, '', '')",
  )
    .bind(JSON.stringify({ posts: [post] }))
    .run()
  return post
}
async function tick() {
  const workspace = JSON.parse(
    await env.DB.prepare('SELECT document FROM workspace_state WHERE id=1').first('document'),
  )
  await Fx.run(dispatchSocialPosts(env, workspace, async (update) => {
    Object.assign(workspace, await update(workspace))
    await env.DB.prepare('UPDATE workspace_state SET document=?, revision=revision+1 WHERE id=1')
      .bind(JSON.stringify(workspace))
      .run()
  }))
  return workspace.posts[0]
}

it('keeps account IDs distinct by provider and offers each connected TikTok publisher', async () => {
  expect(await Fx.run(publishingAccounts(env))).toEqual({
    accounts: [
      { ...shared, provider: 'zernio' },
      ...routes.flatMap(({ provider }) => [
        { ...shared, provider },
        { ...shared, platform: 'TikTok', provider },
      ]),
    ],
    errors: [],
  })
  for (const { api, variable } of routes) expect(api.listAccounts).toHaveBeenCalledWith(env[variable])
})

it.each(routes)(
  'isolates a $provider discovery failure and omits the upstream error',
  async ({ api, provider }) => {
    api.listAccounts.mockRejectedValue(new Error('sensitive provider error'))
    const { accounts, errors } = await Fx.run(publishingAccounts(env))
    expect(accounts.map((account) => account.provider)).toEqual([
      'zernio',
      ...routes.filter((r) => r.provider !== provider).flatMap((r) => [r.provider, r.provider]),
    ])
    expect(errors).toHaveLength(1)
    expect(errors[0].toLowerCase()).toContain(provider)
    expect(errors[0]).not.toContain('sensitive')
  },
)

it.each(routes)(
  'submits once and polls only the selected $provider account until publication',
  async ({ api, other, provider, variable }) => {
    const post = await schedule(provider)
    const payload = { account: shared.id, caption: post.text }
    const url = 'https://www.linkedin.com/posts/test'
    api.preparePost.mockResolvedValue(payload)
    api.submitPost.mockResolvedValue('remote-123')
    api.checkPost.mockResolvedValue({ status: 'published', url, error: null })
    const publishing = { ...post, status: 'publishing' }
    expect(await tick()).toEqual(publishing)
    expect(api.preparePost).toHaveBeenCalledWith(env[variable], post)
    expect(api.submitPost).toHaveBeenCalledWith(
      env[variable],
      payload,
      expect.stringMatching(/^[a-f0-9]{64}$/),
    )
    expect(await tick()).toEqual(publishing)
    expect(api.checkPost).not.toHaveBeenCalled()
    await env.DB.prepare('UPDATE social_publish_attempts SET updated_at=0').run()
    const published = { ...post, status: 'published', url }
    expect(await tick()).toEqual(published)
    expect(await tick()).toEqual(published)
    expect(api.checkPost).toHaveBeenCalledWith(env[variable], 'remote-123', publishing)
    expect(api.checkPost).toHaveBeenCalledOnce()
    expect(api.submitPost).toHaveBeenCalledOnce()
    expect(other.preparePost).not.toHaveBeenCalled()
    expect(other.submitPost).not.toHaveBeenCalled()
    expect(other.checkPost).not.toHaveBeenCalled()
  },
)

it.each(routes)(
  'refuses to reroute a scheduled post when $provider is disconnected',
  async ({ provider, variable, api, other }) => {
    await schedule(provider)
    delete env[variable]
    const failed = await tick()
    expect(failed).toMatchObject({ provider, status: 'failed' })
    expect(failed.error.toLowerCase()).toContain(provider)
    expect(api.preparePost).not.toHaveBeenCalled()
    expect(api.submitPost).not.toHaveBeenCalled()
    expect(other.preparePost).not.toHaveBeenCalled()
    expect(other.submitPost).not.toHaveBeenCalled()
  },
)

it.each(routes)(
  'sends an uncertain $provider submission to review without retrying or falling back',
  async ({ provider, api, other }) => {
    await schedule(provider)
    api.preparePost.mockResolvedValue({})
    api.submitPost.mockRejectedValue(new Error('timeout'))
    expect(await tick()).toMatchObject({ provider, status: 'review' })
    expect(await tick()).toMatchObject({ provider, status: 'review' })
    expect(api.submitPost).toHaveBeenCalledOnce()
    expect(other.submitPost).not.toHaveBeenCalled()
  },
)
