import { decryptCredential, encryptCredential } from './credentials'
import { digest, HttpError, json, newToken } from './http'
import { canAccess, readWorkspace, type AuthContext, type Env } from './platform'
import type { Member } from '../src/model'
import { ProviderError, providerFetch, type CalendarProvider } from './calendar-native-sync-provider'

export type CalendarNativeEnv = Env & {
  CALENDAR_GOOGLE_CLIENT_ID?: string
  CALENDAR_GOOGLE_CLIENT_SECRET?: string
  CALENDAR_MICROSOFT_CLIENT_ID?: string
  CALENDAR_MICROSOFT_CLIENT_SECRET?: string
}
export type Account = {
  member_id: string
  provider: CalendarProvider
  owner: string
  iv: string
  ciphertext: string
  status: 'choose' | 'ok' | 'reconnect'
  calendar_id: string | null
  calendar_name: string | null
  locked_until: number
  next_sync: number
  last_sync: number | null
  failures: number
  error: string | null
}
type Grant = { access: string; refresh: string; expires: number; client: string }

export const providers: CalendarProvider[] = ['google', 'microsoft']
const endpoints = {
  google: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope:
      'https://www.googleapis.com/auth/calendar.events.owned https://www.googleapis.com/auth/calendar.calendarlist.readonly',
    extra: { access_type: 'offline', prompt: 'consent' },
  },
  microsoft: {
    authorize: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scope: 'https://graph.microsoft.com/Calendars.ReadWrite offline_access',
    extra: { response_mode: 'query', prompt: 'select_account' },
  },
}
const callbackPath = (provider: CalendarProvider) => '/api/calendar-native-sync/' + provider + '/callback'
const secretName = (member: string, provider: CalendarProvider) =>
  'calendar-native:' + provider + ':' + member

/** Ties an account to a person, not only to a reusable member id. */
export const ownerOf = (m: Member) => digest(JSON.stringify([m.id, m.email.trim().toLowerCase()]))

function client(env: CalendarNativeEnv, provider: CalendarProvider) {
  return provider === 'google'
    ? { id: env.CALENDAR_GOOGLE_CLIENT_ID, secret: env.CALENDAR_GOOGLE_CLIENT_SECRET }
    : { id: env.CALENDAR_MICROSOFT_CLIENT_ID, secret: env.CALENDAR_MICROSOFT_CLIENT_SECRET }
}
export function configured(env: CalendarNativeEnv, provider: CalendarProvider) {
  const { id, secret } = client(env, provider)
  return Boolean(
    id && secret && (env.CREDENTIALS_KEY?.length ?? 0) >= 32 && env.PUBLIC_URL?.startsWith('https://'),
  )
}
const atOrigin = (env: CalendarNativeEnv, origin: string) => env.PUBLIC_URL?.replace(/\/$/, '') === origin

function granted(provider: CalendarProvider, scope: unknown) {
  if (typeof scope !== 'string') return false
  const list = scope.toLowerCase().split(/\s+/)
  return provider === 'google'
    ? endpoints.google.scope.split(' ').every((s) => list.includes(s))
    : list.some((s) => s === 'calendars.readwrite' || s.endsWith('/calendars.readwrite'))
}

async function exchange(
  env: CalendarNativeEnv,
  provider: CalendarProvider,
  params: Record<string, string>,
  previous = '',
): Promise<Grant> {
  const { id, secret } = client(env, provider)
  const data = await providerFetch(endpoints[provider].token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: id!, client_secret: secret!, ...params }),
  }).catch((e: unknown) => {
    // A refused grant or client needs a person. Outages and rate limits do not.
    throw e instanceof ProviderError && e.kind === 'rejected' ? new ProviderError('auth') : e
  })
  // Google keeps the first refresh token. Microsoft returns a replacement.
  const refresh = data.refresh_token || previous
  if (
    typeof data.access_token !== 'string' ||
    !data.access_token ||
    typeof refresh !== 'string' ||
    !refresh ||
    typeof data.expires_in !== 'number' ||
    data.expires_in <= 0 ||
    !(previous && data.scope === undefined ? true : granted(provider, data.scope))
  )
    throw new ProviderError('auth')
  return { access: data.access_token, refresh, expires: Date.now() + data.expires_in * 1000, client: id! }
}

