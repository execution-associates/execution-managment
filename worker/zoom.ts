import type { CalendarEvent } from '../src/model'
import { decryptCredential, encryptCredential } from './credentials'
import { digest, HttpError, isObject, json, newToken, readJsonObject } from './http'
import { canAccess, readWorkspace, type AuthContext, type Env } from './platform'

const callback = '/api/zoom/callback'
const scopes = ['meeting:write:meeting', 'meeting:update:meeting', 'meeting:delete:meeting']
const busy = () => new HttpError(409, 'Zoom is busy. Refresh the event in a minute.')
const reconnect = () =>
  new HttpError(422, 'Reconnect Zoom from Calendar and check the three meeting permissions.')
const review = () =>
  new HttpError(502, 'Zoom may have created a meeting. Check your Zoom account before clearing this attempt.')
type Grant = { access: string; refresh: string; expires: number; client: string }
type Account = { iv: string; ciphertext: string }
type Meeting = { meeting_id: string | null; join_url: string | null; schedule: string; pending_until: number }

function ready(env: Env, origin: string) {
  return Boolean(
    env.ZOOM_CLIENT_ID &&
    env.ZOOM_CLIENT_SECRET &&
    (env.CREDENTIALS_KEY?.length ?? 0) >= 32 &&
    origin.startsWith('https://') &&
    env.PUBLIC_URL?.replace(/\/$/, '') === origin,
  )
}

async function provider(url: string, init: RequestInit) {
  try {
    return await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(12000) })
  } catch {
    throw new HttpError(502, 'Zoom did not confirm the request. Check Zoom before trying again.')
  }
}

function oauth(env: Env, method: 'token' | 'revoke', params: Record<string, string>) {
  return provider('https://zoom.us/oauth/' + method, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + btoa(env.ZOOM_CLIENT_ID + ':' + env.ZOOM_CLIENT_SECRET),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(params),
  })
}

async function exchange(env: Env, params: Record<string, string>): Promise<Grant> {
  const res = await oauth(env, 'token', params)
  const grant = res.ok && (await res.json().catch(() => null))
  if (
    !isObject(grant) ||
    typeof grant.access_token !== 'string' ||
    !grant.access_token ||
    typeof grant.refresh_token !== 'string' ||
    !grant.refresh_token ||
    typeof grant.expires_in !== 'number' ||
    grant.expires_in <= 0 ||
    (grant.scope !== undefined && !scopes.every((s) => String(grant.scope).split(/\s+/).includes(s)))
  )
    throw reconnect()
  return {
    access: grant.access_token,
    refresh: grant.refresh_token,
    expires: Date.now() + grant.expires_in * 1000,
    client: env.ZOOM_CLIENT_ID!,
  }
}

async function storeGrant(env: Env, id: string, lease: string, grant: Grant) {
  const row = await encryptCredential(env, 'zoom:' + id, JSON.stringify(grant))
  const saved = await env.DB.prepare(
    'UPDATE zoom_accounts SET iv=?, ciphertext=? WHERE member_id=? AND lease=? AND locked_until>?',
  )
    .bind(row.iv, row.ciphertext, id, lease, Date.now())
    .run()
  if (!saved.meta.changes) throw reconnect()
}

const cookie = (value: string, ttl: number) =>
  'em_zoom=' + value + '; HttpOnly; Secure; SameSite=Lax; Path=' + callback + '; Max-Age=' + ttl
async function begin(env: Env, auth: AuthContext, origin: string) {
  const state = newToken(),
    nonce = newToken()
  const started = await env.DB.prepare(
    `INSERT INTO zoom_accounts(member_id,state_hash,session_hash,expires) VALUES(?,?,?,?)
    ON CONFLICT(member_id) DO UPDATE SET state_hash=excluded.state_hash,session_hash=excluded.session_hash,expires=excluded.expires
    WHERE locked_until<=?`,
  )
    .bind(
      auth.member.id,
      await digest(state + ':' + nonce),
      auth.sessionHash,
      Date.now() + 600000,
      Date.now(),
    )
    .run()
  if (!started.meta.changes) throw busy()
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: env.ZOOM_CLIENT_ID!,
    redirect_uri: origin + callback,
    state,
  })
  return json({ url: 'https://zoom.us/oauth/authorize?' + params }, 200, { 'Set-Cookie': cookie(nonce, 600) })
}

