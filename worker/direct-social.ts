import type { SocialPost } from '../src/model'
import { directNetworks, providerFields, type DirectNetwork } from '../src/providers'
import { socialPostError, socialMediaType, type SocialAccount } from '../src/social'
import { isObject } from './http'
import { ProviderError, type ProviderEnv } from './providers'

const base = {
  facebook: 'https://graph.facebook.com/v24.0',
  instagram: 'https://graph.instagram.com/v24.0',
  linkedin: 'https://api.linkedin.com/v2',
  x: 'https://api.x.com/2',
}
const profile = {
  facebook: '/me?fields=id,name,category',
  instagram: '/me?fields=user_id,username',
  linkedin: '/userinfo',
  x: '/users/me',
}
const invalid = () =>
  new ProviderError('Check the selected account, its token and the required permissions.', 400)
const uncertain = () =>
  new ProviderError(
    'Could not confirm the outcome. Check the network before scheduling again.',
    502,
    'uncertain',
  )
const identifier = (s: unknown): s is string =>
  typeof s === 'string' && /^[a-zA-Z0-9._~-]{1,128}$/.test(s) && s !== '.' && s !== '..'
async function request(provider: DirectNetwork, token: string, path: string, data?: Record<string, unknown>) {
  if (!token || /[\s\x00-\x1f]/.test(token) || token.length > 2048) throw invalid()
  const form = provider === 'facebook' || provider === 'instagram'
  let res: Response
  try {
    res = await fetch(base[provider] + path, {
      method: data ? 'POST' : 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
      headers: {
        Authorization: 'Bearer ' + token,
        ...(provider === 'linkedin' ? { 'X-Restli-Protocol-Version': '2.0.0' } : {}),
        ...(data ? { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' } : {}),
      },
      body: data
        ? form
          ? new URLSearchParams(data as Record<string, string>)
          : JSON.stringify(data)
        : undefined,
    })
  } catch {
    throw uncertain()
  }
  if (!res.ok) {
    if ([408, 409, 429].includes(res.status) || res.status >= 500 || res.status < 400) throw uncertain()
    throw new ProviderError(
      directNetworks[provider] +
        ' refused this request (' +
        res.status +
        '). Check permissions, token expiry and post format.',
      res.status,
    )
  }
  const result: unknown = await res.json().catch(() => null)
  if (provider === 'linkedin' && path === '/ugcPosts' && res.status === 201 && res.headers.has('x-restli-id'))
    return { id: res.headers.get('x-restli-id') }
  if (!isObject(result)) throw uncertain()
  return result
}
export async function directAccount(provider: DirectNetwork, token: string): Promise<SocialAccount> {
  const body = await request(provider, token, profile[provider])
  const data = isObject(body.data) ? body.data : {}
  if (provider === 'facebook' && typeof body.category !== 'string') throw invalid()
  const [id, label] = {
    facebook: [body.id, body.name],
    instagram: [body.user_id ?? body.id, body.username],
    linkedin: [body.sub, body.name],
    x: [data.id, data.username],
  }[provider]
  if (!identifier(id) || id === token || typeof label !== 'string' || !label.trim() || label.includes(token))
    throw invalid()
  return { provider, platform: directNetworks[provider], id, label: label.trim().slice(0, 120) }
}
export async function directAccounts(env: ProviderEnv, provider: DirectNetwork) {
  const key = env[providerFields[provider][0]]
  return key ? [await directAccount(provider, key)] : []
}
type Result = {
  status: 'published' | 'publishing' | 'review' | 'failed'
  url: string | null
  error: string | null
  providerPostId?: string
}
const published = (url: string | null = null): Result => ({ status: 'published', url, error: null })
const waiting = (providerPostId: string): Result => ({
  status: 'publishing',
  providerPostId,
  url: null,
  error: null,
})
const review = (error: string): Result => ({ status: 'review', url: null, error })
async function destination(env: ProviderEnv, provider: DirectNetwork, post: SocialPost) {
  const key = env[providerFields[provider][0]]
  if (!key || post.provider !== provider || post.platform !== directNetworks[provider] || !post.accountId)
    throw invalid()
  const account = await directAccount(provider, key)
  if (account.id !== post.accountId)
    throw new ProviderError('The connected profile changed. Choose a publishing account again.', 400)
  return key
}
// The scheduler has already claimed this exact post. Never replay a write after an ambiguous response.
export async function submitDirect(
  env: ProviderEnv,
  provider: DirectNetwork,
  post: SocialPost,
): Promise<Result> {
  const problem = socialPostError(post)
  if (problem) throw new ProviderError(problem, 400)
  const token = await destination(env, provider, post)
  const id = post.accountId!
  switch (provider) {
    case 'facebook': {
      const photo = post.mediaUrl
      const result = await request(
        provider,
        token,
        '/' + id + (photo ? '/photos' : '/feed'),
        photo ? { url: photo, caption: post.text } : { message: post.text },
      )
      if (!identifier(result.id)) throw uncertain()
      return published('https://www.facebook.com/' + result.id)
    }
    case 'linkedin': {
      const result = await request(provider, token, '/ugcPosts', {
        author: 'urn:li:person:' + id,
        lifecycleState: 'PUBLISHED',
        specificContent: {
          'com.linkedin.ugc.ShareContent': {
            shareCommentary: { text: post.text },
            shareMediaCategory: 'NONE',
          },
        },
        visibility: { 'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC' },
      })
      if (typeof result.id !== 'string' || !/^urn:li:(share|ugcPost):\d+$/.test(result.id)) throw uncertain()
      return published('https://www.linkedin.com/feed/update/' + result.id + '/')
    }
    case 'x': {
      const result = await request(provider, token, '/tweets', { text: post.text })
      if (!isObject(result.data) || !identifier(result.data.id)) throw uncertain()
      return published('https://x.com/i/status/' + result.data.id)
    }
    case 'instagram': {
      const media = post.mediaUrl!
      const result = await request(provider, token, '/' + id + '/media', {
        caption: post.text,
        ...(socialMediaType('Instagram', media) === 'video'
          ? { video_url: media, media_type: 'REELS' }
          : { image_url: media }),
      })
      if (!identifier(result.id)) throw uncertain()
      return waiting(result.id)
    }
  }
}
export async function checkDirect(
  env: ProviderEnv,
  provider: DirectNetwork,
  post: SocialPost,
  remoteId: string,
  claimPublish: () => Promise<boolean>,
): Promise<Result> {
  if (!identifier(remoteId)) throw invalid()
  const token = await destination(env, provider, post)
  if (provider === 'instagram') {
    const result = await request(provider, token, '/' + remoteId + '?fields=status_code')
    if (result.status_code === 'PUBLISHED') return published()
    if (result.status_code === 'IN_PROGRESS') return waiting(remoteId)
    if (result.status_code !== 'FINISHED')
      return review('Instagram could not prepare this media. Check the draft and file format.')
    // Clear the polling ID atomically before the only non-idempotent publish call.
    if (!(await claimPublish())) throw uncertain()
    try {
      const created = await request(provider, token, '/' + post.accountId + '/media_publish', {
        creation_id: remoteId,
      })
      if (identifier(created.id)) return published()
    } catch {
      /* A lost response must never cause an automatic retry. */
    }
    return review('Check Instagram before scheduling again. Publication was not confirmed.')
  }
  return review('Check the post in the publishing account.')
}