async function openGrant(env: CalendarNativeEnv, row: Account): Promise<Grant> {
  return JSON.parse(
    await decryptCredential(env, {
      name: secretName(row.member_id, row.provider),
      iv: row.iv,
      ciphertext: row.ciphertext,
    }),
  )
}

export async function accessToken(env: CalendarNativeEnv, row: Account) {
  let grant: Grant
  try {
    grant = await openGrant(env, row)
  } catch {
    throw new ProviderError('auth')
  }
  if (!configured(env, row.provider) || grant.client !== client(env, row.provider).id)
    throw new ProviderError('auth')
  if (grant.expires > Date.now() + 120_000) return grant.access
  const next = await exchange(
    env,
    row.provider,
    {
      grant_type: 'refresh_token',
      refresh_token: grant.refresh,
      ...(row.provider === 'microsoft' ? { scope: endpoints.microsoft.scope } : {}),
    },
    grant.refresh,
  )
  const sealed = await encryptCredential(env, secretName(row.member_id, row.provider), JSON.stringify(next))
  // Compare and set. A disconnected account must not come back, nor a newer grant be overwritten.
  await env.DB.prepare(
    'UPDATE calendar_native_accounts SET iv=?,ciphertext=? WHERE member_id=? AND provider=? AND ciphertext=?',
  )
    .bind(sealed.iv, sealed.ciphertext, row.member_id, row.provider, row.ciphertext)
    .run()
  return next.access
}

/** Google supports remote revocation. Microsoft consent is removed in the member's account. */
export async function revokeAccess(env: CalendarNativeEnv, row: Account) {
  if (row.provider !== 'google') return false
  try {
    const { refresh } = await openGrant(env, row)
    await providerFetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: refresh }),
    })
    return true
  } catch {
    // Local disconnect always wins.
    return false
  }
}

const cookie = (provider: CalendarProvider, value: string, ttl: number) =>
  `em_cal_${provider}=${value}; HttpOnly; Secure; SameSite=Lax; Path=${callbackPath(provider)}; Max-Age=${ttl}`

export async function beginConnect(
  env: CalendarNativeEnv,
  auth: AuthContext,
  origin: string,
  provider: CalendarProvider,
) {
  if (!configured(env, provider) || !atOrigin(env, origin))
    throw new HttpError(503, 'Ask your administrator to configure this calendar provider.')
  const state = newToken()
  // The nonce lives only in an HttpOnly cookie and doubles as the PKCE verifier.
  const nonce = newToken()
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(nonce))
  const challenge = btoa(String.fromCharCode(...new Uint8Array(hash)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
  await env.DB.batch([
    env.DB.prepare('DELETE FROM calendar_native_oauth WHERE expires<=? OR (member_id=? AND provider=?)').bind(
      Date.now(),
      auth.member.id,
      provider,
    ),
    env.DB.prepare('INSERT INTO calendar_native_oauth VALUES(?,?,?,?,?)').bind(
      await digest(state + ':' + nonce),
      auth.member.id,
      provider,
      auth.sessionHash,
      Date.now() + 600_000,
    ),
  ])
  const { authorize, scope, extra } = endpoints[provider]
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: client(env, provider).id!,
    redirect_uri: origin + callbackPath(provider),
    scope,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    ...extra,
  })
  return json({ url: authorize + '?' + params }, 200, { 'Set-Cookie': cookie(provider, nonce, 600) })
}