async function release(env: Env, id: string, lease: string) {
  await env.DB.prepare('UPDATE zoom_accounts SET lease=NULL, locked_until=0 WHERE member_id=? AND lease=?')
    .bind(id, lease)
    .run()
}

// The CRM session cookie is Strict. Bind a separate Lax nonce to the initiating session,
// then recheck that session and the member's current permission on the cross-site return.
export async function zoomCallback(request: Request, env: Env) {
  const { origin, searchParams } = new URL(request.url)
  if (request.method !== 'GET' || !ready(env, origin)) throw new HttpError(404, 'Zoom is unavailable.')
  const nonce = request.headers.get('cookie')?.match(/(?:^|;\s*)em_zoom=([\w-]{43})(?:;|$)/)?.[1]
  const state = searchParams.get('state') || ''
  const code = searchParams.get('code')
  const finish = (ok: boolean) =>
    new Response(null, {
      status: 303,
      headers: {
        Location: origin + '/?zoom=' + (ok ? 'connected' : 'failed') + '#Calendar',
        'Set-Cookie': cookie('', 0),
        'Referrer-Policy': 'no-referrer',
        'Cache-Control': 'no-store',
      },
    })
  if (!nonce || !/^[\w-]{43}$/.test(state)) return finish(false)
  const lease = newToken()
  const row = await env.DB.prepare(
    `UPDATE zoom_accounts SET state_hash=NULL, lease=?,locked_until=?
    WHERE state_hash=? AND expires>? AND locked_until<=? RETURNING member_id,session_hash`,
  )
    .bind(lease, Date.now() + 60000, await digest(state + ':' + nonce), Date.now(), Date.now())
    .first<{ member_id: string; session_hash: string }>()
  if (!row) return finish(false)
  try {
    if (!code || code.length > 4096) return finish(false)
    const session = await env.DB.prepare(
      'SELECT member_email FROM member_sessions WHERE token_hash=? AND member_id=? AND expires_at>? AND revoked_at IS NULL',
    )
      .bind(row.session_hash, row.member_id, new Date().toISOString())
      .first<{ member_email: string }>()
    const member = (await readWorkspace(env))?.workspace.members.find((m) => m.id === row.member_id)
    if (
      !session ||
      !member ||
      session.member_email !== member.email.trim().toLowerCase() ||
      !canAccess(member, 'Calendar')
    )
      return finish(false)
    const grant = await exchange(env, {
      grant_type: 'authorization_code',
      code,
      redirect_uri: origin + callback,
    })
    await storeGrant(env, member.id, lease, grant)
    return finish(true)
  } catch {
    return finish(false)
  } finally {
    await release(env, row.member_id, lease)
  }
}

async function accessToken(env: Env, id: string, lease: string, row: Account) {
  const grant: Grant = JSON.parse(
    await decryptCredential(env, { name: 'zoom:' + id, iv: row.iv, ciphertext: row.ciphertext }),
  )
  if (grant.client !== env.ZOOM_CLIENT_ID) throw reconnect()
  if (grant.expires > Date.now() + 60000) return grant.access
  const rotated = await exchange(env, { grant_type: 'refresh_token', refresh_token: grant.refresh })
  await storeGrant(env, id, lease, rotated)
  return rotated.access
}

