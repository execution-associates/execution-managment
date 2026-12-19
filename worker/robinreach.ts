import type { SocialPost } from '../src/model'
import {
  socialPostError,
  publicSocialMediaUrl,
  socialMediaType,
  type SocialAccount,
  type SocialPlatform,
} from '../src/social'
import { isObject } from './http'
import { ProviderError } from './providers'

// RobinReach REST API v1. See docs/robinreach.md for the documented contract and its limits.
const apiBase = 'https://robinreach.com/api/v1'
const maxResponseBytes = 512 * 1024
// RobinReach has no documented "publish on create". The post is scheduled this far ahead and
// RobinReach's own scheduler publishes it, so one POST decides the outcome.
const leadMs = 2 * 60_000

// RobinReach uses its own interaction defaults. Only explicitly confirmed, non-commercial video is eligible.
const platforms = {
  TikTok: 'tiktok',
  Facebook: 'facebook',
  Instagram: 'instagram',
  LinkedIn: 'linkedin',
} as const
type Platform = keyof typeof platforms

const isPlatform = (value: unknown): value is Platform =>
  typeof value === 'string' && Object.hasOwn(platforms, value)
const profileId = (value: unknown): string | undefined => {
  const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  return typeof id === 'string' && /^[\w-]{1,100}$/.test(id) ? id : undefined
}
const postId = (value: unknown): value is string => typeof value === 'string' && /^[1-9]\d{0,14}$/.test(value)

async function readJson(response: Response): Promise<unknown> {
  if (Number(response.headers.get('content-length')) > maxResponseBytes) return null
  const reader = response.body?.getReader()
  if (!reader) return null
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxResponseBytes) {
      await reader.cancel().catch(() => undefined)
      return null
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    return null
  }
}

async function robinreach(key: string, path: string, body?: object, timeout = 12_000): Promise<unknown> {
  if (typeof key !== 'string' || !/^[\x21-\x7e]{8,512}$/.test(key))
    throw new ProviderError('Connect RobinReach in Settings to publish this post.', 503)
  let response: Response
  let data: unknown
  try {
    response = await fetch(apiBase + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + key,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(timeout),
      redirect: 'error',
    })
    data = await readJson(response)
  } catch {
    throw new ProviderError(
      'RobinReach did not respond. Check the RobinReach publishing dashboard.',
      502,
      'uncertain',
    )
  }
  if (!response.ok) {
    // Remote error text is never forwarded. Only the HTTP status is reported.
    const { status } = response
    const kind =
      status === 429 ? 'retry' : status === 408 || status === 409 || status >= 500 ? 'uncertain' : 'permanent'
    throw new ProviderError(
      `RobinReach rejected the request (HTTP ${status}). Check the RobinReach dashboard.`,
      status,
      kind,
    )
  }
  if (data === null || typeof data !== 'object')
    throw new ProviderError(
      'RobinReach returned an unreadable response. Check the RobinReach dashboard.',
      502,
      'uncertain',
    )
  return data
}

function socialAccount(value: unknown): SocialAccount | undefined {
  if (!isObject(value)) return
  const id = profileId(value.id)
  const platform = (Object.keys(platforms) as Platform[]).find((name) => platforms[name] === value.platform)
  if (!id || !platform) return
  const name = typeof value.name === 'string' ? value.name.trim() : ''
  return { provider: 'robinreach', id, platform, label: (name || id).slice(0, 160) }
}

export async function listAccounts(key: string): Promise<SocialAccount[]> {
  const data = await robinreach(key, '/social_profiles')
  if (!Array.isArray(data) || data.length > 1000)
    throw new ProviderError('RobinReach did not return a valid account list.')
  return data.flatMap((item) => socialAccount(item) ?? [])
}

