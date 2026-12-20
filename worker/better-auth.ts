import { betterAuth, type Auth, type BetterAuthOptions } from 'better-auth'
import { createAuthEndpoint } from 'better-auth/api'
import { setSessionCookie } from 'better-auth/cookies'
import { Effect } from 'effect'
import type { Member } from '../src/model'
import { attempt, query, type RequestError } from './effects'
import { HttpError } from './http'
import type { Env } from './platform'

// Only a successful CRM credential transaction or a verified Access grant can
// construct this. The Better Auth API below is server-only, never a catch-all
// handler: there is no public sign-up, user edit or session minting endpoint.
type Grant = { member: Member; hash: string; expiresAt: Date; identity?: { issuer: string; subject: string } }

function options(origin: string, grant?: Grant) {
  return {
    baseURL: origin,
    basePath: '/api/auth',
    user: { modelName: 'auth_user' },
    account: { modelName: 'auth_account', accountLinking: { enabled: false } },
    verification: { modelName: 'auth_verification' },
    session: {
      modelName: 'auth_session',
      disableSessionRefresh: true,
      additionalFields: { crmHash: { type: 'string', input: false, required: true } },
    },
    advanced: {
      // Replace the old cookie in place so signing in or out switches exactly one identity.
      useSecureCookies: false,
      cookies: {
        session_token: {
          name: 'execution_session',
          attributes: {
            secure: origin.startsWith('https://'),
            sameSite: 'strict',
            httpOnly: true,
            path: '/',
          },
        },
      },
    },
    telemetry: { enabled: false },
    plugins: [
      {
        id: 'crm-membership',
        endpoints: {
          issueMemberSession: createAuthEndpoint('/member-session', { method: 'POST' }, async (ctx) => {
            if (!grant) throw new Error('Missing CRM grant')
            const adapter = ctx.context.internalAdapter
            const user = await adapter.findUserById(grant.member.id)
            if (!user || user.email !== grant.member.email.trim().toLowerCase())
              throw new Error('Membership changed')
            const session = await adapter.createSession(
              user.id,
              false,
              {
                crmHash: grant.hash,
                expiresAt: grant.expiresAt,
              },
              true,
            )
            await setSessionCookie(ctx, { user, session }, false, {
              maxAge: Math.max(0, Math.floor((grant.expiresAt.getTime() - Date.now()) / 1000)),
            })
            return ctx.json({ ok: true })
          }),
        },
      },
    ],
  } satisfies BetterAuthOptions
}

type Options = ReturnType<typeof options>
// Alchemy owns the database and secret bindings on Workers. Only the public
// session API is shared with the Node host, not the underlying options object.
export type AuthFactory = (
  config: Options,
  secret: string,
  database: D1Database,
) => Effect.Effect<Pick<Auth<Options>, 'api'>>
const nativeAuth: AuthFactory = (config, secret, database) =>
  Effect.sync(() => betterAuth({ ...config, secret, database }))

export interface Sessions {
  readonly read: Effect.Effect<{ hash: string; memberId: string } | undefined, RequestError>
  readonly issue: (grant: Grant) => Effect.Effect<string, RequestError>
  readonly end: Effect.Effect<void, RequestError>
}

export function sessions(env: Env, request: Request): Sessions | undefined {
  const secret = env.BETTER_AUTH_SECRET
  if (!secret) return undefined
  const origin = env.PUBLIC_URL ? new URL(env.PUBLIC_URL).origin : new URL(request.url).origin
  const make = (grant?: Grant) =>
    Effect.gen(function* () {
      if (secret.length < 32) return yield* new HttpError(503, 'Configure the session signing key.')
      return yield* (env.authFactory ?? nativeAuth)(options(origin, grant), secret, env.DB)
    })
  return {
    read: Effect.gen(function* () {
      const auth = yield* make()
      const session = yield* attempt(() =>
        auth.api.getSession({ headers: request.headers, query: { disableRefresh: true } }),
      )
      return session ? { hash: session.session.crmHash, memberId: session.user.id } : undefined
    }),
    issue: (grant: Grant) =>
      Effect.gen(function* () {
        const { member, hash, identity } = grant
        const email = member.email.trim().toLowerCase()
        const now = new Date().toISOString()
        // The membership grant is already committed with its session/credential
        // guards. Do not link a stale grant after an address change or revocation.
        const written = yield* query(() =>
          env.DB.prepare(
            `INSERT INTO auth_user(id,name,email,emailVerified,createdAt,updatedAt)
        SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM member_sessions WHERE token_hash=? AND member_id=?
          AND member_email=? AND revoked_at IS NULL AND expires_at>?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name, updatedAt=excluded.updatedAt
        WHERE auth_user.email=excluded.email`,
          )
            .bind(member.id, member.name, email, 0, now, now, hash, member.id, email, now)
            .run(),
        )
        if (!written.meta.changes) return yield* new HttpError(401, 'Membership changed. Sign in again.')
        if (identity) {
          const provider = 'cloudflare:' + identity.issuer
          const linked = yield* query(() =>
            env.DB.batch([
              env.DB.prepare(
                `INSERT OR IGNORE INTO auth_account(id,accountId,providerId,userId,createdAt,updatedAt)
            SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM auth_user WHERE id=? AND email=?)`,
              ).bind(crypto.randomUUID(), identity.subject, provider, member.id, now, now, member.id, email),
              env.DB.prepare(
                `UPDATE auth_user SET emailVerified=1 WHERE id=? AND email=? AND EXISTS
            (SELECT 1 FROM auth_account WHERE providerId=? AND accountId=? AND userId=?)`,
              ).bind(member.id, email, provider, identity.subject, member.id),
            ]),
          )
          if (!linked[1].meta.changes)
            return yield* new HttpError(403, 'Cloudflare identity does not match this member.')
        }
        const auth = yield* make(grant)
        const response = yield* attempt(() =>
          auth.api.issueMemberSession({ headers: request.headers, asResponse: true }),
        )
        const cookie = response.headers.get('set-cookie')
        if (!response.ok || !cookie) return yield* new HttpError(503, 'Could not create a sign-in session.')
        return cookie
      }),
    end: Effect.gen(function* () {
      const auth = yield* make()
      yield* attempt(() => auth.api.signOut({ headers: request.headers }))
    }),
  }
}
