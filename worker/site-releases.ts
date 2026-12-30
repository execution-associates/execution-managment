import { HttpError, json, matchesSecret, readJsonObject, requireSameOrigin } from './http'
import { fileRange } from './files'
import type { Env } from './platform'

const api = '/api/website/releases'
const idPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const types: Record<string, string> = {
  html: 'text/html',
  htm: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  mjs: 'text/javascript',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  vtt: 'text/vtt',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  eot: 'application/vnd.ms-fontobject',
  xml: 'application/xml',
  txt: 'text/plain',
  json: 'application/json',
  webmanifest: 'application/manifest+json',
  pdf: 'application/pdf',
  csv: 'text/csv',
  ics: 'text/calendar',
  wasm: 'application/wasm',
  zip: 'application/zip',
}
export function contentType(path: string) {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
  const mime = Object.hasOwn(types, ext) ? types[ext] : 'application/octet-stream'
  return mime + (mime.startsWith('text/') ? '; charset=utf-8' : '')
}
function reserved(path: string) {
  return /^\/(api|mcp|site|landing|social-media|support|agent)(\/|$)/i.test(path)
}
function allowed(path: string) {
  return (
    path.startsWith('/') &&
    path.length <= 1024 &&
    !/[\\\x00-\x1f\x7f?#%]/.test(path) &&
    !reserved(path) &&
    path !== '/_redirects' &&
    path !== '/_headers' &&
    path
      .slice(1)
      .split('/')
      .every((part) => part && !part.startsWith('.') && part.trim() === part)
  )
}
type Rule = { from: string; to: string; status: number }
export function parseRedirects(s: string) {
  const rules: Rule[] = []
  for (const line of s.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue
    const [from, to, status = '302', extra] = line.trim().split(/\s+/)
    const splat = from.endsWith('/*')
    if (
      !to ||
      extra ||
      !/^\/(?!\/)[^?#*\\]*(?:\*)?$/.test(from) ||
      (from.includes('*') && !splat) ||
      reserved(from) ||
      (!splat && to.includes(':splat')) ||
      !['301', '302', '303', '307', '308'].includes(status) ||
      (!/^\/(?!\/)/.test(to) && !/^https:\/\/[\w.-]+\.[a-z]{2,}(?:\/|$)/i.test(to)) ||
      /[\\\x00-\x1f]/.test(to) ||
      rules.length >= 200
    )
      throw new HttpError(
        400,
        'Use up to 200 local or HTTPS redirects with exact paths or a final /* and :splat.',
      )
    rules.push({ from, to, status: Number(status) })
  }
  return rules
}
export const objectKey = (release: string, object: string) => 'website/releases/' + release + '/' + object
async function upload(request: Request, env: Env, url: URL, id: string) {
  const path = url.searchParams.get('path') ?? ''
  if (!allowed(path)) throw new HttpError(400, 'Use a public file path outside reserved CRM routes.')
  const length = request.headers.get('content-length')
  const size = Number(length)
  if (
    length === null ||
    !Number.isSafeInteger(size) ||
    size < 0 ||
    size > 95 * 1024 ** 2 ||
    (!request.body && size)
  )
    throw new HttpError(413, 'Supply Content-Length and at most 95 MiB per file.')
  const release = await env.DB.prepare('SELECT id FROM site_releases WHERE id=? AND sealed=0')
    .bind(id)
    .first()
  if (!release) throw new HttpError(409, 'Release is missing or already sealed.')
  const object = crypto.randomUUID()
  const key = objectKey(id, object)
  await env.FILES.put(key, request.body ?? new Uint8Array())
  const info = await env.FILES.head(key)
  if (info?.size !== size) {
    await env.FILES.delete(key)
    throw new HttpError(400, 'Incomplete upload.')
  }
  const inserted = await env.DB.prepare(
    `INSERT INTO site_assets(release_id,path,object_id,size)
    SELECT id,?,?,? FROM site_releases WHERE id=? AND sealed=0
    AND (SELECT count(*) FROM site_assets WHERE release_id=?)<expected
    ON CONFLICT(release_id,path) DO NOTHING`,
  )
    .bind(path, object, size, id, id)
    .run()
  if (!inserted.meta.changes) {
    await env.FILES.delete(key)
    throw new HttpError(409, 'Path already exists or release is complete.')
  }
  return json({ path, size }, 201)
}
export async function releaseApi(request: Request, env: Env) {
  requireSameOrigin(request)
  const url = new URL(request.url)
  if (
    env.WEBSITE_BUNDLES !== 'true' ||
    !env.WEBSITE_ORIGIN ||
    !env.PUBLIC_URL ||
    url.origin !== new URL(env.PUBLIC_URL).origin ||
    (env.WEBSITE_PUBLISH_TOKEN?.length ?? 0) < 32
  )
    throw new HttpError(404, 'Website publishing is disabled.')
  const token = request.headers.get('Authorization')?.match(/^Bearer (\S+)$/)?.[1] ?? ''
  if (!token || !(await matchesSecret(token, env.WEBSITE_PUBLISH_TOKEN)))
    throw new HttpError(403, 'A website publishing token is required.')
  if (url.pathname !== api) {
    const id = url.pathname.slice(api.length + 1)
    if (request.method !== 'PUT' || !idPattern.test(id)) throw new HttpError(404, 'No upload endpoint here.')
    return upload(request, env, url, id)
  }
  if (request.method === 'GET') {
    const pointers = await env.DB.prepare('SELECT active,preview FROM site_channels WHERE id=1').first()
    const list = await env.DB.prepare(
      'SELECT id,created,expected,sealed FROM site_releases ORDER BY created DESC LIMIT 30',
    ).all()
    return json({ ...pointers, releases: list.results })
  }
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST.')
  const { action, id, count, redirects, expected } = await readJsonObject(request, 65536)
  if (action === 'begin') {
    if (
      typeof count !== 'number' ||
      !Number.isInteger(count) ||
      count < 1 ||
      count > 20000 ||
      (redirects !== undefined && typeof redirects !== 'string')
    )
      throw new HttpError(400, 'Supply the number of assets from 1 to 20,000.')
    const rules = parseRedirects(redirects ?? '')
    const release = crypto.randomUUID()
    await env.DB.prepare('INSERT INTO site_releases(id,created,expected,redirects) VALUES(?,?,?,?)')
      .bind(release, new Date().toISOString(), count, JSON.stringify(rules))
      .run()
    return json({ id: release }, 201)
  }
  if (id !== null && (typeof id !== 'string' || !idPattern.test(id)))
    throw new HttpError(400, 'Choose a release.')
  if (action === 'seal' && id) {
    const result = await env.DB.prepare(
      `UPDATE site_releases SET sealed=1 WHERE id=?
      AND expected=(SELECT count(*) FROM site_assets WHERE release_id=?)
      AND EXISTS(SELECT 1 FROM site_assets WHERE release_id=? AND path='/index.html')`,
    )
      .bind(id, id, id)
      .run()
    if (!result.meta.changes)
      throw new HttpError(409, 'Upload the complete bundle including index.html before sealing.')
    return json({ id, sealed: true })
  }
  if (action !== 'activate' && action !== 'preview')
    throw new HttpError(400, 'Unknown website release action.')
  if (action === 'preview' && !env.WEBSITE_PREVIEW_ORIGIN)
    throw new HttpError(409, 'Configure a dedicated preview origin first.')
  if (expected !== null && (typeof expected !== 'string' || !idPattern.test(expected)))
    throw new HttpError(400, 'Specify the expected current release or null.')
  const column = action === 'activate' ? 'active' : 'preview'
  const result = await env.DB.prepare(
    `UPDATE site_channels SET ${column}=? WHERE id=1 AND ${column} IS ?
    AND (? IS NULL OR EXISTS(SELECT 1 FROM site_releases WHERE id=? AND sealed=1))`,
  )
    .bind(id, expected, id, id)
    .run()
  if (!result.meta.changes)
    throw new HttpError(409, 'Release unavailable or active selection changed. Check status.')
  return json({ [column]: id, previous: expected })
}

// Operator configuration only. Read a public HTML page at the same path on
// an explicitly configured origin. Never forward credentials, headers or queries.
async function dynamicPage(env: Env, path: string, method: string) {
  if (!env.WEBSITE_PAGE_ORIGINS || !/^\/[a-zA-Z0-9_/-]+$/.test(path)) return null
  const routes = JSON.parse(env.WEBSITE_PAGE_ORIGINS)
  if (!routes || Array.isArray(routes) || typeof routes !== 'object')
    throw new HttpError(503, 'Invalid page origins.')
  const prefix = Object.keys(routes)
    .filter((p) => /^\/[\w-]+(?:\/[\w-]+)*$/.test(p) && (path === p || path.startsWith(p + '/')))
    .sort((a, b) => b.length - a.length)[0]
  if (!prefix) return null
  try {
    const target = new URL(routes[prefix])
    if (
      !env.readPublicPage ||
      target.href !== target.origin + '/' ||
      target.protocol !== 'https:' ||
      target.port ||
      !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(target.hostname) ||
      [env.PUBLIC_URL, env.WEBSITE_ORIGIN, env.WEBSITE_PREVIEW_ORIGIN].some(
        (value) => value && new URL(value).origin === target.origin,
      )
    )
      throw Error()
    target.pathname = path
    const result = await env.readPublicPage(target, AbortSignal.timeout(8000))
    if (result.status !== 200 || !/^text\/html(?:;|$)/i.test(result.headers.get('content-type') ?? '')) {
      await result.body?.cancel()
      if (result.status === 404) return null
      throw Error()
    }
    if (method === 'HEAD') await result.body?.cancel()
    return new Response(method === 'HEAD' ? null : result.body, {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': policy,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'same-origin',
      },
    })
  } catch {
    throw new HttpError(502, 'Website page source unavailable.')
  }
}

function redirect(url: URL, target: string, status: number, preview: boolean) {
  const next = new URL(target, url.origin)
  const external = target.startsWith('https://')
  if ((!external && next.origin !== url.origin) || next.username || next.password)
    throw new HttpError(400, 'Invalid redirect.')
  if (!external && !next.search) next.search = url.search
  if (next.href === url.href) throw new HttpError(409, 'Redirect loop.')
  return new Response(null, {
    status,
    headers: {
      Location: next.href,
      'Cache-Control': 'no-store',
      ...(preview ? { 'X-Robots-Tag': 'noindex, nofollow' } : {}),
    },
  })
}
const policy =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; worker-src 'none'"
type Asset = { path: string; size: number; object_id: string; etag: string | null; html: string | null }
type ByteRange = { offset: number; length: number }
/** Answers conditional and byte-range requests for one immutable file or published page edit. */
export async function assetResponse(
  request: Request,
  headers: Headers,
  id: string,
  size: number,
  read: (range?: ByteRange) => Promise<BodyInit | null>,
) {
  const etag = '"' + id + '"'
  headers.set('ETag', etag)
  headers.set('Accept-Ranges', 'bytes')
  if (
    request.headers
      .get('If-None-Match')
      ?.split(',')
      .some((s) => ['*', etag].includes(s.trim().replace(/^W\//, '')))
  )
    return new Response(null, { status: 304, headers })
  const match = request.headers.get('If-Range')
  const range = fileRange(match && match !== etag ? null : request.headers.get('Range'), size)
  if (range === null) {
    headers.set('Content-Range', 'bytes */' + size)
    return new Response(null, { status: 416, headers })
  }
  if (range) headers.set('Content-Range', `bytes ${range.offset}-${range.offset + range.length - 1}/${size}`)
  headers.set('Content-Length', String(range?.length ?? size))
  const status = range ? 206 : 200
  if (request.method === 'HEAD') return new Response(null, { status, headers })
  const body = await read(range)
  if (!body) throw new HttpError(503, 'This website asset is unavailable.')
  return new Response(body, { status, headers })
}
export async function readAsset(env: Env, release: string, object: string, range?: ByteRange) {
  const file = await env.FILES.get(objectKey(release, object), range ? { range } : undefined)
  return file && 'body' in file ? file.body : null
}
export async function serveRelease(request: Request, env: Env, preview = false) {
  if (env.WEBSITE_BUNDLES !== 'true' || !['GET', 'HEAD'].includes(request.method)) return null
  const url = new URL(request.url)
  let path: string
  try {
    path = decodeURIComponent(url.pathname)
  } catch {
    return null
  }
  if (
    reserved(path) ||
    path.startsWith('//') ||
    path.includes('\\') ||
    path.includes('//') ||
    /[?#%\x00-\x1f\x7f]/.test(path)
  )
    return null
  const channel = preview ? 'preview' : 'active'
  const release = await env.DB.prepare(
    `SELECT r.id,r.redirects FROM site_channels c JOIN site_releases r ON r.id=c.${channel} WHERE c.id=1 AND r.sealed=1`,
  ).first<{ id: string; redirects: string }>()
  if (!release) return null
  for (const rule of JSON.parse(release.redirects) as Rule[]) {
    const splat = rule.from.endsWith('/*'),
      prefix = splat ? rule.from.slice(0, -1) : rule.from
    if (splat ? path.startsWith(prefix) : path === prefix) {
      const suffix = path.slice(prefix.length).split('/').map(encodeURIComponent).join('/')
      return redirect(
        url,
        rule.to.replaceAll(':splat', () => suffix),
        rule.status,
        preview,
      )
    }
  }
  const directory = path.endsWith('/')
  const direct = directory ? path + 'index.html' : path
  const index = path + '/index.html'
  const html = path + '.html'
  const asset = await env.DB.prepare(
    `SELECT a.path,a.size,a.object_id,e.etag,e.html FROM site_assets a
    LEFT JOIN bundle_edits e ON e.release_id=a.release_id AND e.path=a.path
    WHERE a.release_id=? AND a.path IN (?,?,?)
    ORDER BY CASE a.path WHEN ? THEN 1 WHEN ? THEN 2 ELSE 3 END LIMIT 1`,
  )
    .bind(release.id, direct, directory ? direct : index, directory ? direct : html, direct, index)
    .first<Asset>()
  if (!asset) return preview ? null : dynamicPage(env, path, request.method)
  if (path.endsWith('/index.html')) return redirect(url, path.slice(0, -10), 308, preview)
  if (!directory && asset.path === index) return redirect(url, path + '/', 308, preview)
  const headers = new Headers({
    'Cache-Control': preview ? 'no-store' : 'public, max-age=0, must-revalidate',
    'Content-Type': contentType(asset.path),
    'Content-Security-Policy': policy,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    ...(preview ? { 'X-Robots-Tag': 'noindex, nofollow' } : {}),
  })
  // Published page edits stand in for the uploaded file. The release itself never changes.
  if (asset.etag && asset.html !== null) {
    const bytes = new TextEncoder().encode(asset.html)
    return assetResponse(request, headers, asset.etag, bytes.length, async (range) =>
      range ? bytes.slice(range.offset, range.offset + range.length) : bytes,
    )
  }
  return assetResponse(request, headers, asset.object_id, asset.size, (range) =>
    readAsset(env, release.id, asset.object_id, range),
  )
}