export async function preparePost(key: string, post: SocialPost): Promise<object> {
  const platform = post.platform
  if (!isPlatform(platform)) throw new ProviderError('Choose a supported RobinReach network.', 400)
  if (platform === 'TikTok' && (post.provider !== 'robinreach' || socialPostError(post)))
    throw new ProviderError('Confirm privacy and RobinReach defaults for a non-commercial TikTok video.', 400)
  const accountId = profileId(post.accountId)
  if (!accountId) throw new ProviderError('Select a valid RobinReach account.', 400)
  const matches = (await listAccounts(key)).filter((account) => account.id === accountId)
  if (matches.length !== 1 || matches[0].platform !== platform)
    throw new ProviderError('Reconnect the selected RobinReach account or choose another account.', 400)

  let mediaUrl: string | undefined
  let type: 'image' | 'video' | undefined
  if (post.mediaUrl) {
    const source = publicSocialMediaUrl(post.mediaUrl)
    type = source ? socialMediaType(platform as SocialPlatform, source) : undefined
    if (!source || !type)
      throw new ProviderError('Enter a direct public HTTPS media URL in a supported format.', 400)
    // RobinReach downloads the file itself, so this call is given more time.
    const attachment = await robinreach(key, '/attachments', { file_url: source }, 25_000)
    const hosted =
      isObject(attachment) && typeof attachment.url === 'string' ? URL.parse(attachment.url) : null
    if (
      !isObject(attachment) ||
      attachment.media_type !== type ||
      !hosted ||
      hosted.protocol !== 'https:' ||
      hosted.username ||
      hosted.password ||
      hosted.href.length > 2048
    )
      throw new ProviderError('RobinReach could not import this media as a supported image or video.', 400)
    mediaUrl = hosted.href
  }
  if (platform === 'Instagram' && !mediaUrl)
    throw new ProviderError('Instagram requires a public image or video.', 400)
  if (!post.text.trim() && !mediaUrl) throw new ProviderError('Enter post text or add media.', 400)

  return {
    content: post.text,
    social_profile_ids: [/^[1-9]\d{0,14}$/.test(accountId) ? Number(accountId) : accountId],
    status: 'scheduled',
    timezone: 'UTC',
    ...(mediaUrl ? { media_urls: [mediaUrl] } : {}),
    ...(platform === 'TikTok'
      ? {
          platform_options: {
            tiktok: {
              content: post.text,
              privacy: post.tiktok!.privacyLevel,
              add_music: false,
              is_aigc: post.tiktok!.videoMadeWithAi,
            },
          },
        }
      : {}),
    ...(platform === 'Instagram'
      ? { platform_options: { instagram: { post_type: type === 'video' ? 'reels' : 'post' } } }
      : {}),
  }
}

// RobinReach documents no idempotency key, so requestId cannot be sent. Every unclear result of
// this POST is reported as uncertain and must be reviewed before anyone schedules the post again.
export async function submitPost(key: string, prepared: object, requestId: string): Promise<string> {
  void requestId
  if (
    !isObject(prepared) ||
    typeof prepared.content !== 'string' ||
    prepared.status !== 'scheduled' ||
    !Array.isArray(prepared.social_profile_ids) ||
    prepared.social_profile_ids.length !== 1
  )
    throw new ProviderError(
      'The RobinReach post could not be prepared. Open the post and save it again.',
      400,
    )
  const data = await robinreach(key, '/posts', {
    ...prepared,
    publish_time: new Date(Date.now() + leadMs).toISOString(),
  })
  const id = isObject(data) ? data.post_id : undefined
  if (!isObject(data) || data.status === false || !Number.isSafeInteger(id) || (id as number) < 1)
    throw new ProviderError(
      'RobinReach did not return a post ID. Check the RobinReach dashboard.',
      502,
      'uncertain',
    )
  return String(id)
}

function permalink(value: unknown, platform: Platform) {
  if (typeof value !== 'string' || value.length > 2048) return null
  const url = URL.parse(value)
  const host = platforms[platform] + '.com'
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

export async function checkPost(
  key: string,
  id: string,
  post: SocialPost,
): Promise<{ status: 'publishing' | 'published' | 'review'; url: string | null; error: string | null }> {
  const platform = post.platform
  if (!postId(id) || !isPlatform(platform) || (platform === 'TikTok' && post.provider !== 'robinreach'))
    throw new ProviderError('RobinReach post metadata is unavailable. Check the publishing dashboard.')
  const data = await robinreach(key, '/posts/' + id)
  const review = (error: string) => ({ status: 'review' as const, url: null, error })
  const unconfirmed =
    'RobinReach did not confirm the publishing result. Check the post in RobinReach before scheduling again.'
  if (!isObject(data) || data.id !== Number(id) || !Array.isArray(data.social_profiles))
    return review(unconfirmed)
  // The post was created for exactly one profile. Anything else is not the post this CRM submitted.
  const profiles = data.social_profiles
  const profile = profiles.length === 1 && isObject(profiles[0]) ? profiles[0] : undefined
  if (
    !profile ||
    profile.platform !== platforms[platform] ||
    (profile.id != null && profileId(profile.id) !== post.accountId)
  )
    return review(unconfirmed)

  const state = profile.status ?? null
  if (
    state === 'failed' ||
    state === 'deleted' ||
    ['failed', 'incomplete', 'deleted', 'rejected'].includes(data.status as string)
  )
    return review(
      'RobinReach reports that publishing failed. Open the post in RobinReach to review or retry it.',
    )
  if (data.status === 'draft' || data.status === 'pending_approval')
    return review(
      'RobinReach is holding this post as a draft or for approval. Approve or publish it in RobinReach.',
    )
  if (state === 'published' || (state === null && data.status === 'published'))
    return { status: 'published', url: permalink(profile.remote_post_url, platform), error: null }
  if (
    (state === null || state === 'pending') &&
    ['scheduled', 'approved', 'publishing', 'processing', 'published'].includes(data.status as string)
  )
    return { status: 'publishing', url: null, error: null }
  return review(unconfirmed)
}
