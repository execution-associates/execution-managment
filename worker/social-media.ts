import type { SocialPost, Workspace } from '../src/model'
import { usedBytes } from './storage-quota'
import {
  hostedSocialMediaId,
  publicSocialMediaUrl,
  socialUploadLimits,
  socialUploadTypes,
  type SocialUploadType,
  type UploadedSocialMedia,
} from '../src/social'
import { canAccess } from './access'
import { HttpError, json } from './http'
import { type AuthContext, type Env, readWorkspace } from './platform'

// Post media lives beside workspace files in R2 (Cloudflare) or the VM blob
// store, under its own prefix, owner and retention rules. It is never listed
// in Files and never readable through the Files routes.
const prefix = 'social/'
const releaseGraceMs = 24 * 60 * 60_000

interface MediaRow {
  id: string
  owner_id: string
  name: string
  media_type: SocialUploadType
  ext: string
  size: number
  created_at: number
  released_at: number | null
  published_at: number | null
}

const kind = (type: SocialUploadType) => (type.startsWith('image/') ? 'image' : 'video')

function token() {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

function mediaName(value: string | null) {
  let name = ''
  try {
    name = decodeURIComponent(value ?? '')
  } catch {
    name = ''
  }
  return (
    Array.from(name.replace(/[\/\\\u0000-\u001f\u007f]/g, '_').trim())
      .slice(0, 200)
      .join('') || 'media'
  )
}

/** The public origin providers fetch media from. The website origin is public by design. */
export function socialMediaOrigin(env: Pick<Env, 'WEBSITE_ORIGIN' | 'PUBLIC_URL'>, requestUrl: string) {
  for (const candidate of [env.WEBSITE_ORIGIN, env.PUBLIC_URL, requestUrl]) {
    const url = candidate ? URL.parse(candidate) : null
    if (url?.protocol === 'https:') return url.origin
  }
}

function signatureMatches(type: SocialUploadType, head: Uint8Array) {
  const ascii = (start: number, text: string) =>
    Array.from(text).every((char, index) => head[start + index] === char.charCodeAt(0))
  switch (type) {
    case 'image/jpeg':
      return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff
    case 'image/png':
      return [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, index) => head[index] === byte)
    case 'image/webp':
      return ascii(0, 'RIFF') && ascii(8, 'WEBP')
    case 'video/mp4':
    case 'video/quicktime':
      return ascii(4, 'ftyp') || ascii(4, 'moov') || ascii(4, 'mdat') || ascii(4, 'wide')
    case 'video/webm':
      return head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3
  }
}

/** Streams the body while enforcing its declared length and file signature. */
function checkedStream(body: ReadableStream<Uint8Array>, type: SocialUploadType, length: number) {
  const head = new Uint8Array(12)
  let received = 0
  const state: { failure?: HttpError } = {}
  const fail = (status: number, message: string) => {
    state.failure = new HttpError(status, message)
    throw state.failure
  }
  const check = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (received < head.length) head.set(chunk.subarray(0, head.length - received), received)
      const before = received
      received += chunk.byteLength
      if (received > length) fail(413, 'The upload is larger than declared.')
      if (before < head.length && received >= head.length && !signatureMatches(type, head))
        fail(415, 'The file content does not match its image or video type.')
      controller.enqueue(chunk)
    },
    flush() {
      if (received < head.length && !signatureMatches(type, head))
        fail(415, 'The file content does not match its image or video type.')
      if (received !== length) fail(400, 'The upload ended before the file was complete.')
    },
  })
  const checked = body.pipeThrough(check)
  // R2 requires a known length for streamed writes. The VM store accepts any stream.
  if (typeof FixedLengthStream === 'undefined') return { stream: checked, done: Promise.resolve(), state }
  const fixed = new FixedLengthStream(length)
  const done = checked.pipeTo(fixed.writable)
  return { stream: fixed.readable, done, state }
}

function requireSocial(auth: AuthContext) {
  if (!canAccess(auth.member, 'Social')) throw new HttpError(403, 'Social calendar access is required.')
}

