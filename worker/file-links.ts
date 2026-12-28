import { decryptCredential, encryptCredential } from './credentials'
import { sendStoredFile, viewable } from './files'
import { digest, equalDigest, HttpError, json, newToken, readJsonObject } from './http'
import { canAccess, readWorkspace, type AuthContext, type Env } from './platform'

// Public links to single Drive files. Whoever holds the address can open the file without signing in
// until the link expires, its owner turns it off, or the owner or the file leaves the workspace.
export const fileLinkPath = /^\/share\/([\w-]{43})(\/file)?$/
const day = 86400_000
const lifetimes = [7, 30, 90]
const owned = 'id=? AND owner_id=? AND drive_shared IS NOT NULL'

const active = '(expires_at IS NULL OR expires_at>?)'
// Ownership and team access must still be what this request was authorized against when it writes.
const unchanged = 'EXISTS(SELECT 1 FROM workspace_state WHERE id=1 AND revision=?)'

type LinkRow = {
  token_hash: string
  created_at: number
  expires_at: number | null
  iv: string | null
  ciphertext: string | null
}
type LinkedFile = {
  id: string
  owner_id: string
  name: string
  media_type: string
  size: number
  blob_id: string | null
}

const changed = () =>
  new HttpError(409, 'This link or file access changed. Reload and check the current link.')
const secretName = (id: string, tokenHash: string) => 'file-link:' + id + ':' + tokenHash

// Identifies one link for compare and swap. Reveals neither the address nor the stored digest.
const versionOf = (id: string, tokenHash: string) =>
  digest(JSON.stringify(['file-link-version', id, tokenHash]))

const describe = async (id: string, row: Pick<LinkRow, 'token_hash' | 'created_at' | 'expires_at'>) => ({
  createdAt: row.created_at,
  expiresAt: row.expires_at,
  version: await versionOf(id, row.token_hash),
})

const activeLink = (env: Env, id: string) =>
  env.DB.prepare(
    'SELECT token_hash,created_at,expires_at,iv,ciphertext FROM file_links WHERE file_id=? AND ' + active,
  )
    .bind(id, Date.now())
    .first<LinkRow>()

// Older links have no saved address, and a changed CREDENTIALS_KEY makes one unreadable. The owner can
// still see, restore, replace or end such a link, so neither case is an error.
async function savedToken(env: Env, id: string, row: LinkRow) {
  if (!row.iv || !row.ciphertext) return null
  try {
    const token = await decryptCredential(env, {
      name: secretName(id, row.token_hash),
      iv: row.iv,
      ciphertext: row.ciphertext,
    })
    return equalDigest(await digest(token), row.token_hash) ? token : null
  } catch {
    return null
  }
}

