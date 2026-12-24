import { useState } from 'react'
import {
  defaultRowAccess,
  type AccessMap,
  type FieldAccess,
  type ObjectDef,
  type RowAccess,
  type RowScope,
} from '../collections-model'
import type { Workspace } from '../model'
import Editor from './Editor'

const scopeLabels = { none: 'None', own: 'Own records', all: 'All records' } as const
const operations = ['read', 'update', 'delete'] as const
const scopes = Object.keys(scopeLabels) as RowScope[]
const fieldModes: FieldAccess[] = ['none', 'read', 'write']

export function roleChoices(customRoles: Workspace['customRoles']) {
  return [
    { id: 'member', name: 'Member', base: null },
    { id: 'manager', name: 'Manager', base: null },
    ...(customRoles ?? []),
  ]
}

export function FieldPermissions({
  roles,
  access,
  setAccess,
}: {
  roles: ReturnType<typeof roleChoices>
  access: AccessMap<FieldAccess>
  setAccess: (access: AccessMap<FieldAccess>) => void
}) {
  return (
    <fieldset>
      <legend>Field access</legend>
      <p className="collections-muted">Field access applies within each role’s record permissions.</p>
      <div className="collections-form-grid">
        {roles.map(({ id, name, base }) => (
          <label key={id}>
            {name}
            <select
              value={access[id] ?? (base ? '' : 'write')}
              onChange={(event) => {
                const next = { ...access }
                if (event.target.value) next[id] = event.target.value as FieldAccess
                else delete next[id]
                setAccess(next)
              }}
            >
              {base && <option value="">Inherit {base}</option>}
              {fieldModes.map((mode) => (
                <option value={mode} key={mode}>
                  {mode === 'none' ? 'Hidden' : mode === 'read' ? 'Read only' : 'Read and edit'}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

export default function PermissionEditor({
  object,
  roles,
  close,
  save,
}: {
  object: ObjectDef
  roles: ReturnType<typeof roleChoices>
  close: () => void
  save: (access: AccessMap<RowAccess>) => Promise<void>
}) {
  const [access, setAccess] = useState<AccessMap<RowAccess>>({ ...defaultRowAccess, ...object.access })

  return (
    <Editor title="Record permissions" submit="Save permissions" close={close} save={() => save(access)}>
      <p>Administrators have full access. “Own records” applies to records assigned to the member.</p>
      {roles.map(({ id, name, base }) => {
        const role = access[id] ?? access[base ?? 'member']
        const inherited = Boolean(base && !access[id])
        const update = (patch: Partial<RowAccess>) => {
          const next = { ...role, ...patch }
          next.update = scopes[Math.min(scopes.indexOf(next.update), scopes.indexOf(next.read))]
          next.delete = scopes[Math.min(scopes.indexOf(next.delete), scopes.indexOf(next.read))]
          if (next.read === 'none') next.create = false
          setAccess({ ...access, [id]: next })
        }
        return (
          <fieldset key={id}>
            <legend>{name}</legend>
            {base && (
              <label className="collections-check">
                <input
                  type="checkbox"
                  checked={inherited}
                  onChange={(event) => {
                    if (!event.target.checked) return update({})
                    const next = { ...access }
                    delete next[id]
                    setAccess(next)
                  }}
                />
                Inherit {base} permissions
              </label>
            )}
            <div className="collections-form-grid">
              {operations.map((operation) => (
                <label key={operation}>
                  {operation === 'read' ? 'Read' : operation === 'update' ? 'Edit' : 'Delete'}
                  <select
                    disabled={inherited}
                    value={role[operation]}
                    onChange={(event) => update({ [operation]: event.target.value as RowScope })}
                  >
                    {scopes.map((scope, index) => (
                      <option
                        key={scope}
                        value={scope}
                        disabled={operation !== 'read' && index > scopes.indexOf(role.read)}
                      >
                        {scopeLabels[scope]}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
            <label className="collections-check">
              <input
                type="checkbox"
                disabled={inherited || role.read === 'none'}
                checked={role.create}
                onChange={(event) => update({ create: event.target.checked })}
              />
              Create records
            </label>
          </fieldset>
        )
      })}
    </Editor>
  )
}