export async function uploadSocialMedia(request: Request, env: Env, auth: AuthContext) {
  requireSocial(auth)
  const type = request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase() ?? ''
  if (!Object.hasOwn(socialUploadTypes, type))
    throw new HttpError(415, 'Upload a JPEG, PNG or WebP image, or an MP4, MOV or WebM video.')
  const mediaType = type as SocialUploadType
  const declared = request.headers.get('Content-Length')
  const size = declared && /^\d{1,12}$/.test(declared) ? Number(declared) : NaN
  if (!Number.isSafeInteger(size) || size < 1) throw new HttpError(411, 'The upload size is required.')
  const limit = socialUploadLimits[kind(mediaType)]
  if (size > limit)
    throw new HttpError(
      413,
      `${kind(mediaType) === 'image' ? 'Images' : 'Videos'} must be ${limit / 1024 ** 2} MiB or smaller.`,
    )
  if (!request.body) throw new HttpError(400, 'Choose a file to upload.')
  const origin = socialMediaOrigin(env, request.url)
  const id = token()
  const ext = socialUploadTypes[mediaType]
  const url = origin && publicSocialMediaUrl(`${origin}/social-media/${id}.${ext}`, [])
  if (!url)
    throw new HttpError(
      503,
      'Uploads need a public HTTPS domain. Set PUBLIC_URL or WEBSITE_ORIGIN to the address publishing services can reach.',
    )
  if ((await usedBytes(env, auth.member.id)) + size > auth.member.quotaGB * 1024 ** 3)
    throw new HttpError(413, 'The file exceeds your storage quota.')

  const now = Date.now()
  const name = mediaName(request.headers.get('X-File-Name'))
  // Record the upload first, as released, so an interrupted write is still pruned.
  await env.DB.prepare(
    `INSERT INTO social_media (id, owner_id, name, media_type, ext, size, created_at, released_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, auth.member.id, name, mediaType, ext, size, now, now)
    .run()
  const { stream, done, state } = checkedStream(request.body, mediaType, size)
  try {
    await Promise.all([env.FILES.put(prefix + id, stream), done])
  } catch (error) {
    await removeMedia(env, id).catch(() => undefined)
    throw (
      state.failure ??
      (error instanceof HttpError
        ? error
        : new HttpError(400, 'The upload could not be completed. Try again.'))
    )
  }
  if (state.failure) {
    await removeMedia(env, id).catch(() => undefined)
    throw state.failure
  }
  const media: UploadedSocialMedia = { id, url, name, type: mediaType, size }
  return json({ media }, 201)
}

async function removeMedia(env: Env, id: string) {
  await env.FILES.delete(prefix + id)
  await env.DB.prepare('DELETE FROM social_media WHERE id = ?').bind(id).run()
}

function referencingPosts(posts: SocialPost[], id: string) {
  return posts.filter((post) => hostedSocialMediaId(post.mediaUrl) === id)
}

/** Public provider access: only once a referencing post is due or has been sent. */
function publiclyAvailable(posts: SocialPost[], now: number) {
  return posts.some(
    (post) =>
      post.status === 'publishing' ||
      post.status === 'published' ||
      post.status === 'review' ||
      (post.status === 'scheduled' && post.mediaApproved && Date.parse(post.scheduledAt) <= now),
  )
}

function mediaRange(value: string | null, size: number) {
  const match = value?.match(/^bytes=(\d*)-(\d*)$/)
  if (!match || (!match[1] && !match[2])) return undefined
  const offset = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
  if (!Number.isSafeInteger(offset) || offset > end || offset >= size) return null
  return { offset, length: end - offset + 1 }
}

async function sendMedia(request: Request, env: Env, row: MediaRow, publicAccess: boolean) {
  const range = mediaRange(request.headers.get('Range'), row.size)
  if (range === null)
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${row.size}` } })
  const headers = new Headers({
    'Content-Type': row.media_type,
    'Content-Disposition': `inline; filename="post.${row.ext}"`,
    'Content-Length': String(range?.length ?? row.size),
    'Cache-Control': publicAccess ? 'no-store' : 'private, no-store',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': publicAccess ? 'cross-origin' : 'same-origin',
    'Accept-Ranges': 'bytes',
  })
  if (range)
    headers.set('Content-Range', `bytes ${range.offset}-${range.offset + range.length - 1}/${row.size}`)
  const status = range ? 206 : 200
  if (request.method === 'HEAD') return new Response(null, { headers, status })
  const object = await env.FILES.get(prefix + row.id, range ? { range } : undefined)
  if (!object || !('body' in object)) return new Response('Not found', { status: 404 })
  return new Response(object.body, { headers, status })
}

const notFound = () =>
  new Response('Not found', {
    status: 404,
    headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' },
  })

