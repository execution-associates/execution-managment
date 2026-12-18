import { useEffect, useState } from 'react'
import type { SocialPost, TikTokSettings } from '../model'
import {
  isSocialPlatform,
  publicSocialMediaUrl,
  socialMediaType,
  type SocialAccount,
  type TikTokOptions,
} from '../social'
import { api } from '../ui'
import { names } from '../providers'

function accountKey(account: SocialAccount) {
  return (account.provider ?? 'zernio') + ':' + account.id
}

export const defaultTikTokSettings: TikTokSettings = {
  privacyLevel: '',
  allowComment: false,
  allowDuet: false,
  allowStitch: false,
  commercialContentType: 'none',
  videoMadeWithAi: false,
  contentPreviewConfirmed: false,
  expressConsentGiven: false,
}

const demoTikTokOptions: TikTokOptions = {
  creator: 'Sample creator',
  canPostMore: true,
  privacyLevels: [{ value: 'PUBLIC_TO_EVERYONE', label: 'Public' }],
  allowComment: true,
  allowDuet: true,
  allowStitch: true,
  maxVideoDurationSec: 600,
}

export function SocialComposer({
  post,
  change,
  accounts,
  composio,
  demo,
  unavailable,
  files,
}: {
  post: SocialPost
  change: (post: SocialPost) => void
  accounts: SocialAccount[]
  composio: boolean
  demo: boolean
  unavailable: string
  files: { id: string; name: string }[]
}) {
  const [preview, setPreview] = useState(false)
  const [previewError, setPreviewError] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [duration, setDuration] = useState<number>()
  const [tikTok, setTikTok] = useState<TikTokOptions | null>(null)
  const [optionsError, setOptionsError] = useState('')
  const [revision, reload] = useState(0)
  const destinations = accounts.filter(({ platform }) => platform === post.platform)
  const publicUrl = publicSocialMediaUrl(post.mediaUrl ?? '', [location.origin])
  const mediaType =
    publicUrl && isSocialPlatform(post.platform) ? socialMediaType(post.platform, publicUrl) : undefined
  const tikTokId = post.platform === 'TikTok' && post.provider === 'zernio' ? post.accountId : undefined
  const settings = post.tiktok ?? defaultTikTokSettings
  const options = demo && tikTokId ? demoTikTokOptions : tikTok
  const maxDuration = Math.min(600, options?.maxVideoDurationSec ?? 600)
  const durationError =
    tikTokId &&
    mediaType === 'video' &&
    duration !== undefined &&
    (!Number.isFinite(duration) || duration < 3 || duration > maxDuration)
      ? `This TikTok account accepts videos from 3 to ${maxDuration} seconds.`
      : ''
  const selectedAccount =
    post.provider && post.provider !== 'composio'
      ? post.accountId
        ? post.provider + ':' + post.accountId
        : ''
      : post.platform === 'LinkedIn' && composio
        ? 'composio'
        : ''
  const showPublicMedia = isSocialPlatform(post.platform) && post.provider !== 'composio'

  useEffect(() => {
    if (demo || !tikTokId || !mediaType) return
    let active = true
    setTikTok(null)
    setOptionsError('')
    const query = new URLSearchParams({ accountId: tikTokId, mediaType })
    void api<TikTokOptions>('integrations/social/tiktok-options?' + query)
      .then((result) => {
        if (active) setTikTok(result)
      })
      .catch((error: Error) => {
        if (active) setOptionsError(error.message)
      })
    return () => {
      active = false
    }
  }, [demo, tikTokId, mediaType, revision])

  function updateContent(patch: Partial<SocialPost>) {
    change({
      ...post,
      ...patch,
      ...(post.platform === 'TikTok'
        ? { tiktok: { ...settings, contentPreviewConfirmed: false, expressConsentGiven: false } }
        : {}),
    })
  }

  function resetPreview() {
    setPreview(false)
    setPreviewError('')
    setLoaded(false)
    setDuration(undefined)
  }

  function updateTikTok(patch: Partial<TikTokSettings>) {
    change({ ...post, tiktok: { ...settings, ...patch } })
  }

  function onVideoLoaded(video: HTMLVideoElement) {
    setDuration(video.duration)
    setLoaded(true)
  }

  return (
    <>
      <label className="field span-2">
        Post text
        <textarea
          name="text"
          aria-label="Post text"
          rows={5}
          value={post.text}
          onChange={(event) => updateContent({ text: event.target.value })}
          autoFocus
        />
      </label>
      <label className="field">
        Platform
        <select
          name="platform"
          aria-label="Platform"
          value={post.platform}
          onChange={(event) => {
            const platform = event.target.value as SocialPost['platform']
            const matches = accounts.filter((item) => item.platform === platform)
            resetPreview()
            change({
              ...post,
              platform,
              provider:
                platform === 'LinkedIn' && !matches.length && composio
                  ? 'composio'
                  : isSocialPlatform(platform)
                    ? matches.length === 1
                      ? (matches[0].provider ?? 'zernio')
                      : 'zernio'
                    : undefined,
              accountId: matches.length === 1 ? matches[0].id : undefined,
              mediaApproved: false,
              tiktok: undefined,
              status: 'draft',
            })
          }}
        >
          <option>LinkedIn</option>
          <option>Instagram</option>
          <option>Facebook</option>
          <option>TikTok</option>
          <option>X</option>
        </select>
      </label>
      {isSocialPlatform(post.platform) && (
        <label className="field">
          Publishing account
          <select
            name="accountId"
            aria-label="Publishing account"
            value={selectedAccount}
            onChange={(event) => {
              const id = event.target.value
              const selected = destinations.find((account) => accountKey(account) === id)
              resetPreview()
              change({
                ...post,
                provider: id === 'composio' ? 'composio' : (selected?.provider ?? 'zernio'),
                accountId: selected?.id,
                mediaApproved: false,
                tiktok: undefined,
              })
            }}
          >
            <option value="">Choose account</option>
            {post.platform === 'LinkedIn' && composio && (
              <option value="composio">LinkedIn via Composio</option>
            )}
            {destinations.map((account) => (
              <option key={accountKey(account)} value={accountKey(account)}>
                {account.label} · {names[account.provider ?? 'zernio']}
              </option>
            ))}
            {post.accountId && !destinations.some((account) => accountKey(account) === selectedAccount) && (
              <option value={selectedAccount} disabled>
                Previously selected account unavailable
              </option>
            )}
          </select>
        </label>
      )}
      {post.platform === 'TikTok' && (
        <small className="span-2">
          TikTok requires a Zernio connection for creator settings and publishing consent.
        </small>
      )}
      {showPublicMedia && (
        <>
          <label className="field span-2">
            Public media URL {post.platform === 'TikTok' || post.platform === 'Instagram' ? '' : '(optional)'}
            <input
              type="text"
              inputMode="url"
              placeholder="https://cdn.example.com/post.mp4"
              value={post.mediaUrl ?? ''}
              onChange={(event) => {
                resetPreview()
                updateContent({ mediaUrl: event.target.value, mediaApproved: false })
              }}
            />
          </label>
          {post.mediaUrl && !(publicUrl && mediaType) && (
            <p className="span-2 work-small work-muted">
              Enter a direct public HTTPS link to a supported image or video file.
            </p>
          )}
          {publicUrl && mediaType && (
            <>
              <label className="work-inline work-small span-2">
                <input
                  type="checkbox"
                  checked={!!post.mediaApproved}
                  onChange={(event) => updateContent({ mediaApproved: event.target.checked })}
                />{' '}
                This media is public and approved for publication.
              </label>
              <div className="span-2 work-project-detail">
                <div>
                  <button
                    className="btn"
                    type="button"
                    onClick={() => {
                      if (preview) resetPreview()
                      else setPreview(true)
                    }}
                  >
                    {preview ? 'Hide media preview' : 'Load media preview'}
                  </button>
                </div>
                {preview &&
                  (mediaType === 'image' ? (
                    <img
                      className="work-social-preview"
                      src={publicUrl}
                      alt="Post media"
                      referrerPolicy="no-referrer"
                      onLoad={() => setLoaded(true)}
                      onError={() => setPreviewError('The media could not be loaded.')}
                    />
                  ) : (
                    <video
                      className="work-social-preview"
                      src={publicUrl}
                      controls
                      playsInline
                      preload="metadata"
                      onLoadedMetadata={(event) => onVideoLoaded(event.currentTarget)}
                      onError={() => setPreviewError('The media could not be loaded.')}
                    />
                  ))}
                {(previewError || durationError) && (
                  <p role="alert" className="work-small work-error">
                    {previewError || durationError}
                  </p>
                )}
              </div>
            </>
          )}
        </>
      )}
      {tikTokId && mediaType && (
        <div className="span-2 work-project-detail">
          {optionsError && (
            <p role="alert" className="work-small work-error">
              {optionsError}{' '}
              <button className="link" type="button" onClick={() => reload((current) => current + 1)}>
                Try again
              </button>
            </p>
          )}
          {options && (
            <>
              <p className="work-small work-muted">
                Posting as {options.creator}.{' '}
                {options.canPostMore ? '' : 'TikTok reports that publishing is currently restricted.'}
              </p>
              <label className="field">
                TikTok visibility
                <select
                  value={settings.privacyLevel}
                  onChange={(event) =>
                    updateTikTok({ privacyLevel: event.target.value, expressConsentGiven: false })
                  }
                >
                  <option value="">Choose visibility</option>
                  {options.privacyLevels.map(({ value, label }) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <div className="work-inline work-inline-wrap">
                {(
                  [
                    ['allowComment', 'Allow comments'],
                    ...(mediaType === 'video'
                      ? [
                          ['allowDuet', 'Allow duets'],
                          ['allowStitch', 'Allow stitches'],
                        ]
                      : []),
                  ] as ['allowComment' | 'allowDuet' | 'allowStitch', string][]
                ).map(([key, label]) => (
                  <label key={key} className="work-inline work-small">
                    <input
                      type="checkbox"
                      disabled={!options[key]}
                      checked={options[key] && settings[key]}
                      onChange={(event) =>
                        updateTikTok({ [key]: event.target.checked, expressConsentGiven: false })
                      }
                    />{' '}
                    {label}
                  </label>
                ))}
              </div>
              <label className="field">
                Commercial disclosure
                <select
                  value={settings.commercialContentType}
                  onChange={(event) =>
                    updateTikTok({
                      commercialContentType: event.target.value as TikTokSettings['commercialContentType'],
                      expressConsentGiven: false,
                    })
                  }
                >
                  <option value="none">No commercial content</option>
                  <option value="brand_organic">My brand</option>
                  <option value="brand_content">Paid partnership</option>
                </select>
              </label>
              <label className="work-inline work-small">
                <input
                  type="checkbox"
                  checked={settings.videoMadeWithAi}
                  onChange={(event) =>
                    updateTikTok({ videoMadeWithAi: event.target.checked, expressConsentGiven: false })
                  }
                />{' '}
                AI-generated media
              </label>
              <label className="work-inline work-small">
                <input
                  type="checkbox"
                  disabled={!loaded || !!previewError || !!durationError}
                  checked={settings.contentPreviewConfirmed}
                  onChange={(event) =>
                    updateTikTok({
                      contentPreviewConfirmed: event.target.checked,
                      expressConsentGiven: false,
                    })
                  }
                />{' '}
                I previewed the media and reviewed the post text.
              </label>
              <label className="work-inline work-small">
                <input
                  type="checkbox"
                  disabled={!settings.contentPreviewConfirmed || !options.canPostMore}
                  checked={settings.expressConsentGiven}
                  onChange={(event) => updateTikTok({ expressConsentGiven: event.target.checked })}
                />{' '}
                I consent to publishing this post to the selected TikTok account.
              </label>
              <p className="work-small work-muted">
                By publishing, you agree to TikTok’s{' '}
                <a
                  href="https://www.tiktok.com/legal/page/global/music-usage-confirmation/en"
                  className="link"
                  target="_blank"
                  rel="noreferrer"
                >
                  Music Usage Confirmation
                </a>
                {settings.commercialContentType !== 'none' && (
                  <>
                    {' '}
                    and{' '}
                    <a
                      href="https://www.tiktok.com/legal/page/global/bc-policy/en"
                      className="link"
                      target="_blank"
                      rel="noreferrer"
                    >
                      Branded Content Policy
                    </a>
                  </>
                )}
                .
              </p>
            </>
          )}
        </div>
      )}
      <label className="field span-2">
        CRM file for planning
        <select value={post.fileId} onChange={(event) => change({ ...post, fileId: event.target.value })}>
          <option value="">No CRM file</option>
          {files.map((file) => (
            <option value={file.id} key={file.id}>
              {file.name}
            </option>
          ))}
          {post.fileId && !files.some((file) => file.id === post.fileId) && (
            <option value={post.fileId}>Current attachment</option>
          )}
        </select>
      </label>
      {unavailable && <p className="span-2 work-small work-muted">{unavailable}</p>}
    </>
  )
}
