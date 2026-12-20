import * as Contracts from '../src/contracts'
import { Effect } from 'effect'
import * as Fx from './effects'
import { Login } from '../src/protocol'
import { Snapshot, type Member } from '../src/model'
import { adminId } from './access'
import { verifiedIdentity } from './cloudflare-access'
import {
  digest,
  equalDigest,
  HttpError,
  reply,
  matchesSecret,
  newToken,
  readJsonObject,
  requiredText,
  toHex,
} from './http'
import {
  initializeWorkspaceEffect,
  type AuthContext,
  type Env,
  loadWorkspace,
  fullSnapshotEffect,
} from './platform'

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

function presentedSession(request: Request, env: Env) {
  const pair = request.headers
    .get('Cookie')
    ?.split(';')
    .map((value) => value.trim())
    .find((value) => value.startsWith(`${sessionCookie}=`))
  const token = pair?.slice(sessionCookie.length + 1)
  if (!token) return Effect.succeed(undefined)
  // Old cookies survive an upgrade only for the remaining lifetime of their
  // existing database grant. Signed Better Auth cookies never fall back to it.
  if (tokenPattern.test(token))
    return Fx.attempt(() => digest(token)).pipe(Effect.map((hash) => ({ hash, memberId: undefined })))
  return env.sessions?.read ?? Effect.succeed(undefined)
}

