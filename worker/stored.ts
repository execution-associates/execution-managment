import { Schema } from 'effect'
import { MailMessage } from '../src/contracts'

// These schemas describe JSON as stored, not transformations. Validate without
// rebuilding records: the pre-migration TikTok lease and idempotency key include
// the precise property order of the persisted audience settings.
export function parseStored<A>(schema: Schema.Schema<A>) {
  const valid = Schema.is(schema)
  return (text: string): A => {
    const parsed: unknown = JSON.parse(text)
    if (!valid(parsed)) throw new Error('Invalid persisted CRM record.')
    return parsed
  }
}

// The column is authoritative. Legacy messages and synthetic workflow rows can
// omit the read flag from the payload.
export const StoredMail = Schema.Struct({ ...MailMessage.fields, read: Schema.optional(Schema.Boolean) })
