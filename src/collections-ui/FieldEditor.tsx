import { useState } from 'react'
import {
  fieldTypes,
  type FieldCreate,
  type FieldDef,
  type FieldOption,
  type FieldType,
  type ObjectDef,
} from '../collections-model'
import Editor from './Editor'
import { FieldPermissions, type roleChoices } from './PermissionEditor'

export const fieldLabels: Record<FieldType, string> = {
  text: 'Text',
  longText: 'Long text',
  number: 'Number',
  currency: 'Currency',
  boolean: 'Checkbox',
  date: 'Date',
  datetime: 'Date and time',
  select: 'Single select',
  multiSelect: 'Multiple select',
  email: 'Email',
  phone: 'Phone',
  url: 'URL',
  member: 'Team member',
  link: 'Linked records',
}

function parseOptions(text: string, existing: FieldOption[]) {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const separator = line.indexOf('|')
      const label = (separator < 0 ? line : line.slice(separator + 1)).trim()
      const value =
        separator < 0
          ? label
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, '_')
              .replace(/^_+|_+$/g, '')
          : line.slice(0, separator).trim()
      if (!value || !label) throw new Error('Enter a label and a distinct key for each option.')
      const old = existing.find((option) => option.value === value)
      return { ...old, value, label }
    })
}

export default function FieldEditor({
  initial,
  objects,
  roles,
  close,
  save,
}: {
  initial?: FieldDef
  objects: ObjectDef[]
  roles: ReturnType<typeof roleChoices>
  close: () => void
  save: (field: FieldCreate) => Promise<void>
}) {
  const [draft, setDraft] = useState<FieldCreate>(() =>
    initial
      ? { ...initial }
      : {
          name: '',
          type: 'text',
          help: '',
          required: false,
          currency: 'USD',
          target: 'contacts',
          multiple: true,
        },
  )
  const [optionsText, setOptionsText] = useState(
    initial?.options?.map(({ value, label }) => value + ' | ' + label).join('\n') ?? '',
  )
  const choices = draft.type === 'select' || draft.type === 'multiSelect'
  const set = (patch: Partial<FieldCreate>) => setDraft({ ...draft, ...patch })

  return (
    <Editor
      title={initial ? 'Edit field' : 'New field'}
      submit={initial ? 'Save field' : 'Create field'}
      close={close}
      save={async () => {
        const { name, type, help, required, currency, target, multiple, access } = draft
        if (!name.trim()) throw new Error('Enter a name for the field.')
        await save({
          name: name.trim(),
          type,
          help: help?.trim(),
          required,
          access,
          ...(choices ? { options: parseOptions(optionsText, initial?.options ?? []) } : {}),
          ...(type === 'currency' ? { currency: currency?.trim().toUpperCase() } : {}),
          ...(type === 'link' ? { target, multiple } : {}),
        })
      }}
    >
      <div className="collections-form-grid">
        <label>
          Field name
          <input value={draft.name} required onChange={(event) => set({ name: event.target.value })} />
        </label>
        <label>
          Type
          <select
            value={draft.type}
            disabled={!!initial}
            onChange={(event) => set({ type: event.target.value as FieldType })}
          >
            {fieldTypes.map((type) => (
              <option key={type} value={type}>
                {fieldLabels[type]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label>
        Help text
        <input value={draft.help ?? ''} onChange={(event) => set({ help: event.target.value })} />
      </label>
      {choices && (
        <label>
          Options
          <textarea
            required
            rows={5}
            value={optionsText}
            onChange={(event) => setOptionsText(event.target.value)}
          />
          <small>
            Enter one option per line. Use “key | label” to set a key or rename an existing label.
          </small>
        </label>
      )}
      {draft.type === 'currency' && (
        <label>
          ISO currency code
          <input
            required
            maxLength={3}
            pattern="[A-Za-z]{3}"
            value={draft.currency ?? ''}
            onChange={(event) => set({ currency: event.target.value })}
          />
        </label>
      )}
      {draft.type === 'link' && (
        <>
          <label>
            Link target
            <select
              value={draft.target}
              disabled={!!initial}
              onChange={(event) => set({ target: event.target.value })}
            >
              <option value="contacts">Contacts</option>
              <option value="deals">Deals</option>
              {objects
                .filter((object) => !object.archived || object.key === draft.target)
                .map((object) => (
                  <option key={object.key} value={object.key}>
                    {object.plural}
                  </option>
                ))}
            </select>
          </label>
          <label className="collections-check">
            <input
              type="checkbox"
              checked={draft.multiple !== false}
              disabled={!!initial}
              onChange={(event) => set({ multiple: event.target.checked })}
            />
            Allow multiple linked records
          </label>
        </>
      )}
      <label className="collections-check">
        <input
          type="checkbox"
          checked={!!draft.required}
          onChange={(event) => set({ required: event.target.checked })}
        />
        Required when entering this field
      </label>
      <FieldPermissions roles={roles} access={draft.access ?? {}} setAccess={(access) => set({ access })} />
    </Editor>
  )
}