function details(event: CalendarEvent) {
  const start = Date.parse(event.start)
  const duration = Math.ceil((Date.parse(event.end) - start) / 60000)
  if (
    !Number.isFinite(duration) ||
    duration < 1 ||
    duration > 1440 ||
    !event.title.trim() ||
    event.title.length > 200
  )
    throw new HttpError(
      400,
      'Zoom needs a title up to 200 characters and a duration of 1 minute to 24 hours.',
    )
  return {
    topic: event.title,
    start_time: new Date(start).toISOString().slice(0, 19) + 'Z',
    duration,
    timezone: 'UTC',
  }
}

function participant(data: unknown) {
  if (!isObject(data) || !/^\d{9,11}$/.test(String(data.id)) || typeof data.join_url !== 'string')
    throw review()
  const url = new URL(data.join_url)
  if (
    url.protocol !== 'https:' ||
    !/(^|\.)zoom\.us$/.test(url.hostname) ||
    url.username ||
    url.password ||
    url.port ||
    url.pathname !== '/j/' + data.id ||
    [...url.searchParams.keys()].some((key) => key.toLowerCase() === 'zak') ||
    url.hash
  )
    throw review()
  return { id: String(data.id), url: url.href }
}

async function meetingRequest(token: string, path: string, method: string, body?: unknown) {
  return provider('https://api.zoom.us/v2/' + path, {
    method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
}

function failure(status: number) {
  if (status === 401 || status === 403) return reconnect()
  return new HttpError(
    422,
    status === 429
      ? 'Zoom rate limit reached. Try later.'
      : 'Zoom rejected the change. Check the meeting and account settings in Zoom.',
  )
}

const schedule = (e: CalendarEvent) => digest(JSON.stringify([e.title, e.start, e.end]))
async function meeting(env: Env, event: CalendarEvent) {
  return env.DB.prepare(
    'SELECT meeting_id,join_url,schedule,pending_until FROM zoom_meetings WHERE event_id=? AND member_id=?',
  )
    .bind(event.id, event.memberId)
    .first<Meeting>()
}
async function unlink(env: Env, event: CalendarEvent) {
  await env.DB.prepare('DELETE FROM zoom_meetings WHERE event_id=? AND member_id=?')
    .bind(event.id, event.memberId)
    .run()
}

async function create(env: Env, token: string, event: CalendarEvent, revision: number) {
  const body = {
    ...details(event),
    type: 2,
    settings: { use_pmi: false, join_before_host: false, waiting_room: true },
  }
  // Persist the attempt before the non-idempotent call. An ambiguous response must
  // never cause an automatic second meeting on retry.
  const claim = await env.DB.prepare(
    `INSERT OR IGNORE INTO zoom_meetings(event_id,member_id,schedule,pending_until)
    SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM workspace_state WHERE id=1 AND revision=?)`,
  )
    .bind(event.id, event.memberId, await schedule(event), Date.now() + 60000, revision)
    .run()
  if (!claim.meta.changes) throw new HttpError(409, 'Refresh the event and check its Zoom status.')
  const response = await meetingRequest(token, 'users/me/meetings', 'POST', body).catch(() => null)
  if (!response) throw review()
  if ([400, 401, 403, 404, 422, 429].includes(response.status)) {
    await unlink(env, event)
    throw failure(response.status)
  }
  if (response.status !== 201) throw review()
  let result
  try {
    result = participant(await response.json())
  } catch {
    throw review()
  }
  const saved = await env.DB.prepare(
    'UPDATE zoom_meetings SET meeting_id=?,join_url=?,pending_until=0 WHERE event_id=? AND member_id=? AND meeting_id IS NULL',
  )
    .bind(result.id, result.url, event.id, event.memberId)
    .run()
  if (!saved.meta.changes) throw review()
}

export async function zoomRoute(request: Request, env: Env, auth: AuthContext) {
  if (!canAccess(auth.member, 'Calendar')) throw new HttpError(403, 'Calendar access required.')
  const { origin, searchParams } = new URL(request.url)
  const configured = ready(env, origin)
  const id = auth.member.id
  const get = request.method === 'GET'
  if (!get && request.method !== 'POST') throw new HttpError(405, 'Use GET or POST.')
  const input = get ? {} : await readJsonObject(request, 4096)
  const action = input.action
  const eventId = get ? searchParams.get('event') : input.eventId
  const event = auth.state.workspace.events.find(
    (e) => e.id === eventId && (e.memberId === id || (get && e.shared)),
  )
  if (eventId && !event) throw new HttpError(404, 'Calendar event unavailable.')
  if (get) {
    const account = await env.DB.prepare(
      'SELECT 1 FROM zoom_accounts WHERE member_id=? AND ciphertext IS NOT NULL',
    )
      .bind(id)
      .first()
    const row = event && (await meeting(env, event))
    const stale = Boolean(row && event && row.schedule !== (await schedule(event)))
    return json({
      configured,
      connected: configured && Boolean(account),
      stored: Boolean(account),
      meeting:
        !row || (!row.join_url && event?.memberId !== id)
          ? null
          : { joinUrl: stale ? null : row.join_url, stale, review: !row.meeting_id },
    })
  }
  if (action === 'disconnect') {
    const account = await env.DB.prepare(
      'DELETE FROM zoom_accounts WHERE member_id=? AND locked_until<=? RETURNING iv,ciphertext',
    )
      .bind(id, Date.now())
      .first<Account>()
    if (!account) throw busy()
    let revoked = false
    if (configured && account.iv) {
      try {
        const grant: Grant = JSON.parse(
          await decryptCredential(env, {
            name: 'zoom:' + id,
            iv: account.iv,
            ciphertext: account.ciphertext,
          }),
        )
        const response = await oauth(env, 'revoke', { token: grant.access })
        revoked = response.ok && ((await response.json()) as { status: string }).status === 'success'
      } catch {
        /* Local disconnect always wins. */
      }
    }
    return json({ revoked })
  }
  if (action === 'unlink' && event) {
    const removed = await env.DB.prepare(
      `DELETE FROM zoom_meetings WHERE event_id=? AND member_id=? AND pending_until<=?
      AND NOT EXISTS(SELECT 1 FROM zoom_accounts WHERE member_id=? AND locked_until>?)`,
    )
      .bind(event.id, id, Date.now(), id, Date.now())
      .run()
    if (!removed.meta.changes) throw busy()
    return json({ ok: true })
  }
  if (!configured) throw new HttpError(503, 'Ask your administrator to configure Zoom.')
  if (action === 'connect') return begin(env, auth, origin)
  if (!event || typeof action !== 'string' || !['create', 'update', 'cancel'].includes(action))
    throw new HttpError(400, 'Choose a Zoom action and a saved event.')
  const lease = newToken()
  const account = await env.DB.prepare(
    `UPDATE zoom_accounts SET lease=?,locked_until=?
    WHERE member_id=? AND ciphertext IS NOT NULL AND locked_until<=? RETURNING iv,ciphertext`,
  )
    .bind(lease, Date.now() + 60000, id, Date.now())
    .first<Account>()
  if (!account) throw new HttpError(409, 'Connect Zoom or wait for the current Zoom request to finish.')
  try {
    const row = await meeting(env, event)
    if (row && !row.meeting_id) throw review()
    if ((action === 'create') === Boolean(row))
      throw new HttpError(409, 'Refresh the event to see the current Zoom link.')
    const token = await accessToken(env, id, lease, account)
    if (!row) await create(env, token, event, auth.state.revision)
    else {
      const cancel = action === 'cancel'
      const response = await meetingRequest(
        token,
        'meetings/' + row.meeting_id,
        cancel ? 'DELETE' : 'PATCH',
        cancel ? undefined : details(event),
      )
      if (response.status !== 204) throw failure(response.status)
      if (cancel) await unlink(env, event)
      else
        await env.DB.prepare('UPDATE zoom_meetings SET schedule=? WHERE event_id=? AND member_id=?')
          .bind(await schedule(event), event.id, id)
          .run()
    }
    return json({ ok: true })
  } finally {
    await release(env, id, lease)
  }
}