export function authenticate(request: Request, env: Env): Effect.Effect<AuthContext, Fx.RequestError> {
  return Effect.gen(function* () {
    const presented = yield* presentedSession(request, env)
    if (!presented) return yield* new HttpError(401, 'Sign in to continue.')
    const sessionHash = presented.hash
    const now = new Date().toISOString()
    const [session, state] = yield* Effect.all(
      [
        Fx.query(() =>
          env.DB.prepare(
            `SELECT member_id, member_email FROM member_sessions
      WHERE token_hash = ? AND expires_at > ? AND revoked_at IS NULL`,
          )
            .bind(sessionHash, now)
            .first<{ member_id: string; member_email: string }>(),
        ),
        loadWorkspace().pipe(Effect.provideService(Fx.Bindings, env)),
      ],
      { concurrency: 2 },
    )
    const member = state?.workspace.members.find(
      (row) => row.id === session?.member_id && row.active && memberEmail(row) === session.member_email,
    )
    if (!state || !member || (presented.memberId && member.id !== presented.memberId))
      return yield* new HttpError(401, 'Your session has expired. Sign in again.')
    return { member, state, sessionHash }
  })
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

function checkAttempts(env: Env, request: Request, email: string) {
  return Effect.gen(function* () {
    const client = request.headers.get('CF-Connecting-IP') ?? 'unknown'
    const bucket = Math.floor(Date.now() / (15 * 60 * 1000))
    const key = yield* Fx.wait(digest(email ? `${client}\n${email}` : client))
    const attempt = yield* Fx.query(() =>
      env.DB.prepare(
        `INSERT INTO login_attempts (key, bucket) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET attempts = CASE WHEN bucket = excluded.bucket THEN attempts + 1 ELSE 1 END,
      bucket = excluded.bucket RETURNING attempts`,
      )
        .bind(key, bucket)
        .first<{ attempts: number }>(),
    )
    if ((attempt?.attempts ?? 0) > 24)
      return yield* new HttpError(429, 'Too many sign-in attempts. Try again in 15 minutes.')
  })
}

function passphraseHash(passphrase: string, salt: string) {
  return Effect.gen(function* () {
    const encoder = new TextEncoder()
    const key = yield* Fx.wait(
      crypto.subtle.importKey('raw', encoder.encode(passphrase), 'PBKDF2', false, ['deriveBits']),
    )
    const hash = yield* Fx.wait(
      crypto.subtle.deriveBits(
        { name: 'PBKDF2', hash: 'SHA-256', salt: encoder.encode(salt), iterations: 100_000 },
        key,
        256,
      ),
    )
    return toHex(hash)
  })
}

interface Credential {
  salt: string
  passphrase_hash: string
}

export const cloudflareLogin = Effect.fn('Auth.cloudflare')(function* (request: Request, env: Env) {
  if (!env.sessions) return yield* new HttpError(404, 'Cloudflare sign-in is not configured.')
  const identity = yield* verifiedIdentity(request, env)
  const state = yield* loadWorkspace().pipe(Effect.provideService(Fx.Bindings, env))
  const member = state?.workspace.members.find((m) => m.active && memberEmail(m) === identity.email)
  if (!state || !member)
    return yield* new HttpError(403, 'This Cloudflare account has no active workspace membership.')
  const now = new Date().toISOString()
  const expiresAt = new Date(Math.min(identity.expiresAt, Date.now() + sessionLifetime * 1000))
  const hash = yield* Fx.attempt(() => digest(newToken()))
  const inserted = yield* Fx.query(() =>
    env.DB.prepare(
      `INSERT INTO member_sessions(token_hash,member_id,member_email,created_at,expires_at)
     SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM workspace_state WHERE id=1 AND revision=?)`,
    )
      .bind(hash, member.id, identity.email, now, expiresAt.toISOString(), state.revision)
      .run(),
  )
  if (!inserted.meta.changes) return yield* new HttpError(409, 'The workspace changed. Sign in again.')
  const signed = yield* env.sessions
    .issue({ member, hash, expiresAt, identity })
    .pipe(
      Effect.tapError(() =>
        Fx.query(() => env.DB.prepare('DELETE FROM member_sessions WHERE token_hash=?').bind(hash).run()),
      ),
    )
  return yield* reply(
    Snapshot,
    yield* fullSnapshotEffect(state, member).pipe(Effect.provideService(Fx.Bindings, env)),
    200,
    { 'Set-Cookie': signed },
  )
})

export function login(request: Request, env: Env) {
  return Effect.gen(function* () {
    // Earlier clients may send additional form fields. Only the declared
    // credential fields participate in authentication.
    const input = yield* Fx.body(Login, request, undefined, 'ignore')
    // Accept the previous release's two-password form only with its original grant.
    const legacyForm = input.setupPassword !== undefined
    let attempt = legacyForm
      ? input.setupPassword.trim()
      : typeof input.token === 'string'
        ? input.token.trim()
        : ''
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase().slice(0, 320) : ''
    const passphrase = typeof input.passphrase === 'string' ? input.passphrase : ''
    if (attempt.length > 256 || passphrase.length > 512)
      return yield* new HttpError(400, 'The credential is too long.')
    if (!attempt && (legacyForm || !email || !passphrase))
      return yield* new HttpError(400, 'Enter an access token or your email and passphrase.')
    yield* checkAttempts(env, request, attempt ? '' : email)

    const now = new Date().toISOString()
    const expires = deadline(now, sessionLifetime)
    const sessionToken = newToken()
    const sessionHash = yield* Fx.wait(digest(sessionToken))
    const signInCookie = (member: Member) =>
      env.sessions
        ? env.sessions.issue({ member, hash: sessionHash, expiresAt: new Date(expires) })
        : Effect.succeed(cookie(request, env, sessionToken, sessionLifetime))
    const adminMatch =
      !legacyForm &&
      attempt &&
      (((env.ADMIN_TOKEN?.length ?? 0) >= 32 && (yield* Fx.wait(matchesSecret(attempt, env.ADMIN_TOKEN)))) ||
        (localDev(request, env) && (yield* Fx.wait(matchesSecret(attempt, env.DEV_TOKEN)))))
    if (adminMatch) {
      const state = yield* initializeWorkspaceEffect().pipe(Effect.provideService(Fx.Bindings, env))
      const member = state.workspace.members.find(
        (row) => row.id === adminId && row.active && row.role === 'admin',
      )
      if (!member) return yield* new HttpError(409, 'The administrator account is unavailable.')
      yield* Fx.query(() =>
        env.DB.prepare(
          `INSERT INTO member_sessions (token_hash, member_id, member_email, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?)`,
        )
          .bind(sessionHash, member.id, memberEmail(member), now, expires)
          .run(),
      )
      return yield* reply(
        Snapshot,
        yield* fullSnapshotEffect(state, member).pipe(Effect.provideService(Fx.Bindings, env)),
        200,
        {
          'Set-Cookie': yield* signInCookie(member),
        },
      )
    }

    const invalid = () =>
      new HttpError(
        401,
        attempt ? 'The sign-in credential is invalid or has expired.' : 'Check your email and password.',
      )
    let state = yield* loadWorkspace().pipe(Effect.provideService(Fx.Bindings, env))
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
        equalDigest(
          match[2],
          yield* Fx.wait(digest(JSON.stringify([version, address.origin, email, candidate]))),
        ) &&
        !(yield* Fx.query(() =>
          env.DB.prepare('SELECT 1 FROM member_credentials WHERE member_id=?').bind(adminId).first(),
        ))
      ) {
        if (legacyForm && (passphrase.length < 16 || passphrase.trim() === candidate))
          return yield* new HttpError(400, 'Choose a different password of at least 16 characters.')
        first = true
        legacyExpiry = typeof version === 'number' ? version : 0
        attempt = candidate
        state ??= yield* initializeWorkspaceEffect().pipe(
          Effect.provideService(Fx.Bindings, { ...env, ADMIN_EMAIL: email }),
        )
      }
    }
    if (!state || (legacyForm && !first)) return yield* invalid()
    if (first && (state.workspace.setupComplete || state.revision !== 0)) return yield* invalid()

    if (attempt) {
      if (!tokenPattern.test(attempt)) return yield* invalid()
      const tokenHash = first ? yield* Fx.wait(digest(sessionHash)) : yield* Fx.wait(digest(attempt))
      const invitation = first
        ? { id: 'initial-owner', member_id: adminId, member_email: email }
        : yield* Fx.query(() =>
            env.DB.prepare(
              `SELECT id, member_id, member_email FROM member_invites WHERE token_hash = ?
      AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?`,
            )
              .bind(tokenHash, now)
              .first<{ id: string; member_id: string; member_email: string }>(),
          )
      const member = state.workspace.members.find(
        (row) =>
          row.id === invitation?.member_id && row.active && memberEmail(row) === invitation.member_email,
      )
      if (!member || !invitation || (first && member.role !== 'admin')) return yield* invalid()
      if (passphrase.length < 16)
        return yield* new HttpError(400, 'Use a passphrase of at least 16 characters.')
      const salt = newToken()
      const hash = yield* passphraseHash(passphrase, salt)
      // Claim the first sign-in once, in the same transaction as password and session creation.
      // The fixed id also prevents a second setup file from replacing an existing credential.
      if (legacyExpiry && legacyExpiry <= Date.now()) return yield* invalid()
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
        env.DB.prepare(
          `INSERT INTO member_sessions (token_hash, member_id, member_email, created_at, expires_at)
      SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM member_invites WHERE id = ? AND used_session_hash = ?)`,
        ).bind(sessionHash, member.id, memberEmail(member), now, expires, invitation.id, sessionHash),
      ]
      const [result] = yield* Fx.query(() => env.DB.batch(statements))
      if (result.meta.changes !== 1) return yield* invalid()
      return yield* reply(
        Snapshot,
        yield* fullSnapshotEffect(state, member).pipe(Effect.provideService(Fx.Bindings, env)),
        200,
        {
          'Set-Cookie': yield* signInCookie(member),
        },
      )
    }

    const member = state.workspace.members.find((row) => row.active && memberEmail(row) === email)
    const credential = member
      ? yield* Fx.query(() =>
          env.DB.prepare(
            `SELECT salt, passphrase_hash FROM member_credentials WHERE member_id = ? AND member_email = ?`,
          )
            .bind(member.id, email)
            .first<Credential>(),
        )
      : null
    const hash = yield* passphraseHash(passphrase, credential?.salt ?? 'unavailable-account')
    if (!member || !credential || !equalDigest(hash, credential.passphrase_hash)) return yield* invalid()
    const inserted = yield* Fx.query(() =>
      env.DB.prepare(
        `INSERT INTO member_sessions (token_hash, member_id, member_email, created_at, expires_at)
    SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM member_credentials WHERE member_id = ? AND passphrase_hash = ?)
      AND EXISTS (SELECT 1 FROM workspace_state WHERE id = 1 AND revision = ?)`,
      )
        .bind(sessionHash, member.id, email, now, expires, member.id, hash, state.revision)
        .run(),
    )
    if (inserted.meta.changes !== 1) return yield* invalid()
    return yield* reply(
      Snapshot,
      yield* fullSnapshotEffect(state, member).pipe(Effect.provideService(Fx.Bindings, env)),
      200,
      {
        'Set-Cookie': yield* signInCookie(member),
      },
    )
  })
}

