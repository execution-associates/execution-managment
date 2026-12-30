import type { Contact } from './model'
import { tagList, contactMatches } from './crm-data'

export const fields = {
  phone: 'Phone',
  email: 'Email',
  name: 'Name',
  company: 'Company',
  notes: 'Notes',
  tag: 'Tag',
  emailConsent: 'Email consent',
  smsConsent: 'SMS consent',
}
export const labels = {
  present: 'is not blank',
  blank: 'is blank',
  starts: 'starts with',
  ends: 'ends with',
  contains: 'contains',
  excludes: 'does not contain',
  equals: 'is',
  not: 'is not',
  yes: 'is yes',
  no: 'is no',
}
export type FieldKey = keyof typeof fields
type Op = keyof typeof labels
export type Rule = { field: FieldKey; op: Op; value: string }
export type Criteria = { q: string; mode: 'all' | 'any'; rules: Rule[]; list: string }
export type NamedList = { id: string; name: string; smart: boolean; editable: boolean }
export type FilterCatalog = { tags: string[]; lists: NamedList[] }
export const emptyFilters: Criteria = { q: '', mode: 'all', rules: [], list: '' }
export function operators(field: FieldKey): Op[] {
  if (field === 'emailConsent' || field === 'smsConsent') return ['yes', 'no']
  if (field === 'tag') return ['equals', 'not', 'present', 'blank']
  return ['present', 'blank', 'starts', 'ends', 'contains', 'excludes', 'equals', 'not']
}
export const takesValue = (op: Op) => !['present', 'blank', 'yes', 'no'].includes(op)
export const phoneText = (s: string) => s.replace(/[\s()+.-]/g, '').toLowerCase()
export function usable(r: Rule) {
  return !takesValue(r.op) || !!(r.field === 'phone' ? phoneText(r.value) : r.value.trim())
}
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export function parseCriteria(value: unknown): Criteria | undefined {
  if (
    !object(value) ||
    typeof value.q !== 'string' ||
    value.q.length > 200 ||
    typeof value.list !== 'string' ||
    value.list.length > 256 ||
    (value.mode !== 'all' && value.mode !== 'any') ||
    !Array.isArray(value.rules) ||
    value.rules.length > 12
  )
    return
  const rules: Rule[] = []
  for (const item of value.rules) {
    if (
      !object(item) ||
      typeof item.field !== 'string' ||
      !Object.hasOwn(fields, item.field) ||
      typeof item.value !== 'string' ||
      item.value.length > 256
    )
      return
    const rule = item as Rule
    if (!operators(rule.field).includes(rule.op) || !usable(rule)) return
    rules.push({ field: rule.field, op: rule.op, value: takesValue(rule.op) ? rule.value.trim() : '' })
  }
  return { q: value.q.trim(), list: value.list, mode: value.mode, rules }
}

export function importedName(t: string) {
  return t
    .slice(5)
    .split('-')
    .map((part) => (part.length <= 3 ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1)))
    .join(' ')
}
export function contactPasses(c: Contact, f: Criteria) {
  const tags = tagList(c.tags).map((t) => t.toLowerCase())
  if (!contactMatches(c, f.q) || (f.list && !tags.includes(f.list.toLowerCase()))) return false
  const check = ({ field, op, value }: Rule) => {
    const term = value.trim().toLowerCase()
    if (field === 'emailConsent' || field === 'smsConsent') return !!c[field] === (op === 'yes')
    if (field === 'tag') {
      if (op === 'blank' || op === 'present') return !!tags.length === (op === 'present')
      return tags.includes(term) === (op === 'equals')
    }
    const raw = c[field] || ''
    const actual = field === 'phone' ? phoneText(raw) : raw.trim().toLowerCase()
    const wanted = field === 'phone' ? phoneText(term) : term
    if (op === 'blank' || op === 'present') return Boolean(actual) === (op === 'present')
    if (op === 'starts')
      return (
        actual.startsWith(wanted) ||
        (field === 'phone' &&
          !term.startsWith('+') &&
          /^1\d{10}(?:x\d+)?$/.test(actual) &&
          actual.slice(1).startsWith(wanted))
      )
    if (op === 'ends') return actual.endsWith(wanted)
    if (op === 'contains' || op === 'excludes') return actual.includes(wanted) === (op === 'contains')
    return (actual === wanted) === (op === 'equals')
  }
  return !f.rules.length || (f.mode === 'all' ? f.rules.every(check) : f.rules.some(check))
}
