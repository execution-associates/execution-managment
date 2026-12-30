import {
  bundleEditorApi,
  editsLimit,
  noEdits,
  type BundleDocument,
  type BundleEdits,
  type BundlePage,
  type BundleState,
} from '../src/bundle-editor-model'
import { requireAdmin } from './auth'
import {
  applyEdits,
  pageEdits,
  pageNotices,
  parsePage,
  previewPage,
  rewriteCss,
  type AssetUrl,
} from './bundle-editor-html'
import {
  HttpError,
  isWebsiteOrigin,
  json,
  readBoundedStream,
  readJsonObject,
  requireSameOrigin,
} from './http'
import type { AuthContext, Env } from './platform'
import { assetResponse, contentType, readAsset } from './site-releases'

// The page, its published copy and both edit lists share one database row, which D1 caps at 2 MB.
const pageLimit = 1_000_000
const publishedLimit = 1_400_000
const cssLimit = 3_000_000
const htmlFile = /\.html?$/i
const previewFile =
  /\.(?:css|png|jpe?g|gif|webp|avif|ico|svg|woff2?|ttf|otf|eot|mp4|m4v|webm|mov|mp3|wav|ogg|m4a|vtt)$/i

type Row = {
  release: string
  object_id: string
  size: number
  revision: number | null
  draft: string | null
  published: string | null
  updated_at: string | null
}

const enabled = (env: Env) => env.WEBSITE_BUNDLES === 'true' && Boolean(env.WEBSITE_ORIGIN)

function publicUrl(env: Env, path: string) {
  const route = path.endsWith('/index.html') ? path.slice(0, -10) : path
  return new URL(env.WEBSITE_ORIGIN!).origin + route.split('/').map(encodeURIComponent).join('/')
}

async function pages(env: Env): Promise<BundlePage[]> {
  if (!enabled(env)) return []
  const { results } = await env.DB.prepare(
    `SELECT a.path,e.published IS NOT NULL AS edited,e.draft IS NOT NULL AS draft
    FROM site_channels c JOIN site_releases r ON r.id=c.active AND r.sealed=1
    JOIN site_assets a ON a.release_id=r.id LEFT JOIN bundle_edits e ON e.release_id=a.release_id AND e.path=a.path
    WHERE c.id=1 AND (a.path LIKE '%.html' OR a.path LIKE '%.htm') ORDER BY a.path`,
  ).all<{ path: string; edited: number; draft: number }>()
  return results
    .map(({ path, edited, draft }) => ({
      path,
      url: publicUrl(env, path),
      edited: Boolean(edited),
      draft: Boolean(draft),
    }))
    .sort((a, b) => Number(b.path === '/index.html') - Number(a.path === '/index.html'))
}

async function activePage(env: Env, path: string) {
  if (!enabled(env) || !htmlFile.test(path) || path.length > 1024)
    throw new HttpError(404, 'Choose a page from the live website release.')
  const row = await env.DB.prepare(
    `SELECT a.release_id AS release,a.object_id,a.size,e.revision,e.draft,e.published,e.updated_at
    FROM site_channels c JOIN site_releases r ON r.id=c.active AND r.sealed=1
    JOIN site_assets a ON a.release_id=r.id LEFT JOIN bundle_edits e ON e.release_id=a.release_id AND e.path=a.path
    WHERE c.id=1 AND a.path=?`,
  )
    .bind(path)
    .first<Row>()
  if (!row) throw new HttpError(404, 'This page is not in the live website release. Return to the page list.')
  return row
}

