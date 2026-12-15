import { decodeMetadata, emailHeaders, hashEmail, maxEmailBytes, signEmail } from './email-signature'
import { storeInboundEmail } from './files'
import { equalDigest, HttpError, readBody } from './http'
import type { Env } from './platform'

export async function inboundRoute(request: Request, env: Env) {
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST.')
  const secret = env.INBOUND_EMAIL_SECRET
  if (
    !secret ||
    secret.length < 32 ||
    secret === env.ADMIN_TOKEN ||
    secret === env.MCP_TOKEN ||
    secret === env.DEV_TOKEN
  ) {
    throw new HttpError(404, 'Inbound email relay is unavailable.')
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
    throw invalid()
  if (!equalDigest(signature, await signEmail(secret, timestamp, metadata, payloadHash))) throw invalid()
  const fields = decodeMetadata(metadata)
  if (!fields) throw new HttpError(400, 'Invalid email relay metadata.')
  const raw = await readBody(request, maxEmailBytes)
  if (!equalDigest(payloadHash, await hashEmail(raw))) throw invalid()
  await storeInboundEmail(env, fields, raw)
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } })
}