export function changePassword(request: Request, env: Env, auth: AuthContext) {
  return Effect.gen(function* () {
    if (request.method !== 'POST') return yield* new HttpError(405, 'Use POST.')
    const { currentPassword, newPassword } = yield* Fx.wait(readJsonObject(request))
    if (typeof currentPassword !== 'string' || !currentPassword || currentPassword.length > 512)
      return yield* new HttpError(400, 'Enter your current password.')
    if (
      typeof newPassword !== 'string' ||
      newPassword.trim().length < 16 ||
      newPassword.length > 512 ||
      newPassword === currentPassword
    )
      return yield* new HttpError(400, 'Choose a different password of 16 to 512 characters.')
    const email = memberEmail(auth.member)
    yield* checkAttempts(env, request, email)
    const credential = yield* Fx.query(() =>
      env.DB.prepare(
        'SELECT salt, passphrase_hash FROM member_credentials WHERE member_id=? AND member_email=?',
      )
        .bind(auth.member.id, email)
        .first<Credential>(),
    )
    if (!credential)
      return yield* new HttpError(
        403,
        'This account uses a host access token. Manage it with your deployment operator.',
      )
    if (!equalDigest(yield* passphraseHash(currentPassword, credential.salt), credential.passphrase_hash))
      return yield* new HttpError(403, 'Check your current password.')
    const salt = newToken()
    const hash = yield* passphraseHash(newPassword, salt)
    const now = new Date().toISOString()
    const [updated] = yield* Fx.query(() =>
      env.DB.batch([
        env.DB.prepare(
          'UPDATE member_credentials SET salt=?,passphrase_hash=? WHERE member_id=? AND member_email=? AND passphrase_hash=? AND EXISTS (SELECT 1 FROM member_sessions WHERE token_hash=? AND revoked_at IS NULL AND expires_at>?)',
        ).bind(salt, hash, auth.member.id, email, credential.passphrase_hash, auth.sessionHash, now),
        env.DB.prepare(
          'UPDATE member_sessions SET revoked_at=? WHERE member_id=? AND token_hash<>? AND revoked_at IS NULL AND EXISTS (SELECT 1 FROM member_credentials WHERE member_id=? AND passphrase_hash=?)',
        ).bind(now, auth.member.id, auth.sessionHash, auth.member.id, hash),
      ]),
    )
    if (updated.meta.changes !== 1)
      return yield* new HttpError(409, 'Your sign-in changed. Sign in again before changing your password.')
    return yield* reply(Contracts.Ok, { ok: true })
  })
}

