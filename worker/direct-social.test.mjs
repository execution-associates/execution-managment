import * as Fx from './effects'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../vm/storage.mjs'
import { providerFields, directNetworks } from '../src/providers'
import { directAccount, submitDirect, checkDirect } from './direct-social'
import { dispatchSocialPosts } from './integrations'
import { credentialsRoute, withCredentials } from './credentials'
const token = 'synthetic-test-secret'
const profiles = {
  facebook: { id: '123', name: 'Page', category: 'Retail' },
  instagram: { user_id: '123', username: 'example' },
  linkedin: { sub: '123', name: 'Tester' },
  x: { data: { id: '123', username: 'tester' } },
}
const domains = {
  facebook: 'graph.facebook.com',
  instagram: 'graph.instagram.com',
  linkedin: 'api.linkedin.com',
  x: 'api.x.com',
}
const key = (p) => ({ [providerFields[p][0]]: token })
const post = (p) => ({
  id: 'test',
  status: 'scheduled',
  scheduledAt: '2024-01-01T00:00:00Z',
  text: 'Test',
  fileId: '',
  accountId: '123',
  provider: p,
  platform: directNetworks[p],
  ...(p === 'instagram' ? { mediaUrl: 'https://public.example.org/clip.mp4', mediaApproved: true } : {}),
})
let dir, env
const reply = (v) => fetch.mockResolvedValueOnce(Response.json(v))
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn())
  dir = mkdtempSync(join(tmpdir(), 'crm-direct-'))
  env = { DB: openDatabase(dir), SOCIAL_PUBLISH_ENABLED: 'true', CREDENTIALS_KEY: crypto.randomUUID() }
})
afterEach(() => {
  vi.unstubAllGlobals()
  env.DB.close()
  rmSync(dir, { recursive: true, force: true })
})
it.each(Object.keys(profiles))('verifies %s and sends only to its pinned API', async (p) => {
  reply(profiles[p])
  reply(
    {
      facebook: { id: '123_124' },
      instagram: { id: '777' },
      linkedin: { id: 'urn:li:share:1234' },
      x: { data: { id: '123' } },
    }[p],
  )
  const result = await submitDirect(key(p), p, post(p))
  expect(result.status).toBe(p === 'instagram' ? 'publishing' : 'published')
  expect(fetch).toHaveBeenCalledTimes(2)
  for (const [url, options] of fetch.mock.calls) {
    expect(new URL(url).hostname).toBe(domains[p])
    expect(options.headers.Authorization).toBe('Bearer ' + token)
    expect(options.redirect).toBe('error')
    expect(url + String(options.body)).not.toContain(token)
  }
})
it('blocks an account swap, unsupported attachments and provider mismatch before a post', async () => {
  reply({ ...profiles.facebook, id: '456' })
  await expect(submitDirect(key('facebook'), 'facebook', post('facebook'))).rejects.toThrow('profile changed')
  await expect(
    submitDirect(key('x'), 'x', {
      ...post('x'),
      mediaUrl: 'https://assets.example.org/a.jpg',
      mediaApproved: true,
    }),
  ).rejects.toThrow()
  await expect(submitDirect(key('x'), 'x', post('facebook'))).rejects.toThrow()
  expect(fetch).toHaveBeenCalledTimes(1)
})
it('does not replay a lost Instagram publish confirmation', async () => {
  const ws = { posts: [post('instagram')] }
  Object.assign(env, key('instagram'))
  await env.DB.prepare(
    "INSERT INTO workspace_state(id,document,revision,last_write,updated_at) VALUES (1,?,0,'','')",
  )
    .bind(JSON.stringify(ws))
    .run()
  const tick = () =>
    Fx.run(dispatchSocialPosts(env, ws, async (fn) => {
      Object.assign(ws, await fn(ws))
      await env.DB.prepare('UPDATE workspace_state SET document=?').bind(JSON.stringify(ws)).run()
    }))
  reply(profiles.instagram)
  reply({ id: '777' })
  await tick()
  expect(ws.posts[0].status).toBe('publishing')
  await env.DB.prepare('UPDATE social_publish_attempts SET updated_at=0').run()
  reply(profiles.instagram)
  reply({ status_code: 'FINISHED' })
  fetch.mockRejectedValueOnce(Error(token))
  await tick()
  await tick()
  expect(ws.posts[0].status).toBe('review')
  expect(JSON.stringify(ws)).not.toContain(token)
  expect(fetch.mock.calls.filter(([url]) => url.endsWith('/media_publish'))).toHaveLength(1)
})
it('does not save failed replacements or expose a secret in errors or the database', async () => {
  const save = (role) =>
    Fx.run(credentialsRoute(
      new Request('https://crm.example.org/api/providers/configure', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'x', ...key('x') }),
      }),
      env,
      { member: { role } },
    ))
  await expect(save('member')).rejects.toMatchObject({ status: 403 })
  expect(fetch).not.toHaveBeenCalled()
  fetch.mockResolvedValueOnce(new Response(token, { status: 401 }))
  await expect(save('admin')).rejects.toThrow('Nothing was saved')
  expect((await Fx.run(withCredentials(env))).X_USER_TOKEN).toBeUndefined()
  reply(profiles.x)
  expect((await save('admin')).ok).toBe(true)
  expect((await Fx.run(withCredentials(env))).X_USER_TOKEN).toBe(token)
  expect(JSON.stringify(await env.DB.prepare('SELECT * FROM provider_credentials').all())).not.toContain(
    token,
  )
  await expect(directAccount('x', 'a\nb')).rejects.toThrow()
})
