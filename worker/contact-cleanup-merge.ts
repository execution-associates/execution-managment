import type { Contact } from '../src/model'
import { mergeFields, type MergeField } from '../src/contact-cleanup'
import { normalizeTags } from '../src/crm-data'
import { normalizeRecipient } from '../src/workflow-template'
import { digest, HttpError } from './http'

export type Channel = 'email' | 'sms'
const channels = {
  email: { address: 'email', consent: 'emailConsent', noun: 'email' },
  sms: { address: 'phone', consent: 'smsConsent', noun: 'SMS' },
} as const
export type OptOuts = Record<Channel, Set<string>>

/** Every form in which an opt-out for this address could have been recorded. */
export function addressForms(channel: Channel, value: string): string[] {
  const text = value.trim()
  if (!text) return []
  const exact = normalizeRecipient(channel, text)
  if (channel === 'email') return [exact ?? text.toLowerCase()]
  const digits = text.replace(/\D/g, '')
  return [
    ...new Set([exact, digits && '+' + digits, digits.length === 10 && '+1' + digits].filter((v) => !!v)),
  ] as string[]
}
export async function addressHashes(contacts: Contact[], channel: Channel) {
  const forms = new Set(contacts.flatMap((c) => addressForms(channel, c[channels[channel].address])))
  return Promise.all([...forms].map(digest))
}
export async function optedOut(contacts: Contact[], channel: Channel, optOuts: OptOuts) {
  return (await addressHashes(contacts, channel)).some((hash) => optOuts[channel].has(hash))
}

const label = (field: string) => field[0].toUpperCase() + field.slice(1)

/**
 * Combine contacts without dropping information or widening consent.
 * Every value that is not kept as a field is written to the notes.
 */
export async function mergeContacts(
  contacts: Contact[],
  keepId: string,
  choices: Partial<Record<MergeField, string>>,
  optOuts: OptOuts,
): Promise<{ after: Contact; consent: string[] }> {
  const keep = contacts.find((c) => c.id === keepId)!
  const others = contacts.filter((c) => c !== keep)
  const ordered = [keep, ...others]
  const after: Contact = { ...keep }
  for (const field of mergeFields) {
    const chosen = ordered.find((c) => c.id === choices[field])
    after[field] = chosen ? chosen[field] : (ordered.find((c) => c[field].trim())?.[field] ?? keep[field])
  }
  const tags = normalizeTags(ordered.map((c) => c.tags ?? '').join(','))
  if (tags || keep.tags !== undefined) after.tags = tags

  const custom = new Map<string, string>()
  for (const c of ordered)
    for (const [key, value] of Object.entries(c.customFields ?? {}))
      if (!custom.get(key)?.trim()) custom.set(key, value)
  if (custom.size || keep.customFields) after.customFields = Object.fromEntries(custom)

  const sections = [keep.notes]
  for (const c of ordered) {
    const lines = [
      ...mergeFields
        .filter((f) => c[f].trim() && c[f].trim() !== after[f].trim())
        .map((f) => label(f) + ': ' + c[f].trim()),
      ...Object.entries(c.customFields ?? {})
        .filter(([key, value]) => value.trim() && value !== custom.get(key))
        .map(([key, value]) => key + ': ' + value),
    ]
    const notes = c !== keep && c.notes.trim() && !sections.includes(c.notes) ? c.notes : ''
    if (lines.length || notes)
      sections.push(
        ['Merged details from ' + (c.name.trim() || 'a contact'), ...lines, notes].filter(Boolean).join('\n'),
      )
  }
  after.notes = sections.filter((s) => s.trim()).join('\n\n')
  if (after.notes.length > 50_000 || tags.length > 50_000 || custom.size > 200)
    throw new HttpError(
      400,
      'The combined notes, tags or custom fields are too long. Shorten them on one contact first.',
    )

  const consent: string[] = []
  for (const channel of ['email', 'sms'] as const) {
    const { address, consent: flag, noun } = channels[channel]
    const reachable = ordered.filter((c) => c[address].trim())
    const stopped = await optedOut(ordered, channel, optOuts)
    // One missing consent or opt-out on any merged address is enough to turn the channel off.
    after[flag] = !!after[address].trim() && !stopped && reachable.every((c) => c[flag] === true)
    if (!after[flag] && ordered.some((c) => c[flag]))
      consent.push(
        `Recorded ${noun} consent will be turned off because ` +
          (stopped
            ? 'one of these addresses opted out.'
            : after[address].trim()
              ? 'not every contact with an address gave it.'
              : 'no address is kept.'),
      )
  }
  return { after, consent }
}

/**
 * Take a merge back without undoing later work. A field changed after the merge keeps its new value.
 * Consent is on only if it was on before the merge and is still on now.
 */
export async function restoreKept(before: Contact, after: Contact, current: Contact, optOuts: OptOuts) {
  const next = { ...current } as Record<string, unknown>
  const kept: string[] = []
  const was = before as unknown as Record<string, unknown>
  const merged = after as unknown as Record<string, unknown>
  for (const field of [...mergeFields, 'notes', 'tags']) {
    if (merged[field] === was[field]) continue
    if (next[field] !== merged[field]) kept.push(field)
    else if (was[field] === undefined) delete next[field]
    else next[field] = was[field]
  }
  const fields = { ...current.customFields }
  for (const key of Object.keys(after.customFields ?? {})) {
    const old = before.customFields?.[key]
    const value = after.customFields![key]
    if (old === value) continue
    if (!Object.hasOwn(fields, key) || fields[key] !== value) kept.push(key)
    else if (old === undefined) delete fields[key]
    else fields[key] = old
  }
  if (Object.keys(fields).length || before.customFields) next.customFields = fields
  else delete next.customFields
  const contact = next as unknown as Contact
  await restoreConsent(contact, before, current, optOuts)
  return { contact, kept }
}
export async function restoreConsent(contact: Contact, before: Contact, current: Contact, optOuts: OptOuts) {
  for (const channel of ['email', 'sms'] as const) {
    const flag = channels[channel].consent
    contact[flag] =
      before[flag] === true && current[flag] === true && !(await optedOut([contact], channel, optOuts))
  }
}
