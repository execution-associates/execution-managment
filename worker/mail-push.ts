import { buildPushPayload, type PushSubscription } from '@block65/webcrypto-web-push'
import { canAccess, type Env, type AuthContext } from './platform'
import { HttpError, json, readJsonObject } from './http'

function keys(env: Env) {
  const { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey, VAPID_SUBJECT: subject } = env
  return publicKey && privateKey && subject && /^(mailto:|https:\/\/)/.test(subject)
    ? { publicKey, privateKey, subject }
    : null
}
function endpoint(value: unknown) {
  if (typeof value === 'string' && value.length < 2048) {
    try {
      const u = new URL(value)
      if (
        u.protocol === 'https:' &&
        !u.username &&
        !u.password &&
        !u.port &&
        !u.hash &&
        /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|(?:[\w-]+\.)*push\.apple\.com|(?:[\w-]+\.)+notify\.windows\.com)$/.test(
          u.hostname,
        )
      )
        return u.href
    } catch {}
  }
  throw new HttpError(400, 'Unsupported push service.')
}
type Devices = 'mail_devices' | 'chat_devices'
export async function deviceRoute(
  req: Request,
  env: Env,
  auth: AuthContext,
  table: Devices = 'mail_devices',
) {
  if (table === 'mail_devices' && !canAccess(auth.member, 'Inbox'))
    throw new HttpError(403, 'Inbox access required.')
  const vapid = keys(env)
  if (req.method === 'GET') return json({ publicKey: vapid?.publicKey ?? null })
  if (req.method !== 'POST') throw new HttpError(405, 'Use POST.')
  const body = await readJsonObject(req, 4096)
  const url = endpoint(body.endpoint)
  const id = auth.member.id
  if (body.action === 'off') {
    await env.DB.prepare(`DELETE FROM ${table} WHERE member_id=? AND endpoint=?`).bind(id, url).run()
    return json({ enabled: false })
  }
  if (body.action === 'status')
    return json({
      enabled: !!(await env.DB.prepare(
        `SELECT 1 FROM ${table} WHERE endpoint=? AND member_id=? AND session_hash=?`,
      )
        .bind(url, id, auth.sessionHash)
        .first()),
    })
  if (!vapid) throw new HttpError(503, 'Configure Web Push first.')
  const k = body.keys as Record<string, string>
  if (body.action !== 'on' || !k || !/^B[\w-]{86}$/.test(k.p256dh) || !/^[\w-]{22}$/.test(k.auth))
    throw new HttpError(400, 'Invalid device keys.')
  const sub = { endpoint: url, keys: { auth: k.auth, p256dh: k.p256dh }, expirationTime: null }
  try {
    await buildPushPayload({ data: 'mail', options: { ttl: 60 } }, sub, vapid)
  } catch {
    throw new HttpError(400, 'Check the device and VAPID keys.')
  }
  await env.DB.prepare(`DELETE FROM ${table} WHERE session_hash=? AND endpoint<>?`)
    .bind(auth.sessionHash, url)
    .run()
  await env.DB.prepare(
    `INSERT OR REPLACE INTO ${table}(endpoint,member_id,session_hash,subscription) VALUES(?,?,?,?)`,
  )
    .bind(url, id, auth.sessionHash, JSON.stringify(sub))
    .run()
  return json({ enabled: true })
}
export const notifyMail = (env: Env, id: string, email: string) =>
  pushDevices(env, 'mail_devices', id, email, 'mail')
// Returns how many push services accepted the alert.
export async function pushDevices(env: Env, table: Devices, id: string, email: string, data: string) {
  const vapid = keys(env)
  if (!vapid) return 0
  const rows = await env.DB.prepare(
    `SELECT d.* FROM ${table} d JOIN member_sessions s ON s.token_hash=d.session_hash WHERE d.member_id=? AND s.member_id=? AND s.member_email=? AND s.revoked_at IS NULL AND s.expires_at>? LIMIT 12`,
  )
    .bind(id, id, email, new Date().toISOString())
    .all<{ endpoint: string; subscription: string; session_hash: string }>()
  const sent = await Promise.allSettled(
    rows.results.map(async (row) => {
      const subscription = JSON.parse(row.subscription) as PushSubscription
      const payload = await buildPushPayload({ data, options: { ttl: 300 } }, subscription, vapid)
      const res = await fetch(endpoint(row.endpoint), {
        ...payload,
        redirect: 'error',
        signal: AbortSignal.timeout(4500),
      })
      if ([404, 410].includes(res.status))
        await env.DB.prepare(`DELETE FROM ${table} WHERE endpoint=? AND session_hash=?`)
          .bind(row.endpoint, row.session_hash)
          .run()
      return res.ok
    }),
  )
  return sent.filter((r) => r.status === 'fulfilled' && r.value).length
}
