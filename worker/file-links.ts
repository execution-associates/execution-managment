import { sendStoredFile, viewable } from './files'
import { digest, HttpError, json, newToken, readJsonObject } from './http'
import { canAccess, readWorkspace, type AuthContext, type Env } from './platform'

// Public links to single Drive files. Whoever holds the address can open the file without signing in
// until the link expires, its owner turns it off, or the owner or the file leaves the workspace.
export const fileLinkPath = /^\/share\/([\w-]{43})(\/file)?$/
const day = 86400_000
const lifetimes = [7, 30, 90]
const owned = 'id=? AND owner_id=? AND drive_shared IS NOT NULL'

type LinkRow = { created_at: number; expires_at: number | null }
type LinkedFile = {
  id: string
  owner_id: string
  name: string
  media_type: string
  size: number
  blob_id: string | null
}

export async function fileLinkRoute(request: Request, env: Env, auth: AuthContext, id: string) {
  const { member } = auth
  // Only the owner may see, create or end a link. Mail originals and receipts have no Drive visibility.
  const file =
    canAccess(member, 'Files') &&
    (await env.DB.prepare('SELECT id FROM workspace_files WHERE ' + owned)
      .bind(id, member.id)
      .first())
  if (!file) throw new HttpError(404, 'File not found.')
  const now = Date.now()
  if (request.method === 'GET') {
    const row = await env.DB.prepare(
      'SELECT created_at,expires_at FROM file_links WHERE file_id=? AND (expires_at IS NULL OR expires_at>?)',
    )
      .bind(id, now)
      .first<LinkRow>()
    return json({ link: row && { createdAt: row.created_at, expiresAt: row.expires_at } })
  }
  if (request.method === 'DELETE') {
    await env.DB.prepare('DELETE FROM file_links WHERE file_id=?').bind(id).run()
    return json({ link: null })
  }
  if (request.method !== 'POST') throw new HttpError(405, 'Use GET, POST or DELETE.')
  const { days } = await readJsonObject(request)
  if (days !== null && !lifetimes.includes(days as number))
    throw new HttpError(400, 'Choose 7, 30 or 90 days, or no expiry.')
  const token = newToken()
  const expiresAt = days === null ? null : now + (days as number) * day
  // A new link replaces the old one, which stops working at once.
  const saved = await env.DB.prepare(
    `INSERT INTO file_links(file_id,token_hash,created_at,expires_at)
     SELECT id,?,?,? FROM workspace_files WHERE ${owned}
     ON CONFLICT(file_id) DO UPDATE SET token_hash=excluded.token_hash,
       created_at=excluded.created_at, expires_at=excluded.expires_at`,
  )
    .bind(await digest(token), now, expiresAt, id, member.id)
    .run()
  if (!saved.meta.changes) throw new HttpError(404, 'File not found.')
  return json(
    {
      link: { createdAt: now, expiresAt },
      url: new URL('/share/' + token, env.PUBLIC_URL || request.url).href,
    },
    201,
  )
}

// Checked again on every request, video ranges included. Never says why a link does not work.
async function linkedFile(env: Env, token: string) {
  const file = await env.DB.prepare(
    `SELECT f.id,f.owner_id,f.name,f.media_type,f.size,f.blob_id
     FROM file_links l JOIN workspace_files f ON f.id=l.file_id
     WHERE l.token_hash=? AND (l.expires_at IS NULL OR l.expires_at>?) AND f.drive_shared IS NOT NULL`,
  )
    .bind(await digest(token), Date.now())
    .first<LinkedFile>()
  if (!file) return null
  const owner = (await readWorkspace(env))?.workspace.members.find((m) => m.id === file.owner_id)
  return owner?.active && canAccess(owner, 'Files') ? file : null
}

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';')

function sizeLabel(bytes: number) {
  const units = ['B', 'KB', 'MB', 'GB']
  let unit = 0
  while (bytes >= 1024 && unit < 3) {
    bytes /= 1024
    unit++
  }
  return (unit && bytes < 10 ? bytes.toFixed(1) : Math.round(bytes)) + ' ' + units[unit]
}

const style = `:root{color-scheme:light dark;--page:#f7f5f8;--ink:#1b0a2c;--muted:#6a6072;--button:#1b0a2c;--on:#fff}
@media(prefers-color-scheme:dark){:root{--page:#130a1c;--ink:#f3eef7;--muted:#b0a5ba;--button:#f3eef7;--on:#1b0a2c}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px 16px;background:var(--page);color:var(--ink);font:16px/1.5 system-ui,sans-serif}
main{width:min(1100px,100%)}video,img{display:block;width:100%;max-height:76vh;border-radius:12px;background:#000;object-fit:contain}img{background:none}audio{width:100%}
.bar{display:flex;flex-wrap:wrap;align-items:center;gap:12px 20px;margin-top:18px}.name{flex:1 1 240px;min-width:0}
h1{margin:0;font-size:1.15rem;line-height:1.35;overflow-wrap:anywhere}p{margin:2px 0 0;color:var(--muted);font-size:.9rem}
a{padding:11px 20px;border-radius:999px;background:var(--button);color:var(--on);font-weight:600;text-decoration:none}a:focus-visible{outline:3px solid #9a6bd0;outline-offset:3px}`

function page(title: string, body: string, status: number, head: boolean) {
  return new Response(
    head
      ? null
      : `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${escape(title)}</title><style>${style}</style></head><body><main>${body}</main></body></html>`,
    {
      status,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'private, no-store',
        'Content-Security-Policy':
          "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; media-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'X-Robots-Tag': 'noindex, nofollow',
      },
    },
  )
}

export async function serveFileLink(request: Request, env: Env, token: string, content: boolean) {
  const head = request.method === 'HEAD'
  const file = (head || request.method === 'GET') && (await linkedFile(env, token))
  if (!file)
    return page(
      'Link unavailable',
      '<h1>This link is no longer available</h1><p>It may have expired or been turned off. Ask the person who sent it for a new one.</p>',
      404,
      head,
    )
  if (content)
    return sendStoredFile(request, env, file, file.blob_id ?? file.id, {
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow',
    })
  const source = '/share/' + token + '/file'
  const name = escape(file.name)
  const kind = viewable(file.media_type) ? file.media_type.split('/')[0] : ''
  const preview =
    kind === 'video'
      ? `<video controls playsinline preload="metadata" src="${source}" aria-label="${name}"></video>`
      : kind === 'audio'
        ? `<audio controls preload="metadata" src="${source}" aria-label="${name}"></audio>`
        : kind === 'image'
          ? `<img src="${source}" alt="${name}">`
          : ''
  return page(
    file.name,
    `${preview}<div class="bar"><div class="name"><h1>${name}</h1><p>${sizeLabel(file.size)}</p></div><a href="${source}?download=1">Download</a></div>`,
    200,
    head,
  )
}