export async function fileLinkRoute(request: Request, env: Env, auth: AuthContext, id: string) {
  const { member, state } = auth
  // Only the owner may see, create or end a link. Mail originals and receipts have no Drive visibility.
  const file =
    canAccess(member, 'Files') &&
    (await env.DB.prepare('SELECT id FROM workspace_files WHERE ' + owned)
      .bind(id, member.id)
      .first())
  if (!file) throw new HttpError(404, 'File not found.')
  const base = env.PUBLIC_URL || request.url
  const address = (token: string) => new URL('/share/' + token, base).href

  if (request.method === 'GET') {
    const row = await activeLink(env, id)
    if (!row) return json({ link: null })
    const token = await savedToken(env, id, row)
    return json({ link: await describe(id, row), ...(token && { url: address(token) }) })
  }

  if (request.method === 'DELETE') {
    const version = new URL(request.url).searchParams.get('version')
    if (version === null) {
      await env.DB.prepare('DELETE FROM file_links WHERE file_id=?').bind(id).run()
      return json({ link: null })
    }
    const row = await activeLink(env, id)
    if (row) {
      if ((await versionOf(id, row.token_hash)) !== version) throw changed()
      await env.DB.prepare('DELETE FROM file_links WHERE file_id=? AND token_hash=?')
        .bind(id, row.token_hash)
        .run()
      // Never report a link as off when another tab replaced it in the meantime.
      if (await activeLink(env, id)) throw changed()
    }
    return json({ link: null })
  }

  if (request.method !== 'POST') throw new HttpError(405, 'Use GET, POST or DELETE.')
  const body = await readJsonObject(request)
  const { days, version, restoreUrl } = body
  const restoring = 'restoreUrl' in body
  if (restoring && 'days' in body)
    throw new HttpError(400, 'Restore a link or choose a new expiry, not both.')
  if (!restoring && days !== null && !lifetimes.includes(days as number))
    throw new HttpError(400, 'Choose 7, 30 or 90 days, or no expiry.')
  if ((restoring || 'version' in body) && (typeof version !== 'string' || !version))
    throw new HttpError(400, 'Reload the link and try again.')

  const current = await activeLink(env, id)
  if (version ? !current || (await versionOf(id, current.token_hash)) !== version : current) throw changed()

  if (restoring) {
    const url = typeof restoreUrl === 'string' && restoreUrl.length <= 2048 ? URL.parse(restoreUrl) : null
    const token = url?.origin === new URL(base).origin && url.pathname.match(fileLinkPath)?.[1]
    if (!token || !equalDigest(await digest(token), current!.token_hash))
      throw new HttpError(400, 'That address does not match the current public link for this file.')
    const sealed = await encryptCredential(env, secretName(id, current!.token_hash), token)
    // Saves the address only. The link, its digest and its expiry stay as they are.
    const saved = await env.DB.prepare(
      `UPDATE file_links SET iv=?, ciphertext=? WHERE file_id=? AND token_hash=? AND ${active}
       AND EXISTS(SELECT 1 FROM workspace_files WHERE ${owned}) AND ${unchanged}`,
    )
      .bind(sealed.iv, sealed.ciphertext, id, current!.token_hash, Date.now(), id, member.id, state.revision)
      .run()
    if (!saved.meta.changes) throw changed()
    return json({ link: await describe(id, current!), url: address(token) })
  }

  const token = newToken()
  const tokenHash = await digest(token)
  // Encrypt first. Without a usable CREDENTIALS_KEY this throws and any existing link is left alone.
  const { iv, ciphertext } = await encryptCredential(env, secretName(id, tokenHash), token)
  const now = Date.now()
  const expiresAt = days === null ? null : now + (days as number) * day
  const saved = current
    ? // The old address stops working at once.
      await env.DB.prepare(
        `UPDATE file_links SET token_hash=?, created_at=?, expires_at=?, iv=?, ciphertext=?
         WHERE file_id=? AND token_hash=? AND ${active}
         AND EXISTS(SELECT 1 FROM workspace_files WHERE ${owned}) AND ${unchanged}`,
      )
        .bind(
          tokenHash,
          now,
          expiresAt,
          iv,
          ciphertext,
          id,
          current.token_hash,
          now,
          id,
          member.id,
          state.revision,
        )
        .run()
    : // Only an expired link may be overwritten here. One made by another tab in the meantime wins.
      await env.DB.prepare(
        `INSERT INTO file_links(file_id,token_hash,created_at,expires_at,iv,ciphertext)
         SELECT id,?,?,?,?,? FROM workspace_files WHERE ${owned} AND ${unchanged}
         ON CONFLICT(file_id) DO UPDATE SET token_hash=excluded.token_hash,
           created_at=excluded.created_at, expires_at=excluded.expires_at,
           iv=excluded.iv, ciphertext=excluded.ciphertext
         WHERE file_links.expires_at<=?`,
      )
        .bind(tokenHash, now, expiresAt, iv, ciphertext, id, member.id, state.revision, now)
        .run()
  if (!saved.meta.changes) throw changed()
  return json(
    {
      link: await describe(id, { token_hash: tokenHash, created_at: now, expires_at: expiresAt }),
      url: address(token),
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