/** Public return address. The CRM cookie is Strict, so identity comes from the bound request row. */
export async function calendarNativeSyncCallback(request: Request, env: CalendarNativeEnv) {
  const { origin, pathname, searchParams } = new URL(request.url)
  const provider = providers.find((p) => callbackPath(p) === pathname)
  if (request.method !== 'GET' || !provider || !configured(env, provider) || !atOrigin(env, origin))
    throw new HttpError(404, 'Calendar sign-in is unavailable.')
  const finish = (ok: boolean) =>
    new Response(null, {
      status: 303,
      headers: {
        Location: origin + '/?calendar=' + provider + (ok ? '-connected' : '-failed') + '#Calendar',
        'Set-Cookie': cookie(provider, '', 0),
        'Referrer-Policy': 'no-referrer',
        'Cache-Control': 'no-store',
      },
    })
  const nonce = request.headers
    .get('cookie')
    ?.match(new RegExp(`(?:^|;\\s*)em_cal_${provider}=([\\w-]{43})(?:;|$)`))?.[1]
  const state = searchParams.get('state') ?? ''
  const code = searchParams.get('code')
  if (!nonce || !/^[\w-]{43}$/.test(state)) return finish(false)
  // Deleting the row first makes each sign-in single use, even when the exchange fails.
  const row = await env.DB.prepare(
    `DELETE FROM calendar_native_oauth WHERE state_hash=? AND provider=? AND expires>?
     RETURNING member_id,session_hash`,
  )
    .bind(await digest(state + ':' + nonce), provider, Date.now())
    .first<{ member_id: string; session_hash: string }>()
  if (!row || !code || code.length > 4096) return finish(false)
  const allowed = async () => {
    const session = await env.DB.prepare(
      'SELECT member_email FROM member_sessions WHERE token_hash=? AND member_id=? AND expires_at>? AND revoked_at IS NULL',
    )
      .bind(row.session_hash, row.member_id, new Date().toISOString())
      .first<{ member_email: string }>()
    const member = (await readWorkspace(env))?.workspace.members.find((m) => m.id === row.member_id)
    return session &&
      member &&
      session.member_email === member.email.trim().toLowerCase() &&
      canAccess(member, 'Calendar')
      ? member
      : null
  }
  try {
    if (!(await allowed())) return finish(false)
    const grant = await exchange(env, provider, {
      grant_type: 'authorization_code',
      code,
      redirect_uri: origin + callbackPath(provider),
      code_verifier: nonce,
    })
    // Access may have ended while the provider was answering.
    const member = await allowed()
    if (!member) return finish(false)
    const owner = await ownerOf(member)
    const sealed = await encryptCredential(env, secretName(member.id, provider), JSON.stringify(grant))
    // The member confirms a calendar after every sign-in, in case it was a different account.
    const [saved] = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO calendar_native_accounts(member_id,provider,owner,iv,ciphertext)
         SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM member_sessions WHERE token_hash=? AND revoked_at IS NULL)
         ON CONFLICT(member_id,provider) DO UPDATE SET owner=excluded.owner,iv=excluded.iv,
         ciphertext=excluded.ciphertext,status='choose',failures=0,next_sync=0,error=NULL,
         calendar_id=CASE WHEN owner=excluded.owner THEN calendar_id END
         WHERE locked_until<=? RETURNING member_id`,
      ).bind(member.id, provider, owner, sealed.iv, sealed.ciphertext, row.session_hash, Date.now()),
      env.DB.prepare(
        `DELETE FROM calendar_native_links WHERE member_id=? AND provider=? AND NOT EXISTS(
         SELECT 1 FROM calendar_native_accounts a WHERE a.member_id=calendar_native_links.member_id
         AND a.provider=calendar_native_links.provider AND a.calendar_id IS NOT NULL)`,
      ).bind(member.id, provider),
    ])
    return finish(saved.results.length === 1)
  } catch {
    return finish(false)
  }
}
