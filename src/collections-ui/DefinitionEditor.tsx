import { useState } from 'react'
import type { ObjectCreate, ObjectDef } from '../collections-model'
import Editor from './Editor'

export default function DefinitionEditor({
  initial,
  close,
  save,
}: {
  initial?: ObjectDef
  close: () => void
  save: (definition: ObjectCreate) => Promise<void>
}) {
  const [name, setName] = useState(initial?.name ?? '')
  const [plural, setPlural] = useState(initial?.plural ?? '')
  const [nameLabel, setNameLabel] = useState(initial?.nameLabel ?? '')
  const [description, setDescription] = useState(initial?.description ?? '')

  return (
    <Editor
      title={initial ? 'Edit object' : 'New object'}
      submit={initial ? 'Save object' : 'Create object'}
      close={close}
      save={async () => {
        if (!name.trim()) throw new Error('Enter a name for this object.')
        await save({
          name: name.trim(),
          plural: plural.trim() || undefined,
          nameLabel: nameLabel.trim() || undefined,
          description: description.trim(),
        })
      }}
    >
      <div className="collections-form-grid">
        <label>
          Singular name
          <input required value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <label>
          Plural name
          <input value={plural} required={!!initial} onChange={(event) => setPlural(event.target.value)} />
        </label>
      </div>
      <label>
        Record name label
        <input
          placeholder="Name"
          value={nameLabel}
          required={!!initial}
          onChange={(event) => setNameLabel(event.target.value)}
        />
      </label>
      <label>
        Description
        <textarea rows={3} value={description} onChange={(event) => setDescription(event.target.value)} />
      </label>
    </Editor>
  )
}
