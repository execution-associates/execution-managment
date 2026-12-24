import type { FieldKind, SignEvent, SignStatus } from '../src/signing'
import { fileObject } from './file-catalog'
import { HttpError, readBoundedStream, toHex } from './http'
import type { Env } from './platform'

export const maxSignBytes = 10 * 1024 * 1024
export interface RequestRow {
  id: string
  owner_id: string
  title: string
  message: string
  status: SignStatus
  revision: string
  ordered: number
  shared: number
  days: number
  contact_id: string
  deal_id: string
  source_name: string
  source_hash: string
  blob_id: string
  size: number
  hash: string
  pages: string
  notes: string
  created_at: number
  sent_at: number | null
  expires_at: number | null
  closed_at: number | null
  final_file_id: string | null
  final_hash: string | null
  final_size: number | null
}
export interface SignerRow {
  id: string
  request_id: string
  position: number
  name: string
  email: string
  viewed_at: number | null
  consented_at: number | null
  signed_at: number | null
  declined_at: number | null
  signed_name: string | null
  signed_title: string | null
  signed_date: string | null
  mark: string | null
}
export interface FieldRow {
  id: string
  signer_id: string
  kind: FieldKind
  page: number
  x: number
  y: number
  w: number
  h: number
}
export async function sha256(bytes: Uint8Array) {
  return toHex(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>))
}
// Every read proves the stored bytes are the ones recorded. A changed file is never shown or signed.
export async function readSignBlob(env: Env, id: string, hash: string, isFile = false) {
  let blob = id
  if (isFile) {
    const row = await env.DB.prepare('SELECT coalesce(blob_id,id) AS blob FROM workspace_files WHERE id=?')
      .bind(id)
      .first<{ blob: string }>()
    if (!row) throw new HttpError(404, 'The signed copy is unavailable.')
    blob = row.blob
  }
  const object = await fileObject(env, blob)
  if (!object || !('body' in object)) throw new HttpError(404, 'The document is unavailable.')
  const bytes = new Uint8Array(await readBoundedStream(object.body, maxSignBytes * 3))
  if ((await sha256(bytes)) !== hash)
    throw new HttpError(409, 'The stored document no longer matches its record. Ask the sender to check it.')
  return bytes
}
export const signersOf = async (env: Env, id: string) =>
  (
    await env.DB.prepare('SELECT * FROM sign_signers WHERE request_id=? ORDER BY position')
      .bind(id)
      .all<SignerRow>()
  ).results
export const fieldsOf = async (env: Env, id: string) =>
  (
    await env.DB.prepare('SELECT * FROM sign_fields WHERE request_id=? ORDER BY page,y,x')
      .bind(id)
      .all<FieldRow>()
  ).results
export const eventsOf = async (env: Env, id: string) =>
  (
    await env.DB.prepare(
      'SELECT id,signer_id AS signerId,kind,at,ip,agent,detail FROM sign_events WHERE request_id=? ORDER BY id',
    )
      .bind(id)
      .all<SignEvent>()
  ).results

const internal =
  /^(?:local$|::1$|::ffff:127\.|127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|169\.254\.|f[cd][\da-f]{2}:|fe80:)/i
export function visitor(request: Request) {
  const ip = (request.headers.get('cf-connecting-ip') ?? '').slice(0, 64)
  // Behind an undeclared proxy the VM only sees that proxy. Record nothing over a wrong address.
  return {
    ip: internal.test(ip) ? '' : ip,
    agent: (request.headers.get('user-agent') ?? '').replace(/[^\x20-\x7e]/g, '').slice(0, 300),
  }
}
export function addEvent(
  env: Env,
  event: {
    requestId: string
    signerId?: string | null
    kind: string
    request?: Request
    detail?: string
    at?: number
  },
  when: { sql: string; params: (string | number)[] },
) {
  const { ip, agent } = event.request ? visitor(event.request) : { ip: '', agent: '' }
  return env.DB.prepare(
    `INSERT INTO sign_events(request_id,signer_id,kind,at,ip,agent,detail) SELECT ?,?,?,?,?,?,? WHERE ${when.sql}`,
  ).bind(
    event.requestId,
    event.signerId ?? null,
    event.kind,
    event.at ?? Date.now(),
    ip,
    agent,
    event.detail ?? '',
    ...when.params,
  )
}
// Later statements in a batch run only when the first one changed the request.
export const atRevision = (id: string, revision: string) => ({
  sql: 'EXISTS(SELECT 1 FROM sign_requests WHERE id=? AND revision=?)',
  params: [id, revision],
})
