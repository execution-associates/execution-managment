import type { Member } from '../src/model'
import { adminId } from './access'
import { externalAddress } from './mail-routes'
import { inviteOrigin, sendInvitation } from './invite-mail'
import {
  digest,
  equalDigest,
  HttpError,
  json,
  matchesSecret,
  newToken,
  readJsonObject,
  requiredText,
  toHex,
} from './http'
import { endAccess } from './mcp-oauth-token'
import { initializeWorkspace, type AuthContext, type Env, readWorkspace, fullSnapshot } from './platform'

const sessionCookie = 'execution_session'
const sessionLifetime = 7 * 24 * 60 * 60
const inviteLifetime = 72 * 60 * 60
const tokenPattern = /^[A-Za-z0-9_-]{43}$/

function localDev(request: Request, env: Env) {
  return (
    env.ENVIRONMENT === 'development' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(new URL(request.url).hostname)
  )
}

function cookie(request: Request, env: Env, value: string, lifetime: number) {
  const secure = !localDev(request, env) || new URL(request.url).protocol === 'https:'
  return `${sessionCookie}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${lifetime}${secure ? '; Secure' : ''}`
}

function presentedSession(request: Request) {
  const pair = request.headers
    .get('Cookie')
    ?.split(';')
    .map((value) => value.trim())
    .find((value) => value.startsWith(`${sessionCookie}=`))
  const token = pair?.slice(sessionCookie.length + 1)
  return token && tokenPattern.test(token) ? digest(token) : undefined
}

export async function authenticate(request: Request, env: Env): Promise<AuthContext> {
  const sessionHash = await presentedSession(request)
  if (!sessionHash) throw new HttpError(401, 'Sign in to continue.')
  const now = new Date().toISOString()
  const [session, state] = await Promise.all([
    env.DB.prepare(
      `SELECT member_id, member_email FROM member_sessions
      WHERE token_hash = ? AND expires_at > ? AND revoked_at IS NULL`,
    )
      .bind(sessionHash, now)
      .first<{ member_id: string; member_email: string }>(),
    readWorkspace(env),
  ])
  const member = state?.workspace.members.find(
    (row) => row.id === session?.member_id && row.active && memberEmail(row) === session.member_email,
  )
  if (!state || !member) throw new HttpError(401, 'Your session has expired. Sign in again.')
  return { member, state, sessionHash }
}

export function requireAdmin(auth: AuthContext) {
  if (auth.member.role !== 'admin') throw new HttpError(403, 'Administrator access is required.')
}

function memberEmail(member: Member) {
  return member.email.trim().toLowerCase()
}

function deadline(start: string, seconds: number) {
  return new Date(Date.parse(start) + seconds * 1000).toISOString()
}

export async function checkAttempts(env: Env, request: Request, email: string) {
  const client = request.headers.get('CF-Connecting-IP') ?? 'unknown'
  const bucket = Math.floor(Date.now() / (15 * 60 * 1000))
  const key = await digest(email ? `${client}\n${email}` : client)
  const attempt = await env.DB.prepare(
    `INSERT INTO login_attempts (key, bucket) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET attempts = CASE WHEN bucket = excluded.bucket THEN attempts + 1 ELSE 1 END,
      bucket = excluded.bucket RETURNING attempts`,
  )
    .bind(key, bucket)
    .first<{ attempts: number }>()
  if ((attempt?.attempts ?? 0) > 24)
    throw new HttpError(429, 'Too many sign-in attempts. Try again in 15 minutes.')
}

export async function passphraseHash(passphrase: string, salt: string) {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', encoder.encode(passphrase), 'PBKDF2', false, [
    'deriveBits',
  ])
  const hash = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: encoder.encode(salt), iterations: 100_000 },
    key,
    256,
  )
  return toHex(hash)
}

interface Credential {
  salt: string
  passphrase_hash: string
}

export async function sessionResponse(
  request: Request,
  env: Env,
  state: AuthContext['state'],
  member: Member,
  token: string,
) {
  return json(await fullSnapshot(env, state, member), 200, {
    'Set-Cookie': cookie(request, env, token, sessionLifetime),
  })
}
// For a member whose identity was proven elsewhere. Returns the session cookie.
export async function startSession(request: Request, env: Env, state: AuthContext['state'], member: Member) {
  const now = new Date().toISOString()
  const token = newToken()
  const inserted = await env.DB.prepare(
    `INSERT INTO member_sessions (token_hash, member_id, member_email, created_at, expires_at)
    SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM workspace_state WHERE id = 1 AND revision = ?)`,
  )
    .bind(
      await digest(token),
      member.id,
      memberEmail(member),
      now,
      deadline(now, sessionLifetime),
      state.revision,
    )
    .run()
  if (inserted.meta.changes !== 1) throw new HttpError(409, 'The workspace changed. Sign in again.')
  return cookie(request, env, token, sessionLifetime)
}

