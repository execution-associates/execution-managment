import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { SocialPost, TikTokSettings } from '../model'
import { Effect, Option, Schema } from 'effect'
import { Failure } from '../protocol'
import {
  hostedSocialMediaId,
  isSocialPlatform,
  publicSocialMediaUrl,
  socialMediaType,
  socialUploadAccept,
  socialUploadLimits,
  type SocialAccount,
  tiktokVisibility,
  type TikTokOptions,
  SocialUpload,
  type UploadedSocialMedia,
} from '../social'
import { ApiError, AbortedError, http, run } from '../client'
import { TikTokOptions as TikTokOptionsSchema } from '../contracts'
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

function uploadMedia(request: XMLHttpRequest, file: File, progress: (fraction: number) => void) {
  // XHR exposes upload progress, unlike fetch. Keep cancellation in the same error
  // channel as the HTTP client, and abort the transport on fiber interruption.
  return Effect.callback<UploadedSocialMedia, ApiError | AbortedError>((resume) => {
    const fail = (message: string) => resume(Effect.fail(new ApiError({ message, status: request.status })))
    request.open('POST', '/api/social/media')
    request.setRequestHeader('Content-Type', file.type)
    request.setRequestHeader('X-File-Name', encodeURIComponent(file.name))
    request.responseType = 'json'
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) progress(event.loaded / event.total)
    }
    request.onerror = () => fail('The upload was interrupted. Check your connection and try again.')
    request.onabort = () => resume(Effect.fail(new AbortedError({ message: 'Upload canceled.' })))
    request.onload = () => {
      if (request.status === 401) window.dispatchEvent(new Event('workspace-session-expired'))
      const body = Schema.decodeUnknownOption(SocialUpload)(request.response)
      if (request.status === 201 && Option.isSome(body)) return resume(Effect.succeed(body.value.media))
      const error = Schema.decodeUnknownOption(Failure)(request.response)
      fail(Option.isSome(error) ? error.value.error : `Upload failed (${request.status})`)
    }
    request.send(file)
    return Effect.sync(() => request.abort())
  })
}

