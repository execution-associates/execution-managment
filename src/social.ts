import type { SocialPost } from './model'

export const socialPlatforms = {
  Instagram: 'instagram',
  TikTok: 'tiktok',
  Facebook: 'facebook',
  LinkedIn: 'linkedin',
} as const

export type SocialPlatform = keyof typeof socialPlatforms

export interface SocialAccount {
  provider?: 'zernio' | 'adaptlypost' | 'robinreach'
  id: string
  platform: SocialPlatform
  label: string
}

export interface TikTokOptions {
  creator: string
  canPostMore: boolean
  privacyLevels: { value: string; label: string }[]
  allowComment: boolean
  allowDuet: boolean
  allowStitch: boolean
  maxVideoDurationSec?: number
}

export const captionLimits = { Instagram: 2200, TikTok: 2200, Facebook: 63206, LinkedIn: 3000 } as const
const formats: Record<SocialPlatform, { image: string[]; video: string[] }> = {
  Instagram: { image: ['jpg', 'jpeg', 'png'], video: ['mov', 'mp4'] },
  TikTok: { image: ['jpg', 'jpeg', 'png', 'webp'], video: ['mov', 'mp4', 'webm'] },
  Facebook: { image: ['jpg', 'jpeg', 'png'], video: ['mov', 'mp4'] },
  LinkedIn: { image: ['jpg', 'jpeg', 'png'], video: ['mov', 'mp4'] },
}

// Media uploaded to CRM storage for a post. The token is the only credential
// for the public URL, which serves the file only once its post is due.
export const socialUploadTypes = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
} as const
export type SocialUploadType = keyof typeof socialUploadTypes
export const socialUploadLimits = { image: 20 * 1024 * 1024, video: 95 * 1024 * 1024 } as const
export const hostedSocialMediaPath = /^\/social-media\/([A-Za-z0-9_-]{43})\.(jpg|png|webp|mp4|mov|webm)$/

export interface UploadedSocialMedia {
  id: string
  url: string
  name: string
  type: SocialUploadType
  size: number
}

/** Returns the upload token when the URL points at CRM-hosted post media. */
export function hostedSocialMediaId(value: string | undefined) {
  const url = value ? URL.parse(value) : null
  return url?.protocol === 'https:' && !url.search && !url.hash
    ? url.pathname.match(hostedSocialMediaPath)?.[1]
    : undefined
}

export function socialUploadAccept(platform: SocialPlatform) {
  return Object.entries(socialUploadTypes)
    .filter(([, ext]) => [...formats[platform].image, ...formats[platform].video].includes(ext))
    .map(([type]) => type)
    .join(',')
}

export function isSocialPlatform(platform: SocialPost['platform']): platform is SocialPlatform {
  return Object.hasOwn(socialPlatforms, platform)
}

export function publicSocialMediaUrl(value: string, blockedOrigins: (string | undefined)[] = []) {
  if (!value || value.length > 2048 || /[\s\\]/.test(value)) return
  try {
    const url = new URL(value)
    const host = url.hostname.toLowerCase()
    if (
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) ||
      /\.(?:local|internal|home|lan|corp|localhost|example|test|invalid|onion)$/.test(host) ||
      /(?:^|\.)home\.arpa$/.test(host) ||
      /(?:^|\/)(?:api|assets-private)(?:\/|$)/i.test(decodeURIComponent(url.pathname))
    )
      return
    // The CRM's own origins are private, except for the hosted post media route.
    for (const origin of blockedOrigins) {
      if (origin && host === URL.parse(origin)?.hostname && !hostedSocialMediaPath.test(url.pathname)) return
    }
    return url.href
  } catch {
    return undefined
  }
}

export function socialMediaType(platform: SocialPlatform, url: string): 'image' | 'video' | undefined {
  const ext = new URL(url).pathname.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? ''
  if (formats[platform].image.includes(ext)) return 'image'
  if (formats[platform].video.includes(ext)) return 'video'
}

export function socialPostError(
  post: SocialPost,
  blockedOrigins: (string | undefined)[] = [],
): string | undefined {
  if (!isSocialPlatform(post.platform)) return 'This platform is available for planning.'
  if (post.fileId) return 'Remove the CRM file attachment before scheduling.'
  if (!post.provider || post.provider === 'composio') {
    if (post.platform !== 'LinkedIn' || post.mediaUrl)
      return 'Select a connected publishing account for this post.'
    return !post.text.trim() || post.text.length > captionLimits.LinkedIn
      ? 'LinkedIn post text must contain 1 to 3,000 characters.'
      : undefined
  }
  if (post.platform === 'TikTok' && post.provider !== 'zernio')
    return 'Use a Zernio account for TikTok creator controls.'
  if (!post.accountId) return 'Select a publishing account.'
  const url = publicSocialMediaUrl(post.mediaUrl ?? '', blockedOrigins)
  const media = url && socialMediaType(post.platform, url)
  if (post.mediaUrl && (!media || !post.mediaApproved))
    return 'Enter a direct public HTTPS media URL in a supported format and confirm it is approved for publication.'
  if (!media && (post.platform === 'Instagram' || post.platform === 'TikTok'))
    return `${post.platform} requires a public image or video.`
  if (!post.text.trim() && !media) return 'Enter post text or add media.'
  const limit = post.platform === 'TikTok' && media === 'image' ? 90 : captionLimits[post.platform]
  if (post.text.length > limit)
    return `${post.platform} text is limited to ${limit.toLocaleString()} characters.`
  if (
    post.platform === 'TikTok' &&
    (!post.tiktok?.privacyLevel || !post.tiktok.contentPreviewConfirmed || !post.tiktok.expressConsentGiven)
  )
    return 'Choose TikTok visibility, preview the post and confirm your consent to publish.'
  if (
    post.platform === 'TikTok' &&
    post.tiktok?.commercialContentType === 'brand_content' &&
    post.tiktok.privacyLevel === 'SELF_ONLY'
  )
    return 'TikTok paid partnerships need a visibility other than Only me.'
  if (post.platform === 'TikTok' && media === 'image' && post.tiktok?.videoMadeWithAi)
    return 'Publish AI-generated TikTok photos in TikTok to apply the required label.'
}