export async function login(request: Request, env: Env) {
  const input = await readJsonObject(request)
  // Accept the previous release's two-password form only with its original grant.
  const legacyForm = typeof input.setupPassword === 'string'
  let attempt = legacyForm
    ? (input.setupPassword as string).trim()
    : typeof input.token === 'string'
      ? input.token.trim()
      : ''
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase().slice(0, 320) : ''
  const passphrase = typeof input.passphrase === 'string' ? input.passphrase : ''
  if (attempt.length > 256 || passphrase.length > 512) throw new HttpError(400, 'The credential is too long.')
  if (!attempt && (legacyForm || !email || !passphrase))
    throw new HttpError(400, 'Enter an access token or your email and passphrase.')
  await checkAttempts(env, request, attempt ? '' : email)

  const now = new Date().toISOString()
  const expires = deadline(now, sessionLifetime)
  const sessionToken = newToken()
  const sessionHash = await digest(sessionToken)
  const adminMatch =
    !legacyForm &&
    attempt &&
    (((env.ADMIN_TOKEN?.length ?? 0) >= 32 && (await matchesSecret(attempt, env.ADMIN_TOKEN))) ||
      (localDev(request, env) && (await matchesSecret(attempt, env.DEV_TOKEN))))
  if (adminMatch) {
    const state = await initializeWorkspace(env)
    const member = state.workspace.members.find(
      (row) => row.id === adminId && row.active && row.role === 'admin',
    )
    if (!member) throw new HttpError(409, 'The administrator account is unavailable.')
    await env.DB.prepare(
      `INSERT INTO member_sessions (token_hash, member_id, member_email, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?)`,
    )
      .bind(sessionHash, member.id, memberEmail(member), now, expires)
      .run()
    return json(await fullSnapshot(env, state, member), 200, {
      'Set-Cookie': cookie(request, env, sessionToken, sessionLifetime),
    })
  }

  const invalid = () =>
    new HttpError(
      401,
      attempt ? 'The sign-in credential is invalid or has expired.' : 'Check your email and password.',
    )
  let state = await readWorkspace(env)
  let first = false
  let legacyExpiry = 0
  if (env.FIRST_ADMIN_SETUP && (legacyForm || (!attempt && (!state || state.revision === 0)))) {
    const match = /^(owner-v2|\d{13})\.([a-f0-9]{64})$/.exec(env.FIRST_ADMIN_SETUP)
    const address = new URL(request.url)
    const configuredEmail = env.ADMIN_EMAIL?.trim().toLowerCase()
    const candidate = legacyForm ? attempt : passphrase
    // Never revive a timed file that was issued under the previous policy.
    const version = match?.[1] === 'owner-v2' ? 'owner-v2' : Number(match?.[1])
    const validVersion =
      version === 'owner-v2' ? !legacyForm : version > Date.now() && version <= Date.now() + 30 * 60_000
    if (
      match &&
      validVersion &&
      (address.protocol === 'https:' || localDev(request, env)) &&
      tokenPattern.test(candidate) &&
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) &&
      (!configuredEmail || email === configuredEmail) &&
      equalDigest(match[2], await digest(JSON.stringify([version, address.origin, email, candidate]))) &&
      !(await env.DB.prepare('SELECT 1 FROM member_credentials WHERE member_id=?').bind(adminId).first())
    ) {
      if (legacyForm && (passphrase.length < 16 || passphrase.trim() === candidate))
        throw new HttpError(400, 'Choose a different password of at least 16 characters.')
      first = true
      legacyExpiry = typeof version === 'number' ? version : 0
      attempt = candidate
      state ??= await initializeWorkspace({ ...env, ADMIN_EMAIL: email })
    }
  }
  if (!state || (legacyForm && !first)) throw invalid()
  if (first && (state.workspace.setupComplete || state.revision !== 0)) throw invalid()

  if (attempt) {
    if (!tokenPattern.test(attempt)) throw invalid()
    const tokenHash = first ? await digest(sessionHash) : await digest(attempt)
    const invitation = first
      ? { id: 'initial-owner', member_id: adminId, member_email: email }
      : await env.DB.prepare(
          `SELECT id, member_id, member_email FROM member_invites WHERE token_hash = ?
      AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?`,
        )
          .bind(tokenHash, now)
          .first<{ id: string; member_id: string; member_email: string }>()
    const member = state.workspace.members.find(
      (row) => row.id === invitation?.member_id && row.active && memberEmail(row) === invitation.member_email,
    )
    if (!member || !invitation || (first && member.role !== 'admin')) throw invalid()
    if (passphrase.length < 16) throw new HttpError(400, 'Use a passphrase of at least 16 characters.')
    const salt = newToken()
    const hash = await passphraseHash(passphrase, salt)
    // Claim the first sign-in once, in the same transaction as password and session creation.
    // The fixed id also prevents a second setup file from replacing an existing credential.
    if (legacyExpiry && legacyExpiry <= Date.now()) throw invalid()
    const claim = first
      ? env.DB.prepare(
          `INSERT OR IGNORE INTO member_invites
        (id,token_hash,member_id,member_email,created_by,created_at,expires_at,used_at,used_session_hash)
       SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM workspace_state WHERE id=1 AND revision=0)
       AND NOT EXISTS (SELECT 1 FROM member_credentials WHERE member_id=?)`,
        ).bind(invitation.id, tokenHash, member.id, email, adminId, now, now, now, sessionHash, member.id)
      : env.DB.prepare(
          `UPDATE member_invites SET used_at = ?, used_session_hash = ? WHERE id = ?
      AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?
      AND EXISTS (SELECT 1 FROM workspace_state WHERE id = 1 AND revision = ?)`,
        ).bind(now, sessionHash, invitation.id, now, state.revision)
    const statements = [
      claim,
      env.DB.prepare(
        `INSERT INTO member_credentials (member_id, member_email, salt, passphrase_hash)
        SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM member_invites WHERE id = ? AND used_session_hash = ?)
        ON CONFLICT(member_id) DO UPDATE SET member_email = excluded.member_email, salt = excluded.salt,
        passphrase_hash = excluded.passphrase_hash`,
      ).bind(member.id, memberEmail(member), salt, hash, invitation.id, sessionHash),
      // A replacement invitation resets the passphrase. Retire old sessions
      // only when this request claimed the invitation in the same batch.
      env.DB.prepare(
        `UPDATE member_sessions SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL
        AND EXISTS (SELECT 1 FROM member_invites WHERE id = ? AND used_session_hash = ?)`,
      ).bind(now, member.id, invitation.id, sessionHash),
      ...endAccess(env, member.id, {
        sql: 'EXISTS (SELECT 1 FROM member_invites WHERE id = ? AND used_session_hash = ?)',
        params: [invitation.id, sessionHash],
      }),
      env.DB.prepare(
        `INSERT INTO member_sessions (token_hash, member_id, member_email, created_at, expires_at)
      SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM member_invites WHERE id = ? AND used_session_hash = ?)`,
      ).bind(sessionHash, member.id, memberEmail(member), now, expires, invitation.id, sessionHash),
    ]
    const [result] = await env.DB.batch(statements)
    if (result.meta.changes !== 1) throw invalid()
    return json(await fullSnapshot(env, state, member), 200, {
      'Set-Cookie': cookie(request, env, sessionToken, sessionLifetime),
    })
  }

  const member = state.workspace.members.find((row) => row.active && memberEmail(row) === email)
  const credential = member
    ? await env.DB.prepare(
        `SELECT salt, passphrase_hash FROM member_credentials WHERE member_id = ? AND member_email = ?`,
      )
        .bind(member.id, email)
        .first<Credential>()
    : null
  const hash = await passphraseHash(passphrase, credential?.salt ?? 'unavailable-account')
  if (!member || !credential || !equalDigest(hash, credential.passphrase_hash)) throw invalid()
  const inserted = await env.DB.prepare(
    `INSERT INTO member_sessions (token_hash, member_id, member_email, created_at, expires_at)
    SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM member_credentials WHERE member_id = ? AND passphrase_hash = ?)
      AND EXISTS (SELECT 1 FROM workspace_state WHERE id = 1 AND revision = ?)`,
  )
    .bind(sessionHash, member.id, email, now, expires, member.id, hash, state.revision)
    .run()
  if (inserted.meta.changes !== 1) throw invalid()
  return json(await fullSnapshot(env, state, member), 200, {
    'Set-Cookie': cookie(request, env, sessionToken, sessionLifetime),
  })
}

