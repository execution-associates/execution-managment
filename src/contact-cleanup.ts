import type { Contact } from './model'
import type { Criteria } from './contact-filters'

export const matchKinds = { email: 'Same email', phone: 'Same phone', name: 'Same name and company' }
export type MatchKind = keyof typeof matchKinds
export const mergeFields = ['name', 'company', 'email', 'phone'] as const
export type MergeField = (typeof mergeFields)[number]
export const maxMerge = 20
export const undoDays = 30

export type Candidate = Pick<
  Contact,
  'id' | 'name' | 'company' | 'email' | 'phone' | 'tags' | 'emailConsent' | 'smsConsent'
> & { deals: number }
export type DuplicateGroup = {
  key: string
  signature: string
  count: number
  contacts: Candidate[]
}
export type DuplicatePage = { groups: DuplicateGroup[]; total: number }

/** Records that will follow the kept contact, and queued messages that will stop. */
export type MergeImpact = { label: string; count: number }[]
export type MergePreview = {
  id: string
  after: Contact
  removed: number
  moves: MergeImpact
  stops: MergeImpact
  consent: string[]
}

export type BulkChanges = {
  addTags: string[]
  removeTags: string[]
  company?: string
  field?: { name: string; value: string }
  withdrawEmail: boolean
  withdrawSms: boolean
}
export type BulkSelection = { ids: string[] } | { filters: Criteria }
type Values = { tags?: string | null; company?: string | null; custom?: string | null }
export type BulkPreview = {
  id: string
  matched: number
  changed: number
  emailWithdrawn: number
  smsWithdrawn: number
  sample: { id: string; name: string; before: Values; after: Values }[]
}

export type CleanupRecord = {
  id: string
  kind: 'merge' | 'bulk'
  status: 'applied' | 'undone'
  actor: string
  applied: number
  title: string
  undoneBy?: string
  undoable: boolean
}
export type UndoResult = { restored: number; kept: number; notes: string[] }
