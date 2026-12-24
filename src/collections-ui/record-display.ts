import type {
  CollectionRecord,
  FieldDef,
  FieldValue,
  HistoryChange,
  LinkedItem,
  ObjectDef,
} from '../collections-model'
import type { Member } from '../model'

export function visibleLinkChanges(original: LinkedItem[], next: LinkedItem[]) {
  const before = new Set(original.map(({ id }) => id))
  const after = new Set(next.map(({ id }) => id))
  return {
    add: [...after].filter((id) => !before.has(id)),
    remove: [...before].filter((id) => !after.has(id)),
  }
}

export function memberLabel(id: string, members: Member[]) {
  return members.find((member) => member.id === id)?.name ?? id
}

export function valueLabel(value: FieldValue | undefined, field: FieldDef | undefined, members: Member[]) {
  if (value == null) return ''
  const option = (id: string) => field?.options?.find(({ value }) => value === id)?.label ?? id
  if (Array.isArray(value)) return value.map(option).join(', ')
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value !== 'string') return String(value)
  if (field?.type === 'member') return memberLabel(value, members)
  if (field?.type === 'select') return option(value)
  return value
}

export function recordValue(record: CollectionRecord, field: FieldDef, members: Member[]) {
  if (field.type === 'link') {
    const links = record.links[field.key]
    if (!links?.items.length) return ''
    const labels = links.items.map(({ label }) => label).join(', ')
    const additional = links.total - links.items.length
    return additional > 0 ? labels + ' +' + additional : labels
  }
  return valueLabel(record.values[field.key], field, members)
}

export function historyChange(change: HistoryChange, object: ObjectDef, members: Member[]) {
  const field = object.fields.find(({ key }) => key === change.field)
  const label =
    field?.name ??
    (change.field === 'ownerId' ? 'Owner' : change.field === 'name' ? object.nameLabel : change.field)
  if (change.added?.length || change.removed?.length) {
    return {
      label,
      text: [
        change.added?.length ? 'Added ' + change.added.map(({ label }) => label).join(', ') : '',
        change.removed?.length ? 'Removed ' + change.removed.map(({ label }) => label).join(', ') : '',
      ]
        .filter(Boolean)
        .join(' · '),
    }
  }
  const display = (value: FieldValue | undefined) => {
    if (change.field === 'ownerId' && typeof value === 'string') return memberLabel(value, members)
    return valueLabel(value, field, members) || '—'
  }
  return { label, text: display(change.before) + ' → ' + display(change.after) }
}