export async function changePassword(request: Request, env: Env, auth: AuthContext) {
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST.')
  const { currentPassword, newPassword } = await readJsonObject(request)
  if (typeof currentPassword !== 'string' || !currentPassword || currentPassword.length > 512)
    throw new HttpError(400, 'Enter your current password.')
  if (
    typeof newPassword !== 'string' ||
    newPassword.trim().length < 16 ||
    newPassword.length > 512 ||
    newPassword === currentPassword
  )
    throw new HttpError(400, 'Choose a different password of 16 to 512 characters.')
  const email = memberEmail(auth.member)
  await checkAttempts(env, request, email)
  const credential = await env.DB.prepare(
    'SELECT salt, passphrase_hash FROM member_credentials WHERE member_id=? AND member_email=?',
  )
    .bind(auth.member.id, email)
    .first<Credential>()
  if (!credential)
    throw new HttpError(
      403,
      'This account uses a host access token. Manage it with your deployment operator.',
    )
  if (!equalDigest(await passphraseHash(currentPassword, credential.salt), credential.passphrase_hash))
    throw new HttpError(403, 'Check your current password.')
  const salt = newToken()
  const hash = await passphraseHash(newPassword, salt)
  const now = new Date().toISOString()
  const [updated] = await env.DB.batch([
    env.DB.prepare(
      'UPDATE member_credentials SET salt=?,passphrase_hash=? WHERE member_id=? AND member_email=? AND passphrase_hash=? AND EXISTS (SELECT 1 FROM member_sessions WHERE token_hash=? AND revoked_at IS NULL AND expires_at>?)',
    ).bind(salt, hash, auth.member.id, email, credential.passphrase_hash, auth.sessionHash, now),
    env.DB.prepare(
      'UPDATE member_sessions SET revoked_at=? WHERE member_id=? AND token_hash<>? AND revoked_at IS NULL AND EXISTS (SELECT 1 FROM member_credentials WHERE member_id=? AND passphrase_hash=?)',
    ).bind(now, auth.member.id, auth.sessionHash, auth.member.id, hash),
    ...endAccess(env, auth.member.id, {
      sql: 'EXISTS (SELECT 1 FROM member_credentials WHERE member_id=? AND passphrase_hash=?)',
      params: [auth.member.id, hash],
    }),
  ])
  if (updated.meta.changes !== 1)
    throw new HttpError(409, 'Your sign-in changed. Sign in again before changing your password.')
  return json({ ok: true })
}

