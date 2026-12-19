// AdaptlyPost publishing adapter. See docs/adaptlypost.md for the documented API surface and limitations.
import type { SocialPost } from '../src/model'
import {
  socialPostError,
  tiktokVisibility,
  publicSocialMediaUrl,
  socialMediaType,
  type SocialAccount,
  type SocialPlatform,
} from '../src/social'
import { isObject } from './http'
import { ProviderError } from './providers'

const apiBase = 'https://post.adaptlypost.com/post/api/v1'
const maxResponseBytes = 1_000_000
const dashboard = 'Check the AdaptlyPost dashboard.'

// Consent is confirmed in the CRM. AdaptlyPost validates the destination before submission.
const platforms = {
  TikTok: { name: 'TIKTOK', ids: 'tiktokConnectionIds', textOnly: false },
  Facebook: { name: 'FACEBOOK', ids: 'pageIds', textOnly: true },
  Instagram: { name: 'INSTAGRAM', ids: 'instagramConnectionIds', textOnly: false },
  LinkedIn: { name: 'LINKEDIN', ids: 'linkedinConnectionIds', textOnly: true },
} as const
type Platform = keyof typeof platforms
const idFields = Object.values(platforms).map(({ ids }) => ids)
const contentTypes = ['TEXT', 'IMAGE', 'VIDEO']

type Call = 'read' | 'validate' | 'submit'
type Json = Record<string, unknown>

const providerId = (value: unknown): value is string =>
  typeof value === 'string' && /^[\w-]{1,100}$/.test(value)
const supported = (platform: string): platform is Platform => Object.hasOwn(platforms, platform)

function uncertain(message: string) {
  return new ProviderError(`${message} ${dashboard}`, 502, 'uncertain')
}

async function boundedJson(response: Response): Promise<unknown> {
  if (Number(response.headers.get('content-length')) > maxResponseBytes) throw new Error('too large')
  const reader = response.body?.getReader()
  if (!reader) return null
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxResponseBytes) {
      await reader.cancel().catch(() => undefined)
      throw new Error('too large')
    }
    text += decoder.decode(value, { stream: true })
  }
  return JSON.parse(text + decoder.decode())
}

async function adaptly(key: string, call: Call, path: string, body?: object): Promise<unknown> {
  if (typeof key !== 'string' || !/^[\x21-\x7e]{8,512}$/.test(key))
    throw new ProviderError('Connect AdaptlyPost in Settings to publish this post.', 503)
  let response: Response
  let data: unknown = null
  try {
    response = await fetch(apiBase + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + key,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(12_000),
      redirect: 'error',
    })
  } catch {
    throw uncertain('AdaptlyPost did not respond.')
  }
  try {
    data = await boundedJson(response)
  } catch {
    // A successful create whose body cannot be read may still have published.
    if (response.ok) throw uncertain('AdaptlyPost returned an unreadable response.')
  }
  if (!response.ok) {
    const { status } = response
    const code = isObject(data) ? data.code : undefined
    const detail = typeof code === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(code) ? `, ${code}` : ''
    // AdaptlyPost documents no idempotency key, so only its documented rejections of a create are final.
    const rejected = [400, 401, 403, 404, 413, 415, 422].includes(status)
    const kind = rejected ? 'permanent' : call !== 'submit' && status === 429 ? 'retry' : 'uncertain'
    throw new ProviderError(
      `AdaptlyPost rejected the request (HTTP ${status}${detail}). ${dashboard}`,
      status,
      kind,
    )
  }
  return data
}

// Success envelopes are not documented. Accept the bare value or one conventional wrapper, nothing else.
function unwrapList(data: unknown): unknown[] | undefined {
  if (Array.isArray(data)) return data
  if (!isObject(data)) return
  for (const name of ['data', 'accounts', 'socialAccounts', 'items']) {
    if (Array.isArray(data[name])) return data[name]
  }
}

function unwrapObject(data: unknown, field: string): Json | undefined {
  if (!isObject(data)) return
  if (data[field] === undefined && isObject(data.data)) return data.data
  return data
}

function socialAccount(value: unknown): SocialAccount | undefined {
  if (!isObject(value) || value.status !== 'active') return
  const platform = (Object.keys(platforms) as Platform[]).find(
    (name) => platforms[name].name === value.platform,
  )
  if (!platform) return
  // Post responses always identify a Facebook Page by pageId, so that is the stable account ID.
  const id = platform === 'Facebook' && value.pageId !== undefined ? value.pageId : value.id
  if (!providerId(id)) return
  return {
    provider: 'adaptlypost',
    id,
    platform,
    label: String(value.displayName || value.username || id).slice(0, 160),
  }
}

