import { decryptCredential, encryptCredential } from './credentials'
import type { Destination } from '../src/workflow-playbooks'
import { digest, HttpError, json, newToken, readJsonObject, requiredText, toHex } from './http'
import { canAccess, type AuthContext, type Env } from './platform'
import { ProviderError } from './providers'

type Row = {
  id: string
  name: string
  host: string
  revision: string
  enabled: number
  iv: string
  ciphertext: string
}

/** Hosts come only from the server environment, so an app account can't approve a new network destination. */
export function allowedHosts(env: Pick<Env, 'AUTOMATION_WEBHOOK_HOSTS'>) {
  return [
    ...new Set(
      (env.AUTOMATION_WEBHOOK_HOSTS ?? '')
        .split(',')
        .map((host) => host.trim().toLowerCase())
        .filter(
          (host) =>
            /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(host) &&
            !/\.(?:local|localhost|internal|lan|home|corp|arpa)$/.test(host),
        ),
    ),
  ]
}

function destinationUrl(env: Env, value: string) {
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash || url.port) return null
  return allowedHosts(env).includes(url.hostname) ? url : null
}

const credentialName = (id: string) => 'workflow-destination:' + id

export async function listDestinations(env: Env): Promise<Destination[]> {
  const { results } = await env.DB.prepare(
    'SELECT id,name,host,enabled FROM workflow_destinations ORDER BY name COLLATE NOCASE',
  ).all<Pick<Row, 'id' | 'name' | 'host' | 'enabled'>>()
  const hosts = allowedHosts(env)
  return results.map((row) => ({
    id: row.id,
    name: row.name,
    host: row.host,
    enabled: !!row.enabled,
    ready: !!row.enabled && hosts.includes(row.host),
  }))
}

export async function destinationRevision(env: Env, id: string) {
  const row = await env.DB.prepare('SELECT host,revision,enabled FROM workflow_destinations WHERE id=?')
    .bind(id)
    .first<Pick<Row, 'host' | 'revision' | 'enabled'>>()
  return row?.enabled && allowedHosts(env).includes(row.host) ? row.revision : null
}

export class WebhookRateLimit extends ProviderError {
  constructor(readonly retryAfterMs: number) {
    super('The destination asked to slow down.', 429, 'retry')
  }
}

/** Sends an already stored request. The idempotency key is the same on every attempt. */
export async function sendToDestination(
  env: Env,
  target: { id: string; revision: string },
  idempotencyKey: string,
  body: string,
) {
  const row = await env.DB.prepare('SELECT * FROM workflow_destinations WHERE id=?')
    .bind(target.id)
    .first<Row>()
  if (!row?.enabled || row.revision !== target.revision)
    throw new ProviderError('The destination changed after this request was prepared.', 409)
  const secret = JSON.parse(
    await decryptCredential(env, { name: credentialName(row.id), iv: row.iv, ciphertext: row.ciphertext }),
  ) as { url: string; key: string }
  const url = destinationUrl(env, secret.url)
  if (!url) throw new ProviderError('The server no longer allows this destination.', 403)
  const time = String(Math.floor(Date.now() / 1000))
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret.key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = toHex(await crypto.subtle.sign('HMAC', key, encoder.encode(time + '.' + body)))
  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
        'X-Workflow-Signature': `t=${time},v1=${signature}`,
      },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    })
  } catch {
    throw new ProviderError('The connection ended before delivery was confirmed.', 502, 'uncertain')
  }
  void response.body?.cancel().catch(() => {})
  if (response.status >= 200 && response.status < 300) return
  if (response.status === 429) {
    const header = response.headers.get('Retry-After') ?? ''
    const delay = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now()
    throw new WebhookRateLimit(Number.isFinite(delay) ? Math.min(86_400_000, Math.max(0, delay)) : 0)
  }
  if (response.status === 408 || response.status >= 500)
    throw new ProviderError(
      `The destination returned HTTP ${response.status}, so delivery is not confirmed.`,
      502,
      'uncertain',
    )
  throw new ProviderError(`The destination rejected the request (HTTP ${response.status}).`, 502)
}

/** /api/workflow-destinations. Administrators only. The stored URL is never returned. */
export async function destinationsRoute(request: Request, env: Env, auth: AuthContext) {
  const { member } = auth
  if (member.role !== 'admin' || !canAccess(member, 'Workflows'))
    throw new HttpError(403, 'Administrator access required.')
  if (request.method === 'GET')
    return json({ destinations: await listDestinations(env), allowedHosts: allowedHosts(env) })
  if (request.method !== 'POST') throw new HttpError(405, 'Use GET or POST.')
  const input = await readJsonObject(request, 8_192)
  const now = Date.now()
  if (input.action === 'add') {
    const name = requiredText(input.name, 'destination name', 80).replace(/\s+/g, ' ')
    const url = destinationUrl(env, requiredText(input.url, 'HTTPS webhook URL', 2_000))
    if (!url)
      throw new HttpError(
        400,
        'Use an HTTPS URL on a host listed in AUTOMATION_WEBHOOK_HOSTS on your server, without a custom port or sign-in details.',
      )
    const count = await env.DB.prepare('SELECT count(*) AS n FROM workflow_destinations').first<{
      n: number
    }>()
    if ((count?.n ?? 0) >= 25) throw new HttpError(409, 'Remove a destination before adding another.')
    const id = crypto.randomUUID()
    const signingSecret = newToken()
    const sealed = await encryptCredential(
      env,
      credentialName(id),
      JSON.stringify({ url: url.href, key: signingSecret }),
    )
    await env.DB.prepare(
      `INSERT INTO workflow_destinations (id,name,host,revision,enabled,iv,ciphertext,approved_by,updated_at)
       VALUES (?,?,?,?,1,?,?,?,?)`,
    )
      .bind(
        id,
        name,
        url.hostname,
        await digest(id + now + signingSecret),
        sealed.iv,
        sealed.ciphertext,
        member.id,
        now,
      )
      .run()
    return json({ id, signingSecret, destinations: await listDestinations(env) })
  }
  const id = requiredText(input.id, 'destination', 100)
  if (input.action === 'enable' || input.action === 'disable') {
    // A new revision also withdraws approvals given before the destination was turned off.
    await env.DB.prepare(
      'UPDATE workflow_destinations SET enabled=?,revision=?,approved_by=?,updated_at=? WHERE id=?',
    )
      .bind(input.action === 'enable' ? 1 : 0, crypto.randomUUID(), member.id, now, id)
      .run()
  } else if (input.action === 'remove') {
    await env.DB.prepare('DELETE FROM workflow_destinations WHERE id=?').bind(id).run()
  } else throw new HttpError(400, 'Choose a destination action.')
  return json({ destinations: await listDestinations(env) })
}
