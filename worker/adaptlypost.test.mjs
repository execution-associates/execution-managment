import { afterEach, expect, it, vi } from 'vitest'
import { checkPost, listAccounts, preparePost, submitPost } from './adaptlypost'

const key = 'adaptly_test_key_123'
const base = 'https://post.adaptlypost.com/post/api/v1'
const json = (body, status = 200) => new Response(JSON.stringify(body), { status })
const accounts = [
  { id: 'acc_fb', pageId: '1234567890', platform: 'FACEBOOK', displayName: 'Acme Page', status: 'active' },
  { id: 'acc_ig', platform: 'INSTAGRAM', username: 'acme', status: 'active' },
  { id: 'acc_li', platform: 'LINKEDIN', displayName: 'Acme Ltd', status: 'active' },
  { id: 'acc_old', platform: 'LINKEDIN', displayName: 'Expired', status: 'unauthorized' },
  { id: 'acc_tt', platform: 'TIKTOK', displayName: 'Acme TikTok', status: 'active' },
  { id: 'bad id', platform: 'INSTAGRAM', status: 'active' },
]
const valid = { valid: true, outcome: 'PUBLISH_NOW', issues: [], accounts: [{ status: 'READY' }] }
const post = (patch = {}) => ({
  id: 'p1',
  text: 'Hello',
  platform: 'LinkedIn',
  scheduledAt: '2026-12-18T10:00:00.000Z',
  status: 'scheduled',
  fileId: '',
  provider: 'adaptlypost',
  accountId: 'acc_li',
  ...patch,
})

/** Routes mocked fetch calls by "METHOD path" and records them. */
function mock(routes) {
  const calls = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, init) => {
      const call = { url, ...init, body: init.body ? JSON.parse(init.body) : undefined }
      calls.push(call)
      const route = routes[`${init.method} ${url.slice(base.length)}`]
      if (!route) throw new Error('unexpected request ' + url)
      return typeof route === 'function' ? route(call) : route
    }),
  )
  return calls
}
const failure = async (promise) => {
  const error = await promise.then(
    () => undefined,
    (value) => value,
  )
  expect(error?.name).toBe('ProviderError')
  return error
}

afterEach(() => vi.unstubAllGlobals())

it('lists active supported accounts with fixed HTTPS requests and no redirects', async () => {
  const calls = mock({ 'GET /social-accounts': json(accounts) })
  expect(await listAccounts(key)).toEqual([
    { provider: 'adaptlypost', id: '1234567890', platform: 'Facebook', label: 'Acme Page' },
    { provider: 'adaptlypost', id: 'acc_ig', platform: 'Instagram', label: 'acme' },
    { provider: 'adaptlypost', id: 'acc_li', platform: 'LinkedIn', label: 'Acme Ltd' },
    { provider: 'adaptlypost', id: 'acc_tt', platform: 'TikTok', label: 'Acme TikTok' },
  ])
  expect(calls[0]).toMatchObject({
    url: base + '/social-accounts',
    method: 'GET',
    redirect: 'error',
    headers: { Authorization: 'Bearer ' + key },
  })
  expect(calls[0].signal).toBeInstanceOf(AbortSignal)

  mock({ 'GET /social-accounts': json({ data: accounts.slice(1, 2) }) })
  expect(await listAccounts(key)).toHaveLength(1)
  mock({ 'GET /social-accounts': json({ unexpected: true }) })
  await failure(listAccounts(key))
})

it('requires a key and never sends a malformed one', async () => {
  const calls = mock({})
  expect((await failure(listAccounts(''))).status).toBe(503)
  expect((await failure(listAccounts('bad key\r\nX-Injected: 1'))).status).toBe(503)
  expect(calls).toHaveLength(0)
})