export async function logout(request: Request, env: Env) {
  const hash = await presentedSession(request)
  if (hash)
    await env.DB.prepare(
      'UPDATE member_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL',
    )
      .bind(new Date().toISOString(), hash)
      .run()
  return new Response(null, {
    status: 204,
    headers: { 'Set-Cookie': cookie(request, env, '', 0), 'Cache-Control': 'no-store' },
  })
}

export async function createInvite(request: Request, env: Env, auth: AuthContext) {
  requireAdmin(auth)
  const input = await readJsonObject(request, 2048)
  const memberId = requiredText(input.memberId, 'member ID', 100)
  const member = auth.state.workspace.members.find((row) => row.id === memberId && row.active)
  if (!member || member.id === adminId || !memberEmail(member))
    throw new HttpError(404, 'The active team member was not found.')

  const work = memberEmail(member)
  const recovery = await env.DB.prepare('SELECT work,personal FROM recovery_addresses WHERE member_id=?')
    .bind(memberId)
    .first<{ work: string; personal: string }>()
  const destination = recovery?.personal ?? work
  if (
    (input.work !== undefined && input.work !== work) ||
    (input.destination !== undefined && input.destination !== destination)
  )
    throw new HttpError(
      409,
      'The invitation address changed. Refresh Team and check the address before sending.',
    )
  const manual = input.manual === true
  const unsafe =
    recovery &&
    (recovery.work !== work ||
      !(await externalAddress(env, destination, work)) ||
      auth.state.workspace.members.some((m) => memberEmail(m) === destination))
  const id = crypto.randomUUID()
  const token = newToken()
  const now = new Date().toISOString()
  const expiresAt = deadline(now, inviteLifetime)
  const tokenHash = await digest(token)
  // Re-check the account, session and chosen address inside both writes. A stale resend must
  // neither revoke a current invite nor send its replacement to a different destination.
  const guard = `EXISTS (SELECT 1 FROM workspace_state WHERE id=1 AND revision=?)
    AND EXISTS(SELECT 1 FROM member_sessions WHERE token_hash=? AND member_id=? AND revoked_at IS NULL AND expires_at>?)
    AND coalesce((SELECT personal FROM recovery_addresses WHERE member_id=?),'')=?`
  const proof = [
    auth.state.revision,
    auth.sessionHash,
    auth.member.id,
    now,
    memberId,
    recovery?.personal ?? '',
  ]
  const [, inserted] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE member_invites SET revoked_at = ? WHERE member_id = ? AND used_at IS NULL AND revoked_at IS NULL
      AND ` + guard,
    ).bind(now, memberId, ...proof),
    env.DB.prepare(
      `INSERT INTO member_invites (id, token_hash, member_id, member_email, created_by, created_at, expires_at,delivery)
      SELECT ?, ?, ?, ?, ?, ?, ?, 'unknown' WHERE ` + guard,
    ).bind(id, tokenHash, memberId, work, auth.member.id, now, expiresAt, ...proof),
  ])
  if (inserted.meta.changes !== 1) throw new HttpError(409, 'The workspace changed. Try again.')
  const delivery = manual
    ? 'manual'
    : unsafe
      ? 'address'
      : await sendInvitation(env, id, token, destination, work)
  const saved = await env.DB.prepare(
    'UPDATE member_invites SET delivery=? WHERE id=? AND revoked_at IS NULL AND used_at IS NULL',
  )
    .bind(delivery, id)
    .run()
  if (!saved.meta.changes)
    throw new HttpError(409, 'This invitation is no longer active. Refresh Team to see its status.')
  return json(
    {
      id,
      destination,
      delivery,
      expiresAt,
      ...(delivery === 'accepted' ? {} : { token, origin: inviteOrigin(env) }),
    },
    201,
  )
}

export async function listInvites(env: Env, auth: AuthContext) {
  requireAdmin(auth)
  const result = await env.DB.prepare(
    `SELECT id, member_id AS memberId, created_by AS createdBy, created_at AS createdAt, delivery,
    expires_at AS expiresAt, used_at AS usedAt, revoked_at AS revokedAt FROM member_invites ORDER BY created_at DESC, rowid DESC LIMIT 250`,
  ).all()
  const addresses = await env.DB.prepare('SELECT member_id AS id,work,personal FROM recovery_addresses').all()
  return json({ invites: result.results, addresses: addresses.results })
}

export async function revokeInvite(id: string, env: Env, auth: AuthContext) {
  requireAdmin(auth)
  await env.DB.prepare(
    'UPDATE member_invites SET revoked_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL',
  )
    .bind(new Date().toISOString(), id)
    .run()
  return new Response(null, { status: 204 })
}

export async function revokeSessions(memberId: string, env: Env, auth: AuthContext) {
  requireAdmin(auth)
  await env.DB.batch([
    env.DB.prepare(
      'UPDATE member_sessions SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL',
    ).bind(new Date().toISOString(), memberId),
    env.DB.prepare(
      'UPDATE member_mcp SET token_hash=NULL,issued_at=NULL,pending=NULL,version=? WHERE member_id=?',
    ).bind(crypto.randomUUID(), memberId),
  ])
  return new Response(null, { status: 204 })
}

export async function pruneAuth(env: Env) {
  const now = new Date().toISOString()
  const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString()
  const bucket = Math.floor(Date.now() / (15 * 60 * 1000))
  await env.DB.batch([
    env.DB.prepare('DELETE FROM member_sessions WHERE expires_at < ? OR revoked_at < ?').bind(now, cutoff),
    env.DB.prepare('DELETE FROM recovery_grants WHERE expires<=?').bind(Date.now()),
    env.DB.prepare(
      'DELETE FROM mail_devices WHERE NOT EXISTS(SELECT 1 FROM member_sessions WHERE token_hash=mail_devices.session_hash AND revoked_at IS NULL AND expires_at>?)',
    ).bind(now),
    env.DB.prepare('DELETE FROM login_attempts WHERE bucket < ?').bind(bucket - 2),
  ])
}
