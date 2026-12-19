import type { SocialPost } from '../src/model'
import {
  publicSocialMediaUrl,
  socialMediaType,
  socialPlatforms,
  type SocialAccount,
  type SocialPlatform,
  type TikTokOptions,
} from '../src/social'
import { isObject } from './http'
import { ProviderError, type ProviderEnv } from './providers'

const apiBase = 'https://api.zernio.com/v2'
const providerId = (value: unknown): value is string =>
  typeof value === 'string' && /^[\w-]{1,100}$/.test(value)

async function zernio(env: ProviderEnv, path: string, body?: object, key?: string) {
  if (!env.ZERNIO_API_KEY) throw new ProviderError('Connect Zernio in Settings to publish this post.', 503)
  let response: Response
  let data: unknown
  try {
    response = await fetch(apiBase + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + env.ZERNIO_API_KEY,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(key ? { 'Idempotency-Key': key } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(12_000),
      redirect: 'error',
    })
    data = await response.json().catch(() => null)
  } catch {
    throw new ProviderError(
      'Zernio did not respond. Check the Zernio publishing dashboard.',
      502,
      'uncertain',
    )
  }
  if (!response.ok) {
    const code = isObject(data) && isObject(data.error) ? data.error.code : undefined
    const detail = typeof code === 'string' && /^[a-z][a-z0-9_]{0,79}$/.test(code) ? `, ${code}` : ''
    const uncertain = response.status === 408 || response.status === 409 || response.status >= 500
    throw new ProviderError(
      `Zernio rejected the request (HTTP ${response.status}${detail}). Check the Zernio dashboard.`,
      response.status,
      uncertain ? 'uncertain' : 'permanent',
    )
  }
  if (!isObject(data))
    throw new ProviderError(
      'Zernio returned an unreadable response. Check the Zernio dashboard.',
      502,
      'uncertain',
    )
  return data
}

function socialAccount(value: unknown): SocialAccount | undefined {
  if (
    !isObject(value) ||
    !providerId(value.id) ||
    value.status !== 'connected' ||
    value.needsReconnection === true
  )
    return
  const platform = (Object.keys(socialPlatforms) as SocialPlatform[]).find(
    (name) => socialPlatforms[name] === value.platform,
  )
  if (!platform || platform === 'X') return
  return {
    id: value.id,
    platform,
    label: String(value.displayName || value.username || value.id).slice(0, 160),
  }
}

export async function listZernioAccounts(env: ProviderEnv): Promise<SocialAccount[]> {
  if (!env.ZERNIO_API_KEY) return []
  const result: SocialAccount[] = []
  const query = new URLSearchParams({
    limit: '100',
    status: 'connected',
    platforms: Object.values(socialPlatforms)
      .filter((p) => p !== 'x')
      .join(','),
  })
  for (let page = 0; page < 10; page++) {
    const data = await zernio(env, '/accounts?' + query)
    if (!Array.isArray(data.data)) throw new ProviderError('Zernio did not return a valid account list.')
    for (const item of data.data) {
      const account = socialAccount(item)
      if (account) result.push(account)
    }
    if (!isObject(data.pagination) || data.pagination.hasMore !== true) return result
    if (typeof data.pagination.nextCursor !== 'string') break
    query.set('cursor', data.pagination.nextCursor)
  }
  throw new ProviderError('Could not read all Zernio accounts. Use a profile-scoped API key.')
}

async function checkZernioAccount(env: ProviderEnv, platform: SocialPlatform, id: string) {
  if (!providerId(id)) throw new ProviderError('Select a valid Zernio account.', 400)
  const account = socialAccount(await zernio(env, '/accounts/' + id))
  if (account?.id !== id || account.platform !== platform)
    throw new ProviderError('Reconnect the selected Zernio account or choose another account.', 400)
}

export async function getTikTokOptions(
  env: ProviderEnv,
  accountId: string,
  mediaType: 'image' | 'video',
): Promise<TikTokOptions> {
  await checkZernioAccount(env, 'TikTok', accountId)
  const data = await zernio(
    env,
    `/accounts/${accountId}/publishing-limits?mediaType=${mediaType === 'image' ? 'photo' : 'video'}`,
  )
  if (
    data.platform !== 'tiktok' ||
    !Array.isArray(data.privacyLevels) ||
    !isObject(data.creator) ||
    !isObject(data.postingLimits)
  )
    throw new ProviderError('TikTok did not return creator publishing options.')
  const { interactionSettings, maxVideoDurationSec } = data.postingLimits
  const interactions = isObject(interactionSettings) ? interactionSettings : {}
  const allowed = (key: string) => {
    const option = interactions[key]
    return isObject(option) && option.enabled === true
  }
  const privacyLevels = data.privacyLevels.flatMap((item) =>
    isObject(item) && typeof item.value === 'string' && typeof item.label === 'string'
      ? [{ value: item.value, label: item.label }]
      : [],
  )
  return {
    creator: typeof data.creator.nickname === 'string' ? data.creator.nickname : accountId,
    canPostMore: data.canPostMore === true,
    privacyLevels,
    allowComment: allowed('allowComment') || allowed('allow_comment'),
    allowDuet: mediaType === 'video' && (allowed('allowDuet') || allowed('allow_duet')),
    allowStitch: mediaType === 'video' && (allowed('allowStitch') || allowed('allow_stitch')),
    ...(typeof maxVideoDurationSec === 'number' ? { maxVideoDurationSec } : {}),
  }
}