export function SocialComposer({
  post,
  change,
  setUploading,
  accounts,
  composio,
  demo,
  unavailable,
  files,
}: {
  post: SocialPost
  change: Dispatch<SetStateAction<SocialPost | null>>
  setUploading: (value: boolean) => void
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
  const [upload, setUpload] = useState<{ name: string; progress: number } | null>(null)
  const pending = useRef<XMLHttpRequest | null>(null)
  useEffect(
    () => () => {
      pending.current?.abort()
      pending.current = null
      setUploading(false)
    },
    [setUploading],
  )
  const [uploadError, setUploadError] = useState('')
  const [uploadedName, setUploadedName] = useState('')
  const destinations = accounts.filter(({ platform }) => platform === post.platform)
  const publicUrl = publicSocialMediaUrl(post.mediaUrl ?? '', [location.origin])
  const mediaType =
    publicUrl && isSocialPlatform(post.platform) ? socialMediaType(post.platform, publicUrl) : undefined
  // CRM-hosted media is public only once the post is due, so preview it through the session.
  const hostedId = hostedSocialMediaId(publicUrl)
  const previewUrl = hostedId ? '/api/social/media/' + hostedId : publicUrl
  const tikTokId = post.platform === 'TikTok' ? post.accountId : undefined
  const settings = post.tiktok ?? defaultTikTokSettings
  const managed = post.provider === 'adaptlypost' || post.provider === 'robinreach'
  const options =
    demo && tikTokId
      ? demoTikTokOptions
      : managed
        ? {
            ...demoTikTokOptions,
            creator:
              destinations.find((a) => a.provider === post.provider && a.id === tikTokId)?.label ??
              'Selected profile',
            privacyLevels: Object.entries(tiktokVisibility).map(([value, label]) => ({ value, label })),
          }
        : tikTok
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
  const showPublicMedia =
    isSocialPlatform(post.platform) &&
    post.provider !== 'composio' &&
    post.provider !== 'linkedin' &&
    post.provider !== 'x'

  useEffect(() => {
    if (demo || managed || !tikTokId || !mediaType) return
    let active = true
    setTikTok(null)
    setOptionsError('')
    const query = new URLSearchParams({ accountId: tikTokId, mediaType })
    void run(http.get(TikTokOptionsSchema, 'integrations/social/tiktok-options?' + query))
      .then((result) => {
        if (active) setTikTok(result)
      })
      .catch((error: Error) => {
        if (active) setOptionsError(error.message)
      })
    return () => {
      active = false
    }
  }, [demo, managed, tikTokId, mediaType, revision])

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

  function removeMedia() {
    resetPreview()
    setUploadedName('')
    setUploadError('')
    updateContent({ mediaUrl: '', mediaApproved: false })
  }

  function updateTikTok(patch: Partial<TikTokSettings>) {
    change({ ...post, tiktok: { ...settings, ...patch } })
  }

  async function chooseFile(file: File | undefined) {
    if (!file || !isSocialPlatform(post.platform)) return
    setUploadError('')
    const accepted = socialUploadAccept(post.platform).split(',')
    if (!accepted.includes(file.type)) {
      setUploadError(`${post.platform} does not accept this file type. Choose a supported image or video.`)
      return
    }
    const limit = socialUploadLimits[file.type.startsWith('image/') ? 'image' : 'video']
    if (file.size > limit) {
      setUploadError(`Choose a file of ${limit / 1024 ** 2} MiB or smaller.`)
      return
    }
    const request = new XMLHttpRequest()
    pending.current = request
    setUploading(true)
    setUpload({ name: file.name, progress: 0 })
    try {
      const media = await Effect.runPromise(
        uploadMedia(request, file, (progress) => setUpload({ name: file.name, progress })),
      )
      if (pending.current !== request) return
      resetPreview()
      setUploadedName(media.name)
      // A video upload may finish after the author edits the caption or status.
      change((latest) =>
        latest?.id === post.id
          ? {
              ...latest,
              mediaUrl: media.url,
              mediaApproved: false,
              ...(latest.platform === 'TikTok'
                ? {
                    tiktok: {
                      ...(latest.tiktok ?? defaultTikTokSettings),
                      contentPreviewConfirmed: false,
                      expressConsentGiven: false,
                    },
                  }
                : {}),
            }
          : latest,
      )
    } catch (error) {
      if (pending.current === request) setUploadError((error as Error).message)
    } finally {
      if (pending.current === request) {
        pending.current = null
        setUpload(null)
        setUploading(false)
      }
    }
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
          disabled={!!upload}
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
          <option>Google Business Profile</option>
        </select>
      </label>
      {isSocialPlatform(post.platform) && (
        <label className="field">
          Publishing account
          <select
            name="accountId"
            aria-label="Publishing account"
            disabled={!!upload}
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
          {!tikTokId
            ? 'Choose a TikTok publisher. Connect AdaptlyPost, RobinReach or Zernio to schedule videos. Check that your plan includes API access.'
            : managed
              ? 'Video publishing. Choose visibility allowed by your account. The provider checks access when the post is due.'
              : 'Zernio checks current creator settings before publishing.'}{' '}
          Compare plans for{' '}
          <a className="link" target="_blank" rel="noreferrer" href="https://adaptlypost.com/pricing">
            AdaptlyPost
          </a>
          ,{' '}
          <a className="link" target="_blank" rel="noreferrer" href="https://robinreach.com/en/pricing">
            RobinReach
          </a>{' '}
          and{' '}
          <a className="link" target="_blank" rel="noreferrer" href="https://zernio.com/pricing">
            Zernio
          </a>
          .
        </small>
      )}
      {post.platform === 'Google Business Profile' && (
        <small className="span-2">
          Standard update for the selected business location. Add up to 1,500 characters and one optional JPEG
          or PNG.
        </small>
      )}
      {post.platform === 'X' && post.provider !== 'x' && (
        <small className="span-2">Check your plan for X usage charges and posting limits.</small>
      )}
      {post.provider === 'instagram' && (
        <small className="span-2">
          Use a JPEG photo or a Reel. The post stays in Publishing while Instagram processes the media.
        </small>
      )}
      {post.provider === 'facebook' && (
        <small className="span-2">Direct Facebook supports Page text and photos.</small>
      )}
      {(post.provider === 'linkedin' || post.provider === 'x') && (
        <small className="span-2">Direct posts are text only.</small>
      )}
      {!showPublicMedia && post.mediaUrl && (
        <div className="span-2 work-small work-inline work-inline-wrap">
          <span>This post still has media. This destination cannot publish it.</span>
          <button className="link" type="button" onClick={removeMedia}>
            Remove media
          </button>
        </div>
      )}
      {showPublicMedia && (
        <>
          <div className="field span-2">
            <span>
              Media {post.platform === 'TikTok' || post.platform === 'Instagram' ? '' : '(optional)'}
            </span>
            {hostedId ? (
              <p className="work-small work-inline work-inline-wrap">
                <span className="work-prewrap">{uploadedName || 'Uploaded media'} · stored in the CRM</span>
                <button className="link" type="button" disabled={!!upload} onClick={removeMedia}>
                  Remove media
                </button>
              </p>
            ) : (
              <input
                type="text"
                inputMode="url"
                aria-label="Public media URL"
                disabled={!!upload}
                placeholder="https://cdn.example.com/post.mp4"
                value={post.mediaUrl ?? ''}
                onChange={(event) => {
                  resetPreview()
                  updateContent({ mediaUrl: event.target.value, mediaApproved: false })
                }}
              />
            )}
            {!demo && (
              <label className="work-inline work-small">
                <input
                  type="file"
                  aria-label="Upload media"
                  accept={isSocialPlatform(post.platform) ? socialUploadAccept(post.platform) : undefined}
                  disabled={!!upload}
                  onChange={(event) => {
                    const file = event.target.files?.[0]
                    event.target.value = ''
                    void chooseFile(file)
                  }}
                />
              </label>
            )}
            {upload && (
              <p className="work-small work-muted work-prewrap" role="status">
                Uploading {upload.name}… {Math.round(upload.progress * 100)}%
              </p>
            )}
            {uploadError && (
              <p role="alert" className="work-small work-error">
                {uploadError}
              </p>
            )}
            <small className="work-small work-muted">
              Upload an image (up to 20 MiB) or video (up to 95 MiB), or enter a direct public HTTPS link.
              Uploaded media stays private until the post’s scheduled time, when publishing services can fetch
              it.
            </small>
          </div>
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
                {hostedId
                  ? 'I approve making this media public for the scheduled post.'
                  : 'This media is public and approved for publication.'}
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
                      src={previewUrl}
                      alt="Post media"
                      referrerPolicy="no-referrer"
                      onLoad={() => setLoaded(true)}
                      onError={() => setPreviewError('The media could not be loaded.')}
                    />
                  ) : (
                    <video
                      className="work-social-preview"
                      src={previewUrl}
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
              {post.provider === 'robinreach' ? (
                <label className="work-inline work-small">
                  <input
                    type="checkbox"
                    checked={!!settings.acceptProviderDefaults}
                    onChange={(e) =>
                      updateTikTok({ acceptProviderDefaults: e.target.checked, expressConsentGiven: false })
                    }
                  />
                  This is a non-commercial video. Use RobinReach’s defaults for comments, duets and stitches.
                  For custom controls or brand disclosures choose AdaptlyPost or Zernio.
                </label>
              ) : (
                <>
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
                          commercialContentType: event.target
                            .value as TikTokSettings['commercialContentType'],
                          expressConsentGiven: false,
                        })
                      }
                    >
                      <option value="none">No commercial content</option>
                      <option value="brand_organic">My brand</option>
                      <option value="brand_content">Paid partnership</option>
                    </select>
                  </label>
                </>
              )}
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
                  disabled={
                    !settings.contentPreviewConfirmed ||
                    !options.canPostMore ||
                    (post.provider === 'robinreach' && !settings.acceptProviderDefaults)
                  }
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