export function logout(request: Request, env: Env) {
  return Effect.gen(function* () {
    const presented = yield* presentedSession(request, env)
    const hash = presented?.hash
    if (hash)
      yield* Fx.query(() =>
        env.DB.prepare(
          'UPDATE member_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL',
        )
          .bind(new Date().toISOString(), hash)
          .run(),
      )
    if (presented?.memberId && env.sessions) yield* env.sessions.end
    return new Response(null, {
      status: 204,
      headers: { 'Set-Cookie': cookie(request, env, '', 0), 'Cache-Control': 'no-store' },
    })
  })
}

export function createInvite(request: Request, env: Env, auth: AuthContext) {
  return Effect.gen(function* () {
    yield* Fx.validate(requireAdmin, auth)
    const input = yield* Fx.wait(readJsonObject(request))
    const memberId = yield* Fx.validate(requiredText, input.memberId, 'member ID', 100)
    const member = auth.state.workspace.members.find((row) => row.id === memberId && row.active)
    if (!member || member.id === adminId || !memberEmail(member))
      return yield* new HttpError(404, 'The active team member was not found.')

    const id = crypto.randomUUID()
    const token = newToken()
    const now = new Date().toISOString()
    const expiresAt = deadline(now, inviteLifetime)
    const tokenHash = yield* Fx.wait(digest(token))
    const [, inserted] = yield* Fx.query(() =>
      env.DB.batch([
        env.DB.prepare(
          `UPDATE member_invites SET revoked_at = ? WHERE member_id = ? AND used_at IS NULL AND revoked_at IS NULL
      AND EXISTS (SELECT 1 FROM workspace_state WHERE id = 1 AND revision = ?)`,
        ).bind(now, memberId, auth.state.revision),
        env.DB.prepare(
          `INSERT INTO member_invites (id, token_hash, member_id, member_email, created_by, created_at, expires_at)
      SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM workspace_state WHERE id = 1 AND revision = ?)`,
        ).bind(
          id,
          tokenHash,
          memberId,
          memberEmail(member),
          auth.member.id,
          now,
          expiresAt,
          auth.state.revision,
        ),
      ]),
    )
    if (inserted.meta.changes !== 1) return yield* new HttpError(409, 'The workspace changed. Try again.')
    return yield* reply(Contracts.InvitationResult, { id, token, expiresAt }, 201)
  })
}

