import { HttpError } from './http'
import type { FieldType, FieldValue } from '../src/collections-model'
import type { Context, StoredField } from './collections-store'

const limits: Partial<Record<FieldType, number>> = { longText: 20_000, url: 2_000, email: 254, phone: 60 }

export function cleanText(value: unknown, name: string, max: number, required = false) {
  if (typeof value !== 'string' || value.length > max || value.includes('\0') || !value.isWellFormed())
    throw new HttpError(400, `${name} must be text of up to ${max} characters.`)
  const text = value.trim()
  if (required && !text) throw new HttpError(400, `Enter ${name}.`)
  return text
}
export function cleanDate(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return
  const time = Date.parse(value + 'T00:00:00Z')
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(value) ? value : undefined
}
export function cleanDatetime(value: unknown) {
  // An explicit offset avoids guessing the server's time zone.
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)$/.test(value) ||
    !cleanDate(value.slice(0, 10))
  )
    return
  const time = Date.parse(value)
  const iso = Number.isNaN(time) ? '' : new Date(time).toISOString()
  return iso.length === 24 ? iso : undefined
}
export const activeMember = (ctx: Context, id: unknown) =>
  typeof id === 'string' && ctx.auth.state.workspace.members.some((m) => m.id === id && m.active)

/** Returns the value to store, or null when the field is cleared. */
export function cleanValue(ctx: Context, field: StoredField, value: unknown): FieldValue {
  if (value === null || value === '' || (Array.isArray(value) && !value.length)) return null
  const fail = (hint: string) => new HttpError(400, `${field.name}: ${hint}`)
  switch (field.type) {
    case 'number':
    case 'currency':
      if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1e15)
        throw fail('enter a number.')
      return value
    case 'boolean':
      if (typeof value !== 'boolean') throw fail('use true or false.')
      return value
    case 'date': {
      const date = cleanDate(value)
      if (!date) throw fail('use a date such as 2026-01-31.')
      return date
    }
    case 'datetime': {
      const date = cleanDatetime(value)
      if (!date) throw fail('use a time with a zone such as 2026-01-31T09:00:00Z.')
      return date
    }
    case 'select':
      if (!field.config.options?.some((o) => o.value === value)) throw fail('choose a listed option.')
      return value as string
    case 'multiSelect': {
      if (!Array.isArray(value) || value.length > 200) throw fail('choose listed options.')
      const chosen = new Set(value)
      const known = (field.config.options ?? []).map((o) => o.value).filter((v) => chosen.has(v))
      if (known.length !== chosen.size) throw fail('choose listed options.')
      return known
    }
    case 'member':
      if (!activeMember(ctx, value)) throw fail('choose an active team member.')
      return value as string
    case 'link':
      throw fail('change linked items through links.')
    default: {
      const text = cleanText(value, field.name, limits[field.type] ?? 1_000)
      if (!text) return null
      if (field.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text))
        throw fail('enter a valid email.')
      if (field.type === 'phone' && (!/\d/.test(text) || !/^[\d\s().,+#*x/-]+$/i.test(text)))
        throw fail('enter a valid phone number.')
      if (field.type === 'url') {
        // Only web links, so a stored value can never be a script URL.
        if (!/^https?:\/\//i.test(text) || !URL.canParse(text))
          throw fail('enter a link starting with https://.')
      }
      return text
    }
  }
}