export async function prepareZernioPost(
  env: ProviderEnv,
  post: SocialPost & { platform: SocialPlatform },
  blockedOrigins: (string | undefined)[],
) {
  const accountId = post.accountId ?? ''
  const url = publicSocialMediaUrl(post.mediaUrl ?? '', blockedOrigins)
  const type = url && socialMediaType(post.platform, url)
  let platformOptions: object | undefined
  if (post.platform === 'TikTok') {
    if (!type || !post.tiktok) throw new ProviderError('Complete the TikTok publishing options.', 400)
    const options = await getTikTokOptions(env, accountId, type)
    const { privacyLevel, allowComment, allowDuet, allowStitch, videoMadeWithAi, ...settings } = post.tiktok
    if (!options.canPostMore || !options.privacyLevels.some(({ value }) => value === privacyLevel))
      throw new ProviderError(
        'TikTok no longer permits the selected visibility or posting is restricted.',
        400,
      )
    if (
      (allowComment && !options.allowComment) ||
      (allowDuet && !options.allowDuet) ||
      (allowStitch && !options.allowStitch)
    )
      throw new ProviderError(
        'TikTok interaction settings changed. Open the post and update its options.',
        400,
      )
    platformOptions = {
      ...settings,
      privacyLevel,
      allowComment,
      ...(type === 'video' ? { allowDuet, allowStitch, videoMadeWithAi } : {}),
    }
  } else {
    await checkZernioAccount(env, post.platform, accountId)
  }
  if (url && type) {
    const media = await zernio(env, '/media/validations', { url })
    const limits = isObject(media.platformLimits)
      ? media.platformLimits[socialPlatforms[post.platform]]
      : null
    if (media.valid !== true || media.type !== type || (isObject(limits) && limits.withinLimit === false))
      throw new ProviderError(
        'Zernio could not verify this media as public, supported and within the platform size limit.',
        400,
      )
  }
  return {
    content: post.text,
    publishNow: true,
    platforms: [
      {
        platform: socialPlatforms[post.platform],
        accountId,
        ...(platformOptions ? { platformOptions } : {}),
      },
    ],
    ...(url && type ? { mediaItems: [{ type, url }] } : {}),
  }
}

export async function submitZernioPost(env: ProviderEnv, body: object, key: string) {
  const data = await zernio(env, '/posts', body, key)
  if (!providerId(data.id))
    throw new ProviderError('Zernio did not return a post ID. Check the Zernio dashboard.', 502, 'uncertain')
  return data.id
}

function permalink(value: unknown, platform: SocialPlatform) {
  if (typeof value !== 'string') return null
  const url = URL.parse(value)
  const host = platform.toLowerCase() + '.com'
  return url?.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    !url.port &&
    (url.hostname === host ||
      url.hostname.endsWith('.' + host) ||
      (platform === 'Facebook' && url.hostname === 'fb.watch'))
    ? url.href
    : null
}

export async function checkZernioPost(
  env: ProviderEnv,
  id: string,
  post: SocialPost,
): Promise<{
  status: 'publishing' | 'published' | 'review'
  url: string | null
  error: string | null
}> {
  const platform = post.platform
  if (!providerId(id) || !Object.hasOwn(socialPlatforms, platform))
    throw new ProviderError('Zernio post metadata is unavailable. Check the publishing dashboard.')
  const job = await zernio(env, '/jobs/job_post_' + id)
  if (job.status === 'queued' || job.status === 'running')
    return { status: 'publishing', url: null, error: null }
  const data = await zernio(env, '/posts/' + id)
  const destination =
    data.id === id && Array.isArray(data.platforms)
      ? data.platforms.find(
          (item) =>
            isObject(item) &&
            item.platform === socialPlatforms[platform as SocialPlatform] &&
            item.accountId === post.accountId,
        )
      : undefined
  if (destination?.status === 'published')
    return {
      status: 'published',
      url: permalink(destination.platformPostUrl, platform as SocialPlatform),
      error: null,
    }
  return {
    status: 'review',
    url: null,
    error:
      destination?.status === 'failed' || destination?.status === 'cancelled'
        ? 'Zernio reports that publishing failed. Open the post in Zernio to review or retry it.'
        : 'Zernio did not confirm the publishing result. Check the post in Zernio before scheduling again.',
  }
}