async function readPage(env: Env, row: Row) {
  if (row.size > pageLimit)
    throw new HttpError(
      413,
      'Visual editing supports pages up to 1 MB. Change this page in the website source.',
    )
  const body = await readAsset(env, row.release, row.object_id)
  if (!body) throw new HttpError(503, 'This website asset is unavailable.')
  const bytes = await readBoundedStream(body as ReadableStream<Uint8Array>, pageLimit)
  try {
    return parsePage(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new HttpError(422, 'This page could not be read. Visual editing needs UTF-8 HTML.')
  }
}

function checked<T>(work: () => T) {
  try {
    return work()
  } catch (error) {
    if (error instanceof TypeError) throw new HttpError(400, error.message)
    throw error
  }
}

const stored = (row: Pick<Row, 'draft' | 'published'>): BundleEdits =>
  JSON.parse(row.draft ?? row.published ?? 'null') ?? noEdits()

const state = (row: Row): BundleState => ({
  release: row.release,
  revision: row.revision ?? 0,
  edits: stored(row),
  edited: row.published !== null,
  draft: row.draft !== null,
  updatedAt: row.updated_at,
})

function assetUrls(env: Env, release: string): AssetUrl {
  return (value, base) => {
    const raw = value.trim()
    if (/^data:(?:image|font|application\/(?:x-)?font)/i.test(raw)) return raw
    if (!raw || raw.startsWith('#')) return null
    const url = URL.parse(raw, base)
    if (!url || url.username || url.password) return null
    if (url.origin === 'https://fonts.googleapis.com') return url.href
    if (!isWebsiteOrigin(env, url.origin)) return null
    try {
      const file = decodeURIComponent(url.pathname)
      if (!previewFile.test(file)) return null
      return `${bundleEditorApi}?release=${release}&file=${encodeURIComponent(file)}${url.hash}`
    } catch {
      return null
    }
  }
}

/** Styles, images, fonts and media only. Bundle HTML and scripts must never run on the CRM origin. */
async function previewAsset(request: Request, env: Env, release: string, file: string) {
  if (!enabled(env) || !previewFile.test(file))
    throw new HttpError(404, 'This file is not part of the preview.')
  const asset = await env.DB.prepare(
    `SELECT a.object_id,a.size FROM site_channels c JOIN site_releases r ON r.id=c.active AND r.sealed=1
    JOIN site_assets a ON a.release_id=r.id WHERE c.id=1 AND c.active=? AND a.path=?`,
  )
    .bind(release, file)
    .first<{ object_id: string; size: number }>()
  if (!asset) throw new HttpError(404, 'This file is not in the live website release.')
  const headers = new Headers({
    'Content-Type': contentType(file),
    'Cache-Control': 'private, max-age=300',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
  })
  if (/\.css$/i.test(file) && asset.size <= cssLimit) {
    const body = await readAsset(env, release, asset.object_id)
    if (!body) throw new HttpError(503, 'This website asset is unavailable.')
    const css = new TextDecoder().decode(
      await readBoundedStream(body as ReadableStream<Uint8Array>, cssLimit),
    )
    const base = new URL(env.WEBSITE_ORIGIN!).origin + file.split('/').map(encodeURIComponent).join('/')
    return new Response(rewriteCss(css, base, assetUrls(env, release)), { headers })
  }
  return assetResponse(request, headers, asset.object_id, asset.size, (range) =>
    readAsset(env, release, asset.object_id, range),
  )
}

async function change(request: Request, env: Env, auth: AuthContext) {
  const { action, path, release, revision, edits } = await readJsonObject(request, 2 * editsLimit)
  if (
    typeof path !== 'string' ||
    typeof release !== 'string' ||
    typeof revision !== 'number' ||
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    typeof action !== 'string' ||
    !['save', 'publish', 'discard', 'reset'].includes(action)
  )
    throw new HttpError(400, 'Supply a page, its release and revision, and a supported action.')
  const row = await activePage(env, path)
  if (row.release !== release)
    throw new HttpError(409, 'A different website release is live now. Reload the page before editing.')
  if ((row.revision ?? 0) !== revision)
    throw new HttpError(409, 'Someone else changed this page. Review the latest version before saving.')

  const now = new Date().toISOString()
  const values: Record<string, string | null> = { updated_by: auth.member.id, updated_at: now }
  if (action === 'save') {
    const page = await readPage(env, row)
    const next = checked(() => {
      const result = pageEdits(page, edits)
      // Prove that this draft can be published before accepting it.
      applyEdits(page, result)
      return JSON.stringify(result)
    })
    if (next.length > editsLimit) throw new HttpError(413, 'This page has too many edits to save together.')
    values.draft = next === (row.published ?? JSON.stringify(noEdits())) ? null : next
  } else if (action === 'publish') {
    if (!row.draft) throw new HttpError(409, 'Save a draft before publishing.')
    const page = await readPage(env, row)
    const result = checked(() => {
      const next = pageEdits(page, JSON.parse(row.draft!))
      return { edits: JSON.stringify(next), html: applyEdits(page, next) }
    })
    if (new TextEncoder().encode(result.html).length > publishedLimit)
      throw new HttpError(413, 'The edited page is too large to publish.')
    const original = result.edits === JSON.stringify(noEdits())
    values.draft = null
    values.published = original ? null : result.edits
    values.html = original ? null : result.html
    values.etag = original ? null : crypto.randomUUID()
  } else if (action === 'discard') values.draft = null
  else values.draft = values.published = values.html = values.etag = null

  // The release, revision and session are checked again inside the single write.
  const guard = `EXISTS(SELECT 1 FROM site_channels WHERE id=1 AND active=?)
    AND EXISTS(SELECT 1 FROM member_sessions WHERE token_hash=? AND revoked_at IS NULL AND expires_at>?)`
  const guards = [release, auth.sessionHash, now]
  const columns = Object.keys(values)
  const statement = revision
    ? env.DB.prepare(
        `UPDATE bundle_edits SET revision=revision+1,${columns.map((name) => name + '=?').join(',')}
        WHERE release_id=? AND path=? AND revision=? AND ${guard}`,
      ).bind(...Object.values(values), release, path, revision, ...guards)
    : env.DB.prepare(
        `INSERT INTO bundle_edits(release_id,path,revision,${columns.join(',')})
        SELECT release_id,path,1,${columns.map(() => '?').join(',')} FROM site_assets
        WHERE release_id=? AND path=? AND ${guard} ON CONFLICT(release_id,path) DO NOTHING`,
      ).bind(...Object.values(values), release, path, ...guards)
  const result = await statement.run()
  if (!result.meta.changes)
    throw new HttpError(409, 'The page or live release changed while saving. Review the latest version.')
  return json(
    state({
      ...row,
      revision: revision + 1,
      draft: values.draft ?? null,
      published: values.published === undefined ? row.published : values.published,
      updated_at: now,
    }),
  )
}

export async function bundleEditorRoute(request: Request, env: Env, auth: AuthContext) {
  requireAdmin(auth)
  requireSameOrigin(request)
  if (request.method === 'POST') return change(request, env, auth)
  if (request.method !== 'GET') throw new HttpError(405, 'Use GET or POST.')
  const { searchParams } = new URL(request.url)
  const file = searchParams.get('file')
  if (file !== null) return previewAsset(request, env, searchParams.get('release') ?? '', file)
  const path = searchParams.get('path')
  if (path === null) return json({ pages: await pages(env) })
  const row = await activePage(env, path)
  const page = await readPage(env, row)
  const notices = pageNotices(page)
  const current = state(row)
  try {
    current.edits = pageEdits(page, current.edits)
  } catch {
    current.edits = noEdits()
    notices.push('Saved edits no longer match this page. Restore the original page, then edit it again.')
  }
  const base = new URL(env.WEBSITE_ORIGIN!).origin + path.split('/').map(encodeURIComponent).join('/')
  const result: BundleDocument = {
    ...current,
    path,
    url: publicUrl(env, path),
    notices,
    html: previewPage(page, base, assetUrls(env, row.release)),
  }
  return json(result)
}