export async function listAccounts(key: string): Promise<SocialAccount[]> {
  const list = unwrapList(await adaptly(key, 'read', '/social-accounts'))
  if (!list) throw new ProviderError('AdaptlyPost did not return a valid account list.')
  const result: SocialAccount[] = []
  for (const item of list.slice(0, 500)) {
    const account = socialAccount(item)
    if (account && !result.some((known) => known.id === account.id && known.platform === account.platform))
      result.push(account)
  }
  return result
}

// Rebuilds the request from allowed fields only, so a stored or altered body cannot widen the post.
function requestBody(value: unknown): Json | undefined {
  if (!isObject(value) || !Array.isArray(value.platforms) || value.platforms.length !== 1) return
  const platform = Object.values(platforms).find(({ name }) => name === (value.platforms as unknown[])[0])
  if (!platform) return
  if (idFields.some((field) => (field === platform.ids) !== (value[field] !== undefined))) return
  const ids = value[platform.ids]
  if (!Array.isArray(ids) || ids.length !== 1 || !providerId(ids[0])) return
  const { contentType, text, mediaUrls } = value
  if (typeof contentType !== 'string' || !contentTypes.includes(contentType)) return
  if (text !== undefined && (typeof text !== 'string' || !text.trim() || text.length > 63_206)) return
  const media = contentType !== 'TEXT'
  if (media) {
    if (!Array.isArray(mediaUrls) || mediaUrls.length !== 1 || typeof mediaUrls[0] !== 'string') return
    if (publicSocialMediaUrl(mediaUrls[0]) !== mediaUrls[0]) return
  } else if (mediaUrls !== undefined || text === undefined || !platform.textOnly) return
  let config
  if (platform.name === 'TIKTOK') {
    if (contentType !== 'VIDEO' || !Array.isArray(value.tiktokConfigs) || value.tiktokConfigs.length !== 1)
      return
    const c = value.tiktokConfigs[0]
    if (
      !isObject(c) ||
      c.connectionId !== ids[0] ||
      typeof c.privacyLevel !== 'string' ||
      !Object.hasOwn(tiktokVisibility, c.privacyLevel) ||
      c.sendAsDraft !== false
    )
      return
    const {
      connectionId,
      privacyLevel,
      allowComments,
      allowDuet,
      allowStitch,
      aiGenerated,
      brandedContent,
      brandedContentOwnBrand,
    } = c
    if (
      [allowComments, allowDuet, allowStitch, aiGenerated, brandedContent, brandedContentOwnBrand].some(
        (v) => typeof v !== 'boolean',
      ) ||
      (brandedContent && (privacyLevel === 'SELF_ONLY' || brandedContentOwnBrand))
    )
      return
    config = {
      connectionId,
      privacyLevel,
      allowComments,
      allowDuet,
      allowStitch,
      aiGenerated,
      brandedContent,
      brandedContentOwnBrand,
      sendAsDraft: false,
    }
  }
  return {
    ...(config ? { tiktokConfigs: [config] } : {}),
    platforms: [platform.name],
    [platform.ids]: [ids[0]],
    contentType,
    ...(text === undefined ? {} : { text }),
    ...(media ? { mediaUrls: [(mediaUrls as string[])[0]] } : {}),
    // No scheduledAt: the CRM cron submits at the due time and AdaptlyPost publishes immediately.
    timezone: 'UTC',
  }
}

export async function preparePost(key: string, post: SocialPost): Promise<object> {
  if (post.platform === 'TikTok' && (post.provider !== 'adaptlypost' || socialPostError(post)))
    throw new ProviderError('Choose a video, visibility and confirm TikTok consent for AdaptlyPost.', 400)
  if (!supported(post.platform)) throw new ProviderError('Choose a supported AdaptlyPost network.', 400)
  const platform = platforms[post.platform]
  const accountId = post.accountId ?? ''
  if (!providerId(accountId)) throw new ProviderError('Select a valid AdaptlyPost account.', 400)
  let media: { url: string; type: 'image' | 'video' } | undefined
  if (post.mediaUrl) {
    const url = publicSocialMediaUrl(post.mediaUrl)
    const type = url && socialMediaType(post.platform as SocialPlatform, url)
    if (!url || !type)
      throw new ProviderError('Enter a direct public HTTPS media URL in a supported format.', 400)
    media = { url, type }
  }
  const text = post.text.trim() ? post.text : undefined
  if (!media && (!text || !platform.textOnly))
    throw new ProviderError(
      platform.textOnly
        ? 'Enter post text or add media.'
        : `${post.platform} requires a public image or video.`,
      400,
    )
  const t = post.platform === 'TikTok' ? post.tiktok : undefined
  const body = requestBody({
    ...(t
      ? {
          tiktokConfigs: [
            {
              connectionId: accountId,
              privacyLevel: t.privacyLevel,
              allowComments: t.allowComment,
              allowDuet: t.allowDuet,
              allowStitch: t.allowStitch,
              aiGenerated: t.videoMadeWithAi,
              brandedContent: t.commercialContentType === 'brand_content',
              brandedContentOwnBrand: t.commercialContentType === 'brand_organic',
              sendAsDraft: false,
            },
          ],
        }
      : {}),
    platforms: [platform.name],
    [platform.ids]: [accountId],
    contentType: media ? (media.type === 'image' ? 'IMAGE' : 'VIDEO') : 'TEXT',
    ...(text ? { text } : {}),
    ...(media ? { mediaUrls: [media.url] } : {}),
  })
  if (!body) throw new ProviderError('This post cannot be published through AdaptlyPost.', 400)

  const accounts = await listAccounts(key)
  if (!accounts.some((account) => account.id === accountId && account.platform === post.platform))
    throw new ProviderError('Reconnect the selected AdaptlyPost account or choose another account.', 400)

  // Dry run. It is the only documented check that AdaptlyPost accepts this account, media URL and plan.
  const check = unwrapObject(await adaptly(key, 'validate', '/social-posts/validate', body), 'valid')
  const entries = [check?.issues, check?.accounts].flatMap((list) => (Array.isArray(list) ? list : []))
  const blocked = entries.some(
    (item) => isObject(item) && (item.severity === 'ERROR' || item.status === 'BLOCKED'),
  )
  if (check?.valid !== true || check.outcome !== 'PUBLISH_NOW' || blocked)
    throw new ProviderError(
      'AdaptlyPost could not validate this post for immediate publishing. Review the account, media and API key permissions in AdaptlyPost.',
      400,
    )
  return body
}

