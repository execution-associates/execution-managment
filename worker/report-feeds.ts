import { validateCard, type Card } from '../src/reports/spec'
import { dataTable, csv } from '../src/reports/table'
import { reportRows } from './reports'
import { requireWorkspace, type Env, type AuthContext } from './platform'
import { digest, newToken, HttpError, json, readJsonObject } from './http'

type Feed = { id: string; definition: string; owner_id: string; created_at: number; expires_at: number }
function publicInfo(row: Feed) {
  return {
    id: row.id,
    card: validateCard(JSON.parse(row.definition)),
    ownerId: row.owner_id,
    created: row.created_at,
    expires: row.expires_at,
  }
}
function requireSecure(request: Request) {
  const url = new URL(request.url)
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    throw new HttpError(400, 'Use HTTPS for reporting connections.')
}
export async function manageFeeds(request: Request, env: Env, auth: AuthContext) {
  if (auth.member.role !== 'admin') throw new HttpError(403, 'Administrator access required.')
  requireSecure(request)
  const now = Date.now()
  if (request.method === 'GET') {
    const list = await env.DB.prepare(
      'SELECT id,owner_id,created_at,expires_at,definition FROM report_feeds WHERE expires_at>? ORDER BY created_at DESC',
    )
      .bind(now)
      .all<Feed>()
    return json({ feeds: list.results.map(publicInfo) })
  }
  if (request.method !== 'POST') throw new HttpError(405, 'Use GET or POST.')
  const input = await readJsonObject(request, 4096)
  if (input.action === 'revoke' && typeof input.id === 'string') {
    await env.DB.prepare('DELETE FROM report_feeds WHERE id=?').bind(input.id).run()
    return json({ ok: true })
  }
  if (input.action !== 'create' || typeof input.days !== 'number' || ![7, 30, 90].includes(input.days))
    throw new HttpError(400, 'Choose 7, 30 or 90 days.')
  let card: Card
  try {
    card = validateCard(input.card)
  } catch {
    throw new HttpError(400, 'Review the chart before sharing.')
  }
  const token = newToken()
  const row: Feed = {
    id: crypto.randomUUID(),
    owner_id: auth.member.id,
    definition: JSON.stringify(card),
    created_at: now,
    expires_at: now + input.days * 86400000,
  }
  const [, result] = await env.DB.batch([
    env.DB.prepare('DELETE FROM report_feeds WHERE expires_at<=?').bind(now),
    env.DB.prepare(
      'INSERT INTO report_feeds(id,owner_id,token_hash,definition,created_at,expires_at) SELECT ?,?,?,?,?,? WHERE (SELECT count(*) FROM report_feeds)<50',
    ).bind(row.id, row.owner_id, await digest(token), row.definition, now, row.expires_at),
  ])
  if (!result.meta.changes)
    throw new HttpError(409, 'Revoke an unused connection first. There can be 50 active connections.')
  return json({ feed: publicInfo(row), token })
}

export async function serveFeed(request: Request, env: Env, id: string, format: string) {
  requireSecure(request)
  if (!['GET', 'HEAD'].includes(request.method)) throw new HttpError(405, 'Read-only connection.')
  if (new URL(request.url).search)
    throw new HttpError(400, 'Use the exact feed URL. Credentials belong in the authorization header.')
  const denied = () =>
    json({ error: 'Use a current reporting credential.' }, 401, {
      'WWW-Authenticate': 'Basic realm="CRM reports"',
    })
  const header = request.headers.get('Authorization') ?? ''
  let token = header.match(/^Bearer ([\w-]{43})$/i)?.[1]
  if (!token && /^Basic [A-Za-z0-9+/=]{1,100}$/i.test(header)) {
    try {
      token = atob(header.slice(6)).match(/^report:([\w-]{43})$/)?.[1]
    } catch {
      return denied()
    }
  }
  if (!token) return denied()
  const row = await env.DB.prepare(
    'SELECT id,owner_id,created_at,expires_at,definition FROM report_feeds WHERE id=? AND token_hash=? AND expires_at>?',
  )
    .bind(id, await digest(token), Date.now())
    .first<Feed>()
  if (!row) return denied()
  const state = await requireWorkspace(env)
  if (!state.workspace.members.some((m) => m.active && m.role === 'admin' && m.id === row.owner_id))
    return denied()
  const card = publicInfo(row).card
  const headers = {
    'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'X-CRM-Revision': String(state.revision),
  }
  if (request.method === 'HEAD') return new Response(null, { headers })
  const rows = await reportRows(env, state, card.source, card.group, card.period)
  const table = dataTable(card, rows)
  return new Response(
    format === 'csv'
      ? csv(table)
      : JSON.stringify(table.slice(1).map(([Group, Result]) => ({ Group, Result }))),
    { headers },
  )
}