export function listInvites(env: Env, auth: AuthContext) {
  return Effect.gen(function* () {
    yield* Fx.validate(requireAdmin, auth)
    const result = yield* Fx.query(() =>
      env.DB.prepare(
        `SELECT id, member_id AS memberId, created_by AS createdBy, created_at AS createdAt,
    expires_at AS expiresAt, used_at AS usedAt, revoked_at AS revokedAt FROM member_invites ORDER BY created_at DESC LIMIT 250`,
      ).all<Contracts.Invitation>(),
    )
    return yield* reply(Contracts.InvitesResult, { invites: result.results })
  })
}

export function revokeInvite(id: string, env: Env, auth: AuthContext) {
  return Effect.gen(function* () {
    yield* Fx.validate(requireAdmin, auth)
    yield* Fx.query(() =>
      env.DB.prepare(
        'UPDATE member_invites SET revoked_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL',
      )
        .bind(new Date().toISOString(), id)
        .run(),
    )
    return new Response(null, { status: 204 })
  })
}

export function revokeSessions(memberId: string, env: Env, auth: AuthContext) {
  return Effect.gen(function* () {
    yield* Fx.validate(requireAdmin, auth)
    yield* Fx.query(() =>
      env.DB.batch([
        env.DB.prepare(
          'UPDATE member_sessions SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL',
        ).bind(new Date().toISOString(), memberId),
        env.DB.prepare(
          'UPDATE member_mcp SET token_hash=NULL,issued_at=NULL,pending=NULL,version=? WHERE member_id=?',
        ).bind(crypto.randomUUID(), memberId),
      ]),
    )
    return new Response(null, { status: 204 })
  })
}

export function pruneAuth(env: Env) {
  return Effect.gen(function* () {
    const now = new Date().toISOString()
    const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString()
    const bucket = Math.floor(Date.now() / (15 * 60 * 1000))
    yield* Fx.query(() =>
      env.DB.batch([
        env.DB.prepare('DELETE FROM member_sessions WHERE expires_at < ? OR revoked_at < ?').bind(
          now,
          cutoff,
        ),
        env.DB.prepare('DELETE FROM login_attempts WHERE bucket < ?').bind(bucket - 2),
      ]),
    )
  })
}