async function findMedia(env: { DB: D1Database }, id: string) {
  return env.DB.prepare('SELECT * FROM social_media WHERE id = ?').bind(id).first<MediaRow>()
}

/** GET /social-media/<token>.<ext>, with no session. Used by publishing services. */
export async function servePublicSocialMedia(request: Request, env: Env, id: string, ext: string) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return notFound()
  const row = await findMedia(env, id)
  if (!row || row.ext !== ext) return notFound()
  const state = await readWorkspace(env)
  if (!state || !publiclyAvailable(referencingPosts(state.workspace.posts, id), Date.now())) return notFound()
  return sendMedia(request, env, row, true)
}

/** Signed-in preview and removal. Post media is visible to members with Social access. */
export async function socialMediaRoute(request: Request, env: Env, auth: AuthContext, id: string) {
  requireSocial(auth)
  const row = await findMedia(env, id)
  const posts = referencingPosts(auth.state.workspace.posts, id)
  const owner = row?.owner_id === auth.member.id
  if (!row || (!owner && !posts.length)) throw new HttpError(404, 'Media not found.')
  if (request.method === 'GET' || request.method === 'HEAD') return sendMedia(request, env, row, false)
  if (request.method === 'DELETE') {
    if (!owner && auth.member.role !== 'admin') throw new HttpError(404, 'Media not found.')
    if (posts.length) throw new HttpError(409, 'Remove the media from its post and save before deleting it.')
    await removeMedia(env, id)
    return json({ ok: true })
  }
  throw new HttpError(405, 'Use GET, HEAD or DELETE.')
}

/** Throws when a post points at CRM-hosted media that no longer exists. */
export async function hostedSocialMediaError(env: { DB: D1Database }, post: SocialPost) {
  const id = hostedSocialMediaId(post.mediaUrl)
  if (!id) return undefined
  const row = await findMedia(env, id)
  return row && `/social-media/${id}.${row.ext}` === new URL(post.mediaUrl!).pathname
    ? undefined
    : 'The uploaded media is no longer available. Upload it again and reschedule the post.'
}

function retentionMs(env: Env & { SOCIAL_MEDIA_RETENTION_DAYS?: string }) {
  const days = Number(env.SOCIAL_MEDIA_RETENTION_DAYS ?? 30)
  return (Number.isInteger(days) && days >= 1 && days <= 365 ? days : 30) * 24 * 60 * 60_000
}

/**
 * Retention: unreferenced uploads are deleted 24 hours after they were last
 * referenced. Media of published posts is deleted after the retention period
 * (30 days by default). Media of drafts, scheduled, failed and review posts is kept.
 */
export async function pruneSocialMedia(env: Env, workspace: Workspace, now = Date.now()) {
  // Rotate through larger libraries instead of revisiting only the oldest files.
  const count = await env.DB.prepare('SELECT count(*) AS total FROM social_media').first<{ total: number }>()
  if (!count?.total) return
  const batch = 250
  const offset = (Math.floor(now / 60_000) % Math.ceil(count.total / batch)) * batch
  const rows = await env.DB.prepare(
    'SELECT id, released_at, published_at FROM social_media ORDER BY id LIMIT ? OFFSET ?',
  )
    .bind(batch, offset)
    .all<Pick<MediaRow, 'id' | 'released_at' | 'published_at'>>()
  const references = new Map<string, SocialPost[]>()
  for (const post of workspace.posts ?? []) {
    const id = hostedSocialMediaId(post.mediaUrl)
    if (!id) continue
    const group = references.get(id) ?? []
    group.push(post)
    references.set(id, group)
  }
  const keep = retentionMs(env)
  let deleted = 0
  for (const row of rows.results) {
    const posts = references.get(row.id) ?? []
    const published = posts.length > 0 && posts.every((post) => post.status === 'published')
    const expired = posts.length
      ? published && row.published_at !== null && row.published_at <= now - keep
      : row.released_at !== null && row.released_at <= now - releaseGraceMs
    if (expired) {
      if (deleted++ < 25) await removeMedia(env, row.id)
      continue
    }
    const released = posts.length ? null : (row.released_at ?? now)
    const publishedAt = published ? (row.published_at ?? now) : null
    if (released !== row.released_at || publishedAt !== row.published_at)
      await env.DB.prepare('UPDATE social_media SET released_at = ?, published_at = ? WHERE id = ?')
        .bind(released, publishedAt, row.id)
        .run()
  }
}