it('prepares text and media posts after verifying the account and a dry run', async () => {
  const calls = mock({
    'GET /social-accounts': () => json(accounts),
    'POST /social-posts/validate': () => json(valid),
  })
  expect(await preparePost(key, post())).toEqual({
    platforms: ['LINKEDIN'],
    linkedinConnectionIds: ['acc_li'],
    contentType: 'TEXT',
    text: 'Hello',
    timezone: 'UTC',
  })
  expect(calls.map(({ method, url }) => `${method} ${url}`)).toEqual([
    `GET ${base}/social-accounts`,
    `POST ${base}/social-posts/validate`,
  ])
  expect(
    await preparePost(
      key,
      post({ platform: 'Facebook', accountId: '1234567890', mediaUrl: 'https://cdn.acme.org/a.jpg' }),
    ),
  ).toEqual({
    platforms: ['FACEBOOK'],
    pageIds: ['1234567890'],
    contentType: 'IMAGE',
    text: 'Hello',
    mediaUrls: ['https://cdn.acme.org/a.jpg'],
    timezone: 'UTC',
  })
  expect(
    await preparePost(
      key,
      post({ platform: 'Instagram', accountId: 'acc_ig', text: ' ', mediaUrl: 'https://cdn.acme.org/a.mp4' }),
    ),
  ).toEqual({
    platforms: ['INSTAGRAM'],
    instagramConnectionIds: ['acc_ig'],
    contentType: 'VIDEO',
    mediaUrls: ['https://cdn.acme.org/a.mp4'],
    timezone: 'UTC',
  })
  expect(calls.every((call) => call.body?.scheduledAt === undefined)).toBe(true)
})

it('rejects unsupported posts before contacting AdaptlyPost', async () => {
  const calls = mock({})
  for (const patch of [
    { platform: 'TikTok', mediaUrl: 'https://cdn.acme.org/a.mp4' },
    { platform: 'Unsupported' },
    { accountId: '../social-posts' },
    { accountId: undefined },
    { text: '' },
    { platform: 'Instagram', accountId: 'acc_ig' },
    { mediaUrl: 'http://cdn.acme.org/a.jpg' },
    { mediaUrl: 'https://cdn.acme.org/a.jpg?token=1' },
    { mediaUrl: 'https://cdn.acme.org/a.exe' },
    { mediaUrl: 'https://localhost/a.jpg' },
  ]) {
    const error = await failure(preparePost(key, post(patch)))
    expect([error.status, error.kind]).toEqual([400, 'permanent'])
  }
  expect(calls).toHaveLength(0)
})

it('fails closed when the account or the dry run does not match', async () => {
  let check = valid
  const calls = mock({
    'GET /social-accounts': () => json(accounts),
    'POST /social-posts/validate': () => json(check),
  })
  // Wrong platform for a real ID, a disconnected account, and an unknown ID.
  await failure(preparePost(key, post({ accountId: 'acc_ig' })))
  await failure(preparePost(key, post({ accountId: 'acc_old' })))
  await failure(preparePost(key, post({ platform: 'Facebook', accountId: 'acc_fb' })))
  expect(calls.some(({ method }) => method === 'POST')).toBe(false)
  for (check of [
    { ...valid, valid: false },
    { ...valid, outcome: 'SCHEDULED' },
    { ...valid, outcome: 'DRAFT' },
    { ...valid, issues: [{ severity: 'ERROR', code: 'MEDIA_UNREACHABLE' }] },
    { ...valid, accounts: [{ status: 'BLOCKED' }] },
    {},
  ])
    expect((await failure(preparePost(key, post()))).status).toBe(400)
})

