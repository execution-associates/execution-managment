import { afterEach, expect, it, vi } from 'vitest'
import { listZernioAccounts, prepareZernioPost, submitZernioPost, checkZernioPost } from './social-provider'
import * as adaptly from './adaptlypost'
import * as robin from './robinreach'
import { socialPermalink, socialPostError } from '../src/social'
import { publishingPrompt, publisherPrices } from '../src/providers'

afterEach(() => vi.unstubAllGlobals())

const key = 'synthetic_test_key_0001'
const env = { ZERNIO_API_KEY: key }
const cases = [
  ['X', 'twitter', 'TWITTER', 'twitterConnectionIds', 'twitter', 'https://x.com/acme/status/12'],
  [
    'Google Business Profile',
    'googlebusiness',
    'GOOGLE_BUSINESS',
    'googleBusinessConnectionIds',
    'google_profile',
    'https://posts.gle/abc',
  ],
]
const post = { text: 'Our new hours', accountId: '123', status: 'scheduled' }
function replies(...responses) {
  const calls = []
  vi.stubGlobal('fetch', async (url, init) => {
    calls.push({ url, body: init.body && JSON.parse(init.body) })
    if (!responses.length) throw new Error('Unexpected provider call')
    return Response.json(responses.shift())
  })
  return calls
}
it.each(cases)('Zernio discovers, publishes and verifies %s', async (platform, code, _a, _b, _c, url) => {
  const account = { id: '123', platform: code, status: 'connected' }
  const p = { ...post, provider: 'zernio', platform }
  const calls = replies(
    { data: [account] },
    account,
    { id: '456' },
    { status: 'completed' },
    {
      id: '456',
      platforms: [{ platform: code, accountId: '123', status: 'published', platformPostUrl: url }],
    },
  )
  expect(await listZernioAccounts(env)).toMatchObject([{ id: '123', platform }])
  expect(new URL(calls[0].url).searchParams.get('platforms').split(',')).toContain(code)
  const body = await prepareZernioPost(env, p, [])
  const id = await submitZernioPost(env, body, 'request')
  expect(calls[2].body.platforms).toEqual([{ platform: code, accountId: '123' }])
  expect(await checkZernioPost(env, id, p)).toEqual({ status: 'published', url, error: null })
})
it.each(cases)(
  'AdaptlyPost validates one %s destination and reconciles it',
  async (platform, _z, code, field, _r, url) => {
    const p = { ...post, provider: 'adaptlypost', platform }
    const calls = replies(
      [{ id: '123', platform: code, status: 'active' }],
      { valid: true, outcome: 'PUBLISH_NOW' },
      { id: '456' },
      { id: '456', platforms: [{ platform: code, connectionId: '123', status: 'PUBLISHED', postUrl: url }] },
    )
    const body = await adaptly.preparePost(key, p)
    const id = await adaptly.submitPost(key, body, 'request')
    expect(calls[1].body).toEqual(calls[2].body)
    expect(calls[2].body).toMatchObject({ platforms: [code], [field]: ['123'] })
    expect(await adaptly.checkPost(key, id, p)).toEqual({ status: 'published', url, error: null })
  },
)
it.each(cases)(
  'RobinReach schedules the selected %s profile and reconciles it',
  async (platform, _z, _a, _f, code, url) => {
    const p = { ...post, provider: 'robinreach', platform }
    const calls = replies(
      [{ id: 123, platform: code }],
      { post_id: 456 },
      {
        id: 456,
        status: 'published',
        social_profiles: [{ id: 123, platform: code, status: 'published', remote_post_url: url }],
      },
    )
    const body = await robin.preparePost(key, p)
    const id = await robin.submitPost(key, body, 'request')
    expect(calls[1].body.social_profile_ids).toEqual([123])
    expect(await robin.checkPost(key, id, p)).toEqual({ status: 'published', url, error: null })
  },
)
it('restricts media by destination and rejects unrelated permalinks', () => {
  const photo = { ...post, mediaUrl: 'https://cdn.acme.com/photo.jpg', mediaApproved: true }
  for (const provider of ['adaptlypost', 'robinreach', 'zernio']) {
    const google = { ...photo, provider, platform: 'Google Business Profile' }
    expect(socialPostError(google)).toBeUndefined()
    expect(socialPostError({ ...google, text: '' })).toMatch(/Enter text/)
    expect(socialPostError({ ...google, text: 'a'.repeat(1501) })).toBeTruthy()
    expect(socialPostError({ ...google, mediaUrl: 'https://cdn.acme.com/movie.mp4' })).toBeTruthy()
    expect(socialPostError({ ...photo, provider, platform: 'X' })).toBeUndefined()
  }
  expect(socialPostError({ ...photo, provider: 'x', platform: 'X' })).toMatch(/text only/)
  expect(socialPermalink('https://twitter.com/acme/status/12', 'X')).toBeTruthy()
  expect(socialPermalink('https://x.com.bad.example', 'X')).toBeNull()
  expect(socialPermalink('https://accounts.google.com/', 'Google Business Profile')).toBeNull()
})
it('includes the price sources and existing services in a portable comparison request', () => {
  const prompt = publishingPrompt(['robinreach'])
  for (const link of Object.values(publisherPrices)) expect(prompt).toContain(link)
  expect(prompt).toContain('(access unverified): RobinReach.')
  expect(prompt).not.toMatch(/API_KEY|accountId/)
  expect(prompt.length).toBeLessThan(4000)
})
