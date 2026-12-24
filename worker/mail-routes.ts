import { mailAddress } from '../src/mail-compose'
import { canAccess, writeWorkspace, type AuthContext, type Env } from './platform'
import type { Member } from '../src/model'
import { HttpError, json, readJsonObject } from './http'
import { requireAdmin } from './auth'

export interface MailRoutes {
  owners?: Record<string, string>
  domain: string
  aliases: string[]
  catchAll: string
  routes: { address: string; receive: string[]; send: string[] }[]
  version: string
}
export async function routing(env: Env): Promise<MailRoutes> {
  const row = await env.DB.prepare('SELECT config,version FROM mail_routes WHERE id=1').first<{
    config: string
    version: string
  }>()
  return row
    ? { ...JSON.parse(row.config), version: row.version }
    : {
        domain: env.INBOX_SEND_DOMAIN?.trim().toLowerCase() ?? '',
        aliases: [],
        catchAll: '',
        routes: [],
        version: '',
      }
}
const addr = (s: string) => s.trim().toLowerCase()
export async function externalAddress(env: Env, address: string, work: string) {
  const routes = await routing(env)
  return (
    !!mailAddress(address) &&
    ![work.split('@')[1], routes.domain, ...routes.aliases, env.INBOX_SEND_DOMAIN?.toLowerCase()].includes(
      address.split('@')[1],
    )
  )
}
export function resolveMail(config: MailRoutes, members: Member[], to: string) {
  const incoming = addr(to)
  const match = (a: string) => members.find((m) => addr(m.email) === a)
  function targets(a: string) {
    const direct = match(a)
    if (direct) return [direct]
    const route = config.routes.find((r) => r.address === a)
    return (
      route?.receive.flatMap((id) =>
        members.filter((m) => m.id === id && (!config.owners || config.owners[id] === addr(m.email))),
      ) ?? []
    )
  }
  if (!mailAddress(incoming)) return []
  const [name, domain] = incoming.split('@')
  const canonical = config.aliases.includes(domain) ? name + '@' + config.domain : incoming
  let rows = targets(incoming)
  if (!rows.length) rows = targets(canonical)
  if (!rows.length && config.catchAll && canonical.endsWith('@' + config.domain))
    rows = targets(config.catchAll)
  return rows.filter((m) => canAccess(m, 'Inbox'))
}
export function sendAs(c: MailRoutes, member: Member, members: Member[]) {
  const own = addr(member.email)
  if (!canAccess(member, 'Inbox')) return []
  const base = [
    own,
    ...c.routes
      .filter(
        (r) =>
          r.send.includes(member.id) &&
          (!c.owners || c.owners[member.id] === own) &&
          !members.some((m) => addr(m.email) === r.address),
      )
      .map((r) => r.address),
  ]
  return base.flatMap((a) => [
    a,
    ...(a.endsWith('@' + c.domain)
      ? c.aliases
          .map((d) => a.split('@')[0] + '@' + d)
          .filter((x) => !members.some((m) => addr(m.email) === x))
      : []),
  ])
}
export async function routeSettings(req: Request, env: Env, auth: AuthContext) {
  const members = auth.state.workspace.members
  const c = await routing(env)
  if (new URL(req.url).pathname === '/api/mail/identities' && req.method === 'GET')
    return json({ addresses: sendAs(c, auth.member, members) })
  requireAdmin(auth)
  if (req.method === 'GET') {
    const active = (id: string) =>
      members.some(
        (m) => m.id === id && canAccess(m, 'Inbox') && (!c.owners || c.owners[id] === addr(m.email)),
      )
    return json({
      ...c,
      owners: undefined,
      routes: c.routes.map((r) => ({ ...r, receive: r.receive.filter(active), send: r.send.filter(active) })),
    })
  }
  if (req.method !== 'POST') throw new HttpError(405, 'Use POST.')
  const input = await readJsonObject(req, 65536)
  const bad = () =>
    new HttpError(400, 'Check domains, unique addresses, active Inbox members and catch-all target.')
  const domain = typeof input.domain === 'string' ? addr(input.domain) : ''
  if (env.INBOX_SEND_DOMAIN && addr(env.INBOX_SEND_DOMAIN) !== domain)
    throw new HttpError(400, 'Match the primary domain to INBOX_SEND_DOMAIN on the server.')
  if (
    !mailAddress('check@' + domain) ||
    !Array.isArray(input.aliases) ||
    input.aliases.length > 20 ||
    !Array.isArray(input.routes) ||
    input.routes.length > 100
  )
    throw bad()
  const aliases = input.aliases.map((d: unknown) => {
    if (typeof d !== 'string' || !mailAddress('check@' + addr(d))) throw bad()
    return addr(d)
  })
  if (new Set([domain, ...aliases]).size !== aliases.length + 1) throw bad()
  const valid = (ids: unknown): string[] => {
    if (
      !Array.isArray(ids) ||
      ids.length > 10 ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => !members.some((m) => m.id === id && canAccess(m, 'Inbox')))
    )
      throw bad()
    return ids
  }
  const bots = await env.DB.prepare('SELECT address FROM chat_bots WHERE address IS NOT NULL').all<{
    address: string
  }>()
  const addresses = new Set([...members.map((m) => addr(m.email)), ...bots.results.map((b) => b.address)])
  const routes = input.routes.map((r) => {
    if (!r || typeof r.address !== 'string') throw bad()
    const address = addr(r.address)
    const receive = valid(r.receive),
      send = valid(r.send)
    if (
      !receive.length ||
      !mailAddress(address) ||
      !address.endsWith('@' + domain) ||
      addresses.has(address) ||
      send.some((id) => !receive.includes(id))
    )
      throw bad()
    addresses.add(address)
    return { address, receive, send }
  })
  const catchAll = typeof input.catchAll === 'string' ? addr(input.catchAll) : ''
  const owners = Object.fromEntries(
    members.filter((m) => canAccess(m, 'Inbox')).map((m) => [m.id, addr(m.email)]),
  )
  const config = { domain, aliases, routes, owners, catchAll, version: crypto.randomUUID() }
  if (
    catchAll &&
    (!catchAll.endsWith('@' + domain) ||
      !addresses.has(catchAll) ||
      !resolveMail({ ...config, catchAll: '' }, members, catchAll).length)
  )
    throw bad()
  if (c.version !== input.version) throw new HttpError(409, 'Reload mail settings before saving.')
  const saved = await writeWorkspace(env, auth.state, auth.state.workspace, {
    sessionHash: auth.sessionHash,
    writes: (id) => [
      env.DB.prepare(
        'INSERT OR REPLACE INTO mail_routes(id,config,version) SELECT 1,?,? WHERE EXISTS(SELECT 1 FROM workspace_state WHERE last_write=?)',
      ).bind(JSON.stringify(config), config.version, id),
    ],
  })
  if (!saved) throw new HttpError(409, 'Reload mail settings before saving.')
  return json(config)
}