it('submits the prepared body once and returns the remote post ID', async () => {
  const prepared = {
    platforms: ['LINKEDIN'],
    linkedinConnectionIds: ['acc_li'],
    contentType: 'TEXT',
    text: 'Hello',
    timezone: 'UTC',
  }
  let calls = mock({ 'POST /social-posts': json({ id: 'post_xyz789', status: 'PENDING' }, 201) })
  expect(await submitPost(key, prepared, 'req-1')).toBe('post_xyz789')
  expect(calls).toHaveLength(1)
  expect(calls[0]).toMatchObject({ url: base + '/social-posts', redirect: 'error', body: prepared })
  expect(Object.keys(calls[0].headers).sort()).toEqual(['Accept', 'Authorization', 'Content-Type'])

  mock({ 'POST /social-posts': json({ data: { postId: 'post_2' } }) })
  expect(await submitPost(key, prepared, 'req-1')).toBe('post_2')

  // Extra or altered fields never reach the provider.
  calls = mock({ 'POST /social-posts': () => json({ id: 'post_3' }) })
  await submitPost(key, { ...prepared, scheduledAt: '2030-01-01T00:00:00Z', recurrence: {} }, 'req-1')
  expect(calls[0].body).toEqual(prepared)
  for (const bad of [
    {},
    { ...prepared, platforms: ['TIKTOK'], tiktokConnectionIds: ['acc_tt'] },
    { ...prepared, platforms: ['LINKEDIN', 'FACEBOOK'] },
    { ...prepared, pageIds: ['1234567890'] },
    { ...prepared, linkedinConnectionIds: ['acc_li', 'acc_2'] },
    { ...prepared, contentType: 'IMAGE', mediaUrls: ['http://cdn.acme.org/a.jpg'] },
    {
      ...prepared,
      platforms: ['INSTAGRAM'],
      linkedinConnectionIds: undefined,
      instagramConnectionIds: ['a'],
    },
  ])
    expect((await failure(submitPost(key, bad, 'req-1'))).status).toBe(400)
  expect((await failure(submitPost(key, prepared, ''))).status).toBe(400)
  expect(calls).toHaveLength(1)
})

it('reports every ambiguous create result as uncertain', async () => {
  const prepared = { platforms: ['FACEBOOK'], pageIds: ['1234567890'], contentType: 'TEXT', text: 'Hi' }
  const outcomes = [
    () => Promise.reject(new TypeError('network')),
    () => Promise.reject(new DOMException('timeout', 'TimeoutError')),
    () => new Response('<html>gateway</html>', { status: 200 }),
    () => new Response('x'.repeat(1_000_001), { status: 200 }),
    () => json({ status: 'PENDING' }),
    () => json({ id: 'not a valid id' }),
    () => json({ message: 'busy' }, 409),
    () => json({ message: 'slow down' }, 429),
    () => json({ message: 'boom' }, 500),
    () => new Response('', { status: 503 }),
    () => new Response(null, { status: 302, headers: { Location: 'https://evil.example/' } }),
  ]
  for (const outcome of outcomes) {
    mock({ 'POST /social-posts': outcome })
    expect((await failure(submitPost(key, prepared, 'req-1'))).kind).toBe('uncertain')
  }
})

it('treats documented rejections as final and sanitizes provider errors', async () => {
  const prepared = { platforms: ['FACEBOOK'], pageIds: ['1234567890'], contentType: 'TEXT', text: 'Hi' }
  mock({
    'POST /social-posts': json(
      { statusCode: 400, code: 'post_validation_failed', message: ['<script>secret ' + key + '</script>'] },
      400,
    ),
  })
  const error = await failure(submitPost(key, prepared, 'req-1'))
  expect([error.status, error.kind]).toEqual([400, 'permanent'])
  expect(error.message).toBe(
    'AdaptlyPost rejected the request (HTTP 400, post_validation_failed). Check the AdaptlyPost dashboard.',
  )
  mock({ 'POST /social-posts': json({ code: 'bad code <b>' }, 403) })
  expect((await failure(submitPost(key, prepared, 'req-1'))).message).not.toMatch(/[<>]|bad code/)
  mock({ 'GET /social-accounts': json({}, 429) })
  expect((await failure(listAccounts(key))).kind).toBe('retry')
})

