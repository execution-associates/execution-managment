import { useState } from 'react'
import { Plus } from 'lucide-react'
import type { FieldCreate, FieldDef, FieldPatch, ObjectDef, ObjectPatch } from '../collections-model'
import { api } from '../ui'
import DefinitionEditor from './DefinitionEditor'
import Editor from './Editor'
import FieldEditor, { fieldLabels } from './FieldEditor'
import PermissionEditor, { type roleChoices } from './PermissionEditor'

type Action =
  | { type: 'definition' | 'permissions' | 'archive' | 'restore' }
  | { type: 'add-field' | 'edit-field' | 'archive-field' | 'restore-field'; field?: FieldDef }

export default function ManageObject({
  object,
  objects,
  roles,
  changed,
  loading,
}: {
  object: ObjectDef
  objects: ObjectDef[]
  roles: ReturnType<typeof roleChoices>
  changed: (feedback: string) => void
  loading: boolean
}) {
  const [action, setAction] = useState<Action>()
  const close = () => setAction(undefined)
  const path = 'collections/' + encodeURIComponent(object.key)
  const update = async (patch: Omit<ObjectPatch, 'revision'>, feedback: string) => {
    await api(path, { ...patch, revision: object.revision }, 'PATCH')
    changed(feedback)
  }
  const fieldPath = (field: FieldDef) => path + '/fields/' + encodeURIComponent(field.key)
  const saveField = async (field: FieldCreate, initial?: FieldDef) => {
    if (initial) {
      const { name, help, required, options, currency, access } = field
      const patch: FieldPatch = { name, help, required, options, currency, access, revision: object.revision }
      await api(fieldPath(initial), patch, 'PATCH')
    } else {
      await api(path + '/fields', { ...field, revision: object.revision })
    }
    changed(initial ? 'Field updated' : 'Field created')
  }

  const actionField = action && 'field' in action ? action.field : undefined
  const archive = action?.type === 'archive' || action?.type === 'archive-field'
  const restore = action?.type === 'restore' || action?.type === 'restore-field'
  const subject = actionField ? 'field' : 'object'
  return (
    <section className="work-panel">
      <div className="work-panel-head collections-wrap">
        <div>
          <h3>Object settings</h3>
          <p>
            {object.archived
              ? 'This object is archived.'
              : 'Configure fields and access for ' + object.plural + '.'}
          </p>
        </div>
        <div className="work-inline work-inline-wrap">
          {object.archived ? (
            <button
              className="work-button"
              type="button"
              disabled={loading}
              onClick={() => setAction({ type: 'restore' })}
            >
              Restore object
            </button>
          ) : (
            <>
              <button
                className="work-button"
                type="button"
                disabled={loading}
                onClick={() => setAction({ type: 'definition' })}
              >
                Edit object
              </button>
              <button
                className="work-button"
                type="button"
                disabled={loading}
                onClick={() => setAction({ type: 'permissions' })}
              >
                Permissions
              </button>
              <button
                className="work-button"
                type="button"
                disabled={loading}
                onClick={() => setAction({ type: 'archive' })}
              >
                Archive object
              </button>
            </>
          )}
        </div>
      </div>
      {!object.archived && (
        <div className="work-panel-body">
          <div className="work-inline collections-between">
            <h3>Fields</h3>
            <button
              className="work-button"
              type="button"
              disabled={loading}
              onClick={() => setAction({ type: 'add-field' })}
            >
              <Plus size={15} aria-hidden="true" /> Add field
            </button>
          </div>
          <ul className="collections-field-list">
            <li>
              <div>
                <strong>{object.nameLabel}</strong>
                <div className="collections-muted">Record name</div>
              </div>
            </li>
            {object.fields.map((field) => (
              <li key={field.key}>
                <div>
                  <strong>{field.name}</strong>
                  <div className="collections-muted">
                    {fieldLabels[field.type]}
                    {field.type === 'link' &&
                      field.target &&
                      ' · ' +
                        (objects.find(({ key }) => key === field.target)?.plural ??
                          (field.target === 'contacts'
                            ? 'Contacts'
                            : field.target === 'deals'
                              ? 'Deals'
                              : field.target))}
                    {field.required && ' · Required'}
                    {field.archived && ' · Archived'}
                  </div>
                </div>
                <div className="work-inline work-inline-wrap">
                  {field.archived ? (
                    <button
                      className="work-button"
                      type="button"
                      disabled={loading}
                      onClick={() => setAction({ type: 'restore-field', field })}
                      aria-label={'Restore ' + field.name}
                    >
                      Restore
                    </button>
                  ) : (
                    <>
                      <button
                        className="work-button"
                        type="button"
                        disabled={loading}
                        onClick={() => setAction({ type: 'edit-field', field })}
                        aria-label={'Edit ' + field.name}
                      >
                        Edit
                      </button>
                      <button
                        className="work-button"
                        type="button"
                        disabled={loading}
                        onClick={() => setAction({ type: 'archive-field', field })}
                        aria-label={'Archive ' + field.name}
                      >
                        Archive
                      </button>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      {action?.type === 'definition' && (
        <DefinitionEditor
          initial={object}
          close={close}
          save={(definition) => update(definition, 'Object updated')}
        />
      )}
      {action?.type === 'permissions' && (
        <PermissionEditor
          object={object}
          roles={roles}
          close={close}
          save={(access) => update({ access }, 'Permissions saved')}
        />
      )}
      {(action?.type === 'add-field' || action?.type === 'edit-field') && (
        <FieldEditor
          initial={actionField}
          objects={objects}
          roles={roles}
          close={close}
          save={(field) => saveField(field, actionField)}
        />
      )}
      {(archive || restore) && (
        <Editor
          title={(archive ? 'Archive ' : 'Restore ') + subject}
          submit={(archive ? 'Archive ' : 'Restore ') + subject}
          close={close}
          save={async () => {
            const endpoint = actionField ? fieldPath(actionField) : path
            if (archive) await api(endpoint + '?revision=' + object.revision, undefined, 'DELETE')
            else await api(endpoint, { revision: object.revision, archived: false }, 'PATCH')
            changed((actionField ? 'Field' : 'Object') + (archive ? ' archived' : ' restored'))
          }}
        >
          <p>
            {archive ? 'Archive ' : 'Restore '}
            <strong>{actionField?.name ?? object.plural}</strong>?
          </p>
          {archive && <p>Existing data will be retained and can be accessed again after restoration.</p>}
        </Editor>
      )}
    </section>
  )
}
