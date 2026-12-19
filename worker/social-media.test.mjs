import * as Fx from './effects'
import { emptyWorkspace } from '../src/model'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { localFiles, openDatabase } from '../vm/storage.mjs'
import {
  hostedSocialMediaError,
  pruneSocialMedia,
  servePublicSocialMedia,
  socialMediaRoute,
  uploadSocialMedia,
} from './social-media'
import { dispatchSocialPosts } from './integrations'
import worker from './index'
import { publicSocialMediaUrl, socialPostError } from '../src/social'
import * as adaptlypost from './adaptlypost'

vi.mock('./adaptlypost', () => ({
  listAccounts: vi.fn(),
  preparePost: vi.fn(),
  submitPost: vi.fn(),
  checkPost: vi.fn(),
}))

const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3, 4])
const member = (id, access = ['Social']) => ({
  id,
  name: id,
  email: id + '@example.com',
  role: 'member',
  access,
  quotaGB: 1,
  active: true,
})
const alice = member('alice')
const bob = member('bob')
const outsider = member('carol', ['Files'])
let dir, env, posts

beforeEach(async () => {
  vi.resetAllMocks()
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Outbound requests are forbidden in this test')))
  dir = mkdtempSync(join(tmpdir(), 'crm-social-media-'))
  env = {
    DB: openDatabase(dir),
    FILES: localFiles(dir),
    PUBLIC_URL: 'https://crm.example.com',
    WEBSITE_ORIGIN: 'https://www.example.com',
    SOCIAL_PUBLISH_ENABLED: 'true',
    ADAPTLYPOST_API_KEY: 'adaptly-key',
  }
  posts = []
  await env.DB.prepare(
    "INSERT INTO workspace_state (id, document, revision, last_write, updated_at) VALUES (1, ?, 0, '', '')",
  )
    .bind(JSON.stringify({ ...emptyWorkspace(), posts, members: [alice, bob, outsider] }))
    .run()
})
afterEach(() => {
  env.DB.close()
  rmSync(dir, { recursive: true, force: true })
  const network = globalThis.fetch
  vi.unstubAllGlobals()
  expect(network).not.toHaveBeenCalled()
})

const auth = (who) => ({ member: who, state: { workspace: { posts }, revision: 0 }, sessionHash: 'x' })
async function savePosts(next) {
  posts = next
  await env.DB.prepare('UPDATE workspace_state SET document=? WHERE id=1')
    .bind(JSON.stringify({ ...emptyWorkspace(), posts, members: [alice, bob, outsider] }))
    .run()
}
function uploadRequest(body = png, type = 'image/png', headers = {}) {
  return new Request('https://crm.example.com/api/social/media', {
    method: 'POST',
    headers: {
      'Content-Type': type,
      'Content-Length': String(body.byteLength),
      'X-File-Name': encodeURIComponent('Launch photo.png'),
      ...headers,
    },
    body,
  })
}
async function upload(who = alice) {
  const response = await Fx.run(uploadSocialMedia(uploadRequest(), env, auth(who)))
  expect(response.status).toBe(201)
  return (await response.json()).media
}
const post = (media, patch = {}) => ({
  id: 'post-1',
  text: 'Launch day',
  platform: 'Instagram',
  scheduledAt: new Date(Date.now() - 60_000).toISOString(),
  status: 'scheduled',
  fileId: '',
  provider: 'adaptlypost',
  accountId: 'account-1',
  mediaUrl: media.url,
  mediaApproved: true,
  ...patch,
})
const publicGet = (media, init) =>
  Fx.run(servePublicSocialMedia(new Request(media.url, init), env, media.id, media.url.split('.').pop()))
const count = async () => await env.DB.prepare('SELECT count(*) AS n FROM social_media').first('n')

it('stores a verified upload privately and returns a public website-origin URL', async () => {
  const media = await upload()
  expect(media).toMatchObject({ name: 'Launch photo.png', type: 'image/png', size: png.byteLength })
  expect(media.url).toMatch(/^https:\/\/www\.example\.com\/social-media\/[A-Za-z0-9_-]{43}\.png$/)
  expect(publicSocialMediaUrl(media.url, [env.PUBLIC_URL, env.WEBSITE_ORIGIN])).toBe(media.url)
  expect(socialPostError(post(media), [env.PUBLIC_URL])).toBeUndefined()
  const row = await env.DB.prepare('SELECT owner_id, size, released_at FROM social_media').first()
  expect(row).toMatchObject({ owner_id: 'alice', size: png.byteLength })
  expect(row.released_at).not.toBeNull()
  // Unattached uploads are not public.
  expect((await publicGet(media)).status).toBe(404)
})