it('maps post status for the submitted account only', async () => {
  const entry = { platform: 'LINKEDIN', connectionId: 'acc_li', status: 'PUBLISHING' }
  let body
  const calls = mock({ 'GET /social-posts/post_1': () => json(body) })
  const check = (value, patch) => {
    body = value
    return checkPost(key, 'post_1', post(patch))
  }
  const remote = (status, item = {}) => ({ id: 'post_1', status, platforms: [{ ...entry, ...item }] })

  expect(await check(remote('PUBLISHING'))).toEqual({ status: 'publishing', url: null, error: null })
  expect(await check(remote('PENDING', { status: 'PENDING' }))).toMatchObject({ status: 'publishing' })
  expect(
    await check(
      remote('COMPLETED', {
        status: 'PUBLISHED',
        postUrl: 'https://www.linkedin.com/feed/update/urn:li:share:1/',
      }),
    ),
  ).toEqual({
    status: 'published',
    url: 'https://www.linkedin.com/feed/update/urn:li:share:1/',
    error: null,
  })
  for (const postUrl of ['https://evil.example/linkedin.com', 'javascript:alert(1)', 5, undefined])
    expect(await check(remote('COMPLETED', { status: 'PUBLISHED', postUrl }))).toEqual({
      status: 'published',
      url: null,
      error: null,
    })
  expect(
    await check(
      {
        data: {
          id: 'post_1',
          status: 'COMPLETED',
          platforms: [
            {
              platform: 'FACEBOOK',
              pageId: '1234567890',
              status: 'PUBLISHED',
              postUrl: 'https://fb.watch/abc',
            },
          ],
        },
      },
      { platform: 'Facebook', accountId: '1234567890' },
    ),
  ).toMatchObject({ status: 'published', url: 'https://fb.watch/abc' })

  const reviews = [
    remote('FAILED', { status: 'FAILED', errorMessage: '<b>token ' + key + '</b>' }),
    remote('PARTIAL_FAILURE'),
    remote('DRAFT', { status: 'PENDING' }),
    remote('PUBLISHING', { publishManually: true }),
    remote('COMPLETED', { status: 'AWAITING_MANUAL' }),
    remote('COMPLETED'),
    remote('PUBLISHING', { connectionId: 'someone_else' }),
    remote('PUBLISHING', { platform: 'INSTAGRAM' }),
    { id: 'post_1', status: 'COMPLETED', platforms: [{ ...entry, status: 'PUBLISHED' }, { ...entry }] },
    { id: 'post_other', status: 'COMPLETED', platforms: [{ ...entry, status: 'PUBLISHED' }] },
    { id: 'post_1', status: 'PUBLISHING' },
    {},
  ]
  for (const value of reviews) {
    const result = await check(value)
    expect(result).toMatchObject({ status: 'review', url: null })
    expect(result.error).toMatch(/^AdaptlyPost /)
    expect(result.error).not.toContain(key)
  }
  expect(calls.every(({ url, method }) => url === base + '/social-posts/post_1' && method === 'GET')).toBe(
    true,
  )
})

it('refuses status checks with unusable identifiers', async () => {
  const calls = mock({})
  await failure(checkPost(key, '../social-accounts', post()))
  await failure(checkPost(key, 'post_1', post({ platform: 'Unsupported' })))
  await failure(checkPost(key, 'post_1', post({ accountId: undefined })))
  expect(calls).toHaveLength(0)
})

it('uses a single approved TikTok video with explicit controls and no draft fallback', async () => {
  const calls = mock({
    'GET /social-accounts': () => json(accounts),
    'POST /social-posts/validate': () => json(valid),
    'POST /social-posts': () => json({ postId: 'video1' }, 201),
  })
  const p = post({
    platform: 'TikTok',
    accountId: 'acc_tt',
    mediaUrl: 'https://cdn.acme.org/a.mp4',
    mediaApproved: true,
    tiktok: {
      privacyLevel: 'PUBLIC_TO_EVERYONE',
      contentPreviewConfirmed: true,
      expressConsentGiven: true,
      allowComment: true,
      allowDuet: false,
      allowStitch: false,
      commercialContentType: 'brand_content',
      videoMadeWithAi: true,
    },
  })
  await failure(preparePost(key, { ...p, tiktok: { ...p.tiktok, expressConsentGiven: false } }))
  expect(calls).toHaveLength(0)
  const prepared = await preparePost(key, p)
  expect(prepared.tiktokConnectionIds).toEqual(['acc_tt'])
  expect(prepared.tiktokConfigs).toEqual([
    {
      connectionId: 'acc_tt',
      privacyLevel: 'PUBLIC_TO_EVERYONE',
      allowComments: true,
      allowDuet: false,
      allowStitch: false,
      aiGenerated: true,
      brandedContent: true,
      brandedContentOwnBrand: false,
      sendAsDraft: false,
    },
  ])
  await failure(
    submitPost(
      key,
      { ...prepared, tiktokConfigs: [{ ...prepared.tiktokConfigs[0], sendAsDraft: true }] },
      'request',
    ),
  )
  expect(await submitPost(key, prepared, 'request')).toBe('video1')
  expect(calls.at(-1).body).toEqual(prepared)
})
