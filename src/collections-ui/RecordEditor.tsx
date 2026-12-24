import { useState } from 'react'
import type {
  CollectionRecord,
  FieldDef,
  FieldValue,
  FieldValues,
  LinkChanges,
  LinkedItem,
  ObjectDef,
  RecordCreate,
  RecordPatch,
} from '../collections-model'
import { newId, type Member } from '../model'
import Editor from './Editor'
import LinkPicker from './LinkPicker'
import { recordValue, visibleLinkChanges } from './record-display'

function localDateTime(value: string) {
  if (!value) return ''
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 19)
}

function RecordInput({
  field,
  value,
  change,
  members,
  required,
}: {
  field: FieldDef
  value?: FieldValue
  change: (value: FieldValue) => void
  members: Member[]
  required: boolean
}) {
  const text = typeof value === 'string' || typeof value === 'number' ? String(value) : ''
  const numeric = field.type === 'number' || field.type === 'currency'
  const title = field.name + (field.type === 'currency' ? ' (' + field.currency + ')' : '')
  if (field.type === 'boolean') {
    return (
      <label className="collections-check">
        <input type="checkbox" checked={value === true} onChange={(event) => change(event.target.checked)} />
        <span>
          {title}
          {field.help && <small> · {field.help}</small>}
        </span>
      </label>
    )
  }
  return (
    <label>
      {title}
      {field.type === 'longText' ? (
        <textarea
          rows={4}
          required={required}
          value={text}
          onChange={(event) => change(event.target.value)}
        />
      ) : field.type === 'select' || field.type === 'multiSelect' ? (
        <select
          multiple={field.type === 'multiSelect'}
          required={required}
          value={field.type === 'multiSelect' ? (Array.isArray(value) ? value : []) : text}
          onChange={(event) =>
            change(
              field.type === 'multiSelect'
                ? Array.from(event.target.selectedOptions, (option) => option.value)
                : event.target.value,
            )
          }
        >
          {field.type === 'select' && <option value="">Select an option</option>}
          {field.options?.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      ) : field.type === 'member' ? (
        <select required={required} value={text} onChange={(event) => change(event.target.value)}>
          <option value="">Select a team member</option>
          {members
            .filter(({ id, active }) => active || id === text)
            .map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          {text && !members.some(({ id }) => id === text) && (
            <option value={text}>Current team member</option>
          )}
        </select>
      ) : (
        <input
          required={required}
          type={
            numeric
              ? 'number'
              : field.type === 'datetime'
                ? 'datetime-local'
                : field.type === 'phone'
                  ? 'tel'
                  : field.type
          }
          step={numeric ? 'any' : field.type === 'datetime' ? '1' : undefined}
          defaultValue={numeric ? text : undefined}
          value={numeric ? undefined : field.type === 'datetime' ? localDateTime(text) : text}
          onChange={(event) => {
            const next = event.target.value
            change(
              numeric
                ? next
                  ? event.target.valueAsNumber
                  : null
                : field.type === 'datetime' && next
                  ? new Date(next).toISOString()
                  : next,
            )
          }}
        />
      )}
      {field.help && <small>{field.help}</small>}
    </label>
  )
}

export default function RecordEditor({
  object,
  initial,
  members,
  memberId,
  close,
  save,
}: {
  object: ObjectDef
  initial?: CollectionRecord
  members: Member[]
  memberId: string
  close: () => void
  save: (record: RecordCreate | RecordPatch) => Promise<void>
}) {
  const [id] = useState(newId)
  const [name, setName] = useState(initial?.name ?? '')
  const [owner, setOwner] = useState(initial ? (initial.ownerId ?? '') : memberId)
  const [values, setValues] = useState<FieldValues>({})
  const [linked, setLinked] = useState<Record<string, LinkedItem[]>>({})
  const fields = object.fields.filter((field) => !field.archived)
  const canAssign = object.can.update === 'all' && (!initial || initial.can.update)

  return (
    <Editor
      title={initial ? 'Edit ' + object.name : 'New ' + object.name}
      submit={initial ? 'Save record' : 'Create record'}
      close={close}
      save={async () => {
        const changes: LinkChanges = {}
        const submitted = { ...values }
        if (!name.trim()) throw new Error('Enter a value for ' + object.nameLabel + '.')
        for (const field of fields) {
          if (!field.editable) continue
          if (field.type === 'boolean' && field.required && !initial && !(field.key in values)) {
            submitted[field.key] = false
          }
          if (field.type !== 'link') continue
          const original = initial?.links[field.key]?.items ?? []
          const next = linked[field.key] ?? original
          if (field.required && !initial && !next.length) {
            throw new Error('Choose a linked record for ' + field.name + '.')
          }
          const { add, remove } = visibleLinkChanges(original, next)
          if (add.length || remove.length) changes[field.key] = { add, remove }
        }
        if (initial) {
          await save({
            revision: initial.revision,
            values: submitted,
            links: changes,
            ...(name.trim() !== initial.name ? { name: name.trim() } : {}),
            ...(canAssign && owner !== (initial.ownerId ?? '') ? { ownerId: owner || null } : {}),
          })
        } else {
          await save({
            id,
            name: name.trim(),
            values: submitted,
            links: changes,
            ...(canAssign && owner !== memberId ? { ownerId: owner || null } : {}),
          })
        }
      }}
    >
      <label>
        {object.nameLabel}
        <input required value={name} onChange={(event) => setName(event.target.value)} />
      </label>
      {canAssign && (
        <label>
          Owner
          <select value={owner} onChange={(event) => setOwner(event.target.value)}>
            <option value="">Unassigned</option>
            {members
              .filter(({ id, active }) => active || id === owner)
              .map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            {owner && !members.some(({ id }) => id === owner) && <option value={owner}>Current owner</option>}
          </select>
        </label>
      )}
      {fields.map((field) =>
        field.editable ? (
          field.type === 'link' ? (
            <LinkPicker
              key={field.key}
              field={field}
              excludeId={field.target === object.key ? initial?.id : undefined}
              items={linked[field.key] ?? initial?.links[field.key]?.items ?? []}
              onChange={(items) => setLinked({ ...linked, [field.key]: items })}
            />
          ) : (
            <RecordInput
              key={field.key}
              field={field}
              members={members}
              required={field.required && (!initial || field.key in values)}
              value={field.key in values ? values[field.key] : initial?.values[field.key]}
              change={(value) => setValues({ ...values, [field.key]: value })}
            />
          )
        ) : (
          initial && (
            <div key={field.key}>
              <strong>{field.name}</strong>
              <div>{recordValue(initial, field, members) || '—'}</div>
            </div>
          )
        ),
      )}
    </Editor>
  )
}