it('keeps the CRM origin private apart from the hosted media route', () => {
  expect(publicSocialMediaUrl('https://crm.example.com/files/a.png', ['https://crm.example.com'])).toBe(
    undefined,
  )
  expect(
    publicSocialMediaUrl('https://crm.example.com/social-media/short.png', ['https://crm.example.com']),
  ).toBe(undefined)
})

it.each([
  [
    'a disguised file',
    () => uploadRequest(new TextEncoder().encode('<html><script>x</script>'), 'image/png'),
    415,
  ],
  ['a mismatched type', () => uploadRequest(png, 'image/jpeg'), 415],
  ['an unsupported type', () => uploadRequest(png, 'image/svg+xml'), 415],
  [
    'an oversized image',
    () => uploadRequest(png, 'image/png', { 'Content-Length': String(21 * 1024 ** 2) }),
    413,
  ],
  [
    'a truncated upload',
    () => uploadRequest(png, 'image/png', { 'Content-Length': String(png.byteLength + 5) }),
    400,
  ],
])('rejects %s without leaving stored data', async (_name, request, status) => {
  await expect(Fx.run(uploadSocialMedia(request(), env, auth(alice)))).rejects.toMatchObject({ status })
  expect(await count()).toBe(0)
})

it('requires Social access, a public HTTPS origin and remaining quota', async () => {
  await expect(Fx.run(uploadSocialMedia(uploadRequest(), env, auth(outsider)))).rejects.toMatchObject({
    status: 403,
  })
  const local = { ...env, PUBLIC_URL: undefined, WEBSITE_ORIGIN: undefined }
  const request = new Request('http://127.0.0.1:8787/api/social/media', {
    method: 'POST',
    headers: { 'Content-Type': 'image/png', 'Content-Length': String(png.byteLength) },
    body: png,
  })
  await expect(Fx.run(uploadSocialMedia(request, local, auth(alice)))).rejects.toMatchObject({ status: 503 })
  await expect(
    Fx.run(uploadSocialMedia(uploadRequest(), env, auth({ ...alice, quotaGB: 0 }))),
  ).rejects.toMatchObject({
    status: 413,
  })
  expect(await count()).toBe(0)
})

it('limits signed-in previews to the uploader until media is attached to a post', async () => {
  const media = await upload()
  const preview = (who) =>
    Fx.run(
      socialMediaRoute(
        new Request('https://crm.example.com/api/social/media/' + media.id),
        env,
        auth(who),
        media.id,
      ),
    )
  const response = await preview(alice)
  expect(response.status).toBe(200)
  expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(png)
  await expect(preview(bob)).rejects.toMatchObject({ status: 404 })
  await expect(preview(outsider)).rejects.toMatchObject({ status: 403 })
  await savePosts([post(media, { status: 'draft' })])
  expect((await preview(bob)).status).toBe(200)
  const remove = (who) =>
    Fx.run(
      socialMediaRoute(
        new Request('https://crm.example.com/api/social/media/' + media.id, { method: 'DELETE' }),
        env,
        auth(who),
        media.id,
      ),
    )
  await expect(remove(bob)).rejects.toMatchObject({ status: 404 })
  await expect(remove(alice)).rejects.toMatchObject({ status: 409 })
  await savePosts([])
  expect((await remove(alice)).status).toBe(200)
  expect(await count()).toBe(0)
})

