import { Effect, Schema } from 'effect'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { HttpError } from './http'
import type { Env } from './platform'

const Claims = Schema.Struct({
  type: Schema.Literal('app'),
  email: Schema.String.check(Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/), Schema.isMaxLength(320)),
  sub: Schema.String.check(Schema.isMinLength(1)),
  exp: Schema.Int,
})

export function accessConfig(env: Env) {
  const team = env.ACCESS_TEAM_DOMAIN?.trim().toLowerCase()
  const audience = env.ACCESS_AUD?.trim()
  if (
    !team ||
    !/^[a-z0-9][a-z0-9-]*\.cloudflareaccess\.com$/.test(team) ||
    !audience ||
    !env.PUBLIC_URL?.startsWith('https://') ||
    !env.BETTER_AUTH_SECRET ||
    env.BETTER_AUTH_SECRET.length < 32
  )
    return null
  return { issuer: `https://${team}`, audience, origin: new URL(env.PUBLIC_URL).origin }
}

/** The edge's email header and the browser's request body are not proof of identity. */
export const verifiedIdentity = Effect.fn('Access.verify')(function* (request: Request, env: Env) {
  const config = accessConfig(env)
  if (!config) return yield* new HttpError(404, 'Cloudflare sign-in is not configured.')
  if (new URL(request.url).origin !== config.origin || request.headers.get('origin') !== config.origin)
    return yield* new HttpError(403, 'Sign in from the configured CRM address.')
  const assertion = request.headers.get('cf-access-jwt-assertion')
  const denied = () =>
    new HttpError(401, 'Cloudflare could not confirm your identity. Reload and sign in again.')
  if (!assertion) return yield* denied()
  const { issuer, audience } = config
  // A request-local key set avoids sharing in-flight fetches across Worker invocations.
  const keys = createRemoteJWKSet(new URL('/cdn-cgi/access/certs', issuer), { timeoutDuration: 5000 })
  const { payload } = yield* Effect.tryPromise({
    try: () =>
      jwtVerify(assertion, keys, {
        issuer,
        audience,
        algorithms: ['RS256'],
        requiredClaims: ['exp', 'sub', 'email'],
      }),
    catch: denied,
  })
  const claims = yield* Schema.decodeUnknownEffect(Claims)(payload).pipe(Effect.mapError(denied))
  return { email: claims.email.toLowerCase(), subject: claims.sub, issuer, expiresAt: claims.exp * 1000 }
})