export async function submitPost(key: string, prepared: object, requestId: string): Promise<string> {
  // requestId is accepted for the common adapter contract. AdaptlyPost documents no idempotency key,
  // so it is not sent and every ambiguous result below is reported as uncertain, never retried.
  if (typeof requestId !== 'string' || !requestId)
    throw new ProviderError('The publishing request is missing its request ID.', 400)
  const body = requestBody(prepared)
  if (!body) throw new ProviderError('The prepared AdaptlyPost request is not valid.', 400)
  const data = await adaptly(key, 'submit', '/social-posts', body)
  const result = isObject(data) && isObject(data.data) ? data.data : data
  const id = isObject(result) ? (result.id ?? result.postId) : undefined
  if (!providerId(id)) throw uncertain('AdaptlyPost did not return a post ID.')
  return id
}

function permalink(value: unknown, platform: Platform) {
  if (typeof value !== 'string' || value.length > 2048) return null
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

export async function checkPost(
  key: string,
  id: string,
  post: SocialPost,
): Promise<{ status: 'publishing' | 'published' | 'review'; url: string | null; error: string | null }> {
  const platform = post.platform
  const accountId = post.accountId
  if (
    !providerId(id) ||
    !supported(platform) ||
    !providerId(accountId) ||
    (platform === 'TikTok' && post.provider !== 'adaptlypost')
  )
    throw new ProviderError('AdaptlyPost post metadata is unavailable. ' + dashboard)
  const review = (error: string) => ({ status: 'review' as const, url: null, error })
  const data = unwrapObject(await adaptly(key, 'read', '/social-posts/' + id), 'id')
  const unconfirmed =
    'AdaptlyPost did not confirm the publishing result. Check the post in AdaptlyPost before scheduling again.'
  if (data?.id !== id || !Array.isArray(data.platforms)) return review(unconfirmed)
  const destinations = data.platforms.filter(
    (item): item is Json =>
      isObject(item) &&
      item.platform === platforms[platform].name &&
      [item.connectionId, item.pageId, item.facebookPageExternalId].includes(accountId),
  )
  // Exactly one destination was submitted. Anything else is not the post this CRM created.
  if (data.platforms.length !== 1 || destinations.length !== 1) return review(unconfirmed)
  const [destination] = destinations
  if (destination.publishManually === true || destination.tiktokDraftFallback === true)
    return review('AdaptlyPost is waiting for this post to be published manually.')
  if (destination.status === 'PUBLISHED')
    return { status: 'published', url: permalink(destination.postUrl, platform), error: null }
  if (destination.status === 'FAILED' || data.status === 'FAILED' || data.status === 'PARTIAL_FAILURE')
    return review(
      'AdaptlyPost reports that publishing failed. Open the post in AdaptlyPost to review or retry it.',
    )
  if (data.status === 'DRAFT')
    return review(
      'AdaptlyPost holds this post as a draft or for approval. Publish or approve it in AdaptlyPost.',
    )
  if (
    (destination.status === 'PENDING' || destination.status === 'PUBLISHING') &&
    (data.status === 'PENDING' || data.status === 'PUBLISHING' || data.status === 'SCHEDULED')
  )
    return { status: 'publishing', url: null, error: null }
  return review(unconfirmed)
}