it('serves media publicly only once a referencing post is due or sent', async () => {
  const media = await upload()
  const future = new Date(Date.now() + 60 * 60_000).toISOString()
  for (const [patch, status] of [
    [{ status: 'draft' }, 404],
    [{ status: 'scheduled', scheduledAt: future }, 404],
    [{ status: 'scheduled', scheduledAt: new Date(Date.now() + 30_000).toISOString() }, 404],
    [{ status: 'scheduled', mediaApproved: false }, 404],
    [{ status: 'failed' }, 404],
    [{ status: 'scheduled' }, 200],
    [{ status: 'publishing' }, 200],
    [{ status: 'published' }, 200],
    [{ status: 'review' }, 200],
  ]) {
    await savePosts([post(media, patch)])
    expect((await publicGet(media)).status, JSON.stringify(patch)).toBe(status)
  }
  const response = await publicGet(media, { headers: { Range: 'bytes=0-7' } })
  expect(response.status).toBe(206)
  expect(response.headers.get('Content-Type')).toBe('image/png')
  expect(response.headers.get('Content-Range')).toBe(`bytes 0-7/${png.byteLength}`)
  expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
  expect(response.headers.get('Content-Security-Policy')).toContain('sandbox')
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(png.slice(0, 8))
  // A different extension is not the same media.
  expect((await Fx.run(servePublicSocialMedia(new Request(media.url), env, media.id, 'mp4'))).status).toBe(
    404,
  )
  // The worker routes the public path without a session and ignores cookies.
  const routed = await worker.fetch(new Request(media.url, { headers: { Cookie: 'session=forged' } }), env)
  expect(routed.status).toBe(200)
})

it('prunes unreferenced uploads after a day and published media after the retention period', async () => {
  const orphan = await upload()
  const draft = await upload()
  const published = await upload()
  await savePosts([
    post(draft, { id: 'draft', status: 'draft' }),
    post(published, { id: 'published', status: 'published' }),
  ])
  const day = 24 * 60 * 60_000
  const now = Date.now()
  await Fx.run(pruneSocialMedia(env, { posts }, now))
  expect(await count()).toBe(3)
  await Fx.run(pruneSocialMedia(env, { posts }, now + day + 1))
  expect(await count()).toBe(2)
  expect(await env.FILES.get('social/' + orphan.id)).toBeNull()
  await Fx.run(pruneSocialMedia(env, { posts }, now + 31 * day))
  expect(await count()).toBe(1)
  expect(await env.FILES.get('social/' + published.id)).toBeNull()
  expect(await env.FILES.get('social/' + draft.id)).not.toBeNull()
  // Removing media from a draft starts the grace period; reattaching it cancels it.
  await Fx.run(pruneSocialMedia(env, { posts: [] }, now + 32 * day))
  await Fx.run(pruneSocialMedia(env, { posts }, now + 32 * day + 1))
  await Fx.run(pruneSocialMedia(env, { posts }, now + 40 * day))
  expect(await count()).toBe(1)
})

it('rotates retention checks past a full batch of uploads', async () => {
  const now = 2 * 86400000
  await env.DB.prepare(
    `WITH RECURSIVE nums(n) AS (
    SELECT 1 UNION ALL SELECT n+1 FROM nums WHERE n<251
  ) INSERT INTO social_media(id,owner_id,name,media_type,ext,size,created_at,released_at)
  SELECT printf('%03d',n),'alice','post','image/png','png',16,0,CASE WHEN n=251 THEN 0 ELSE ? END FROM nums`,
  )
    .bind(now)
    .run()
  await Fx.run(pruneSocialMedia(env, { posts: [] }, now))
  expect(await count()).toBe(251)
  await Fx.run(pruneSocialMedia(env, { posts: [] }, now + 60000))
  expect(await count()).toBe(250)
})

it('fails a scheduled post whose uploaded media was removed instead of sending it', async () => {
  const media = await upload()
  await savePosts([post(media)])
  expect(await Fx.run(hostedSocialMediaError(env, posts[0]))).toBeUndefined()
  await env.FILES.delete('social/' + media.id)
  await env.DB.prepare('DELETE FROM social_media').run()
  expect(await Fx.run(hostedSocialMediaError(env, posts[0]))).toContain('no longer available')
  const workspace = { posts: [...posts] }
  await Fx.run(
    dispatchSocialPosts(env, workspace, async (update) => {
      Object.assign(workspace, await update(workspace))
    }),
  )
  expect(workspace.posts[0]).toMatchObject({
    status: 'failed',
    error: expect.stringContaining('Upload it again'),
  })
  expect(adaptlypost.preparePost).not.toHaveBeenCalled()
  expect(adaptlypost.submitPost).not.toHaveBeenCalled()
})
