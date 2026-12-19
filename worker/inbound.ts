import { Effect } from 'effect'
import * as Fx from './effects'
import { decodeMetadata, emailHeaders, hashEmail, maxEmailBytes, signEmail } from './email-signature'
import { storeInboundEmail } from './files'
import { equalDigest, HttpError, readBody } from './http'
import type { Env } from './platform'

export function inboundRoute(request: Request, env: Env) {
  return Effect.gen(function* () {
    if (request.method !== 'POST') return yield* new HttpError(405, 'Use POST.')
    const secret = env.INBOUND_EMAIL_SECRET
    if (
      !secret ||
      secret.length < 32 ||
      secret === env.ADMIN_TOKEN ||
      secret === env.MCP_TOKEN ||
      secret === env.DEV_TOKEN
    ) {
      return yield* new HttpError(404, 'Inbound email relay is unavailable.')
    }
    const timestamp = request.headers.get(emailHeaders.timestamp) ?? ''
    const metadata = request.headers.get(emailHeaders.metadata) ?? ''
    const payloadHash = request.headers.get(emailHeaders.hash) ?? ''
    const signature = request.headers.get(emailHeaders.signature) ?? ''
    const invalid = () => new HttpError(401, 'Invalid email relay signature.')
    if (
      !/^\d{13}$/.test(timestamp) ||
      Math.abs(Date.now() - Number(timestamp)) > 5 * 60_000 ||
      metadata.length > 16_000 ||
      !/^[a-f0-9]{64}$/.test(payloadHash) ||
      !/^[a-f0-9]{64}$/.test(signature)
    )
      return yield* invalid()
    if (!equalDigest(signature, yield* Fx.wait(signEmail(secret, timestamp, metadata, payloadHash))))
      return yield* invalid()
    const fields = decodeMetadata(metadata)
    if (!fields) return yield* new HttpError(400, 'Invalid email relay metadata.')
    const raw = yield* Fx.wait(readBody(request, maxEmailBytes))
    if (!equalDigest(payloadHash, yield* Fx.wait(hashEmail(raw)))) return yield* invalid()
    yield* storeInboundEmail(env, fields, raw)
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } })
  })
}
