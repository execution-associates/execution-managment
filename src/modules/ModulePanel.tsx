import { useEffect, useState } from 'react'
import { api } from '../ui'
import {
  checklistAction,
  checklistPermission,
  type ModuleInstallation,
  type ModuleManifest,
} from './manifest'

type Installations = { installations: ModuleInstallation[] }

export function ModulePanel({ manifest, demo }: { manifest: ModuleManifest; demo: boolean }) {
  const [state, setState] = useState<Installations>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [retry, setRetry] = useState(0)
  const [confirmRemoval, setConfirmRemoval] = useState(false)

  useEffect(() => {
    if (demo) return
    const request = new AbortController()
    api<Installations>('modules', undefined, 'GET', request.signal)
      .then((result) => {
        if (!request.signal.aborted) setState(result)
      })
      .catch((error: unknown) => {
        if (!request.signal.aborted) setError((error as Error).message)
      })
    return () => request.abort()
  }, [demo, retry])

  const installed = state?.installations.find((entry) => entry.moduleId === manifest.id)
  const available = !!installed?.available && installed.version === manifest.version

  async function update(action: Record<string, unknown>) {
    if (busy || demo || !state) return
    setBusy(true)
    setError('')
    try {
      setState(await api<Installations>('modules', { ...action, moduleId: manifest.id }))
      setConfirmRemoval(false)
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="stack">
      <h3>{manifest.name}</h3>
      <p>{manifest.summary}</p>
      {installed ? (
        <p>
          {available
            ? 'Installed for your account.'
            : 'A new version is available. Remove this installation to review and install the current version.'}
        </p>
      ) : (
        <>
          <h4>Install preview</h4>
          <p>Version {manifest.version}. Installs only for your account.</p>
          {manifest.permissions.includes(checklistPermission) && (
            <p>
              Permission to save your checkmarks in this module. CRM records and other modules are outside its
              scope.
            </p>
          )}
        </>
      )}
      {(!installed || available) &&
        manifest.components.map((component, index) => {
          switch (component.type) {
            case 'text':
              return <p key={index}>{component.text}</p>
            case 'checklist':
              return (
                <fieldset key={index} disabled={!available || busy || demo}>
                  <legend>{component.label}</legend>
                  {component.items.map((item) => (
                    <label key={item.id} className="check">
                      <input
                        type="checkbox"
                        checked={installed?.checked[item.id] === true}
                        onChange={(event) => {
                          if (installed && available)
                            void update({
                              action: checklistAction,
                              installationId: installed.installationId,
                              itemId: item.id,
                              checked: event.target.checked,
                            })
                        }}
                      />
                      {item.label}
                    </label>
                  ))}
                </fieldset>
              )
          }
        })}
      {demo && <p>Sign in to a workspace to install this module.</p>}
      {!demo && !state && !error && <p role="status">Checking installation…</p>}
      {error && (
        <div className="actions">
          <p role="alert">{error}</p>
          <button
            className="btn"
            disabled={busy}
            onClick={() => {
              setError('')
              setState(undefined)
              setRetry((value) => value + 1)
            }}
          >
            Refresh installation
          </button>
        </div>
      )}
      {!demo && state && !installed && (
        <button
          className="btn primary"
          disabled={busy}
          onClick={() =>
            void update({
              action: 'install',
              version: manifest.version,
              permissions: manifest.permissions,
            })
          }
        >
          Install for me
        </button>
      )}
      {!demo &&
        installed &&
        (confirmRemoval ? (
          <>
            <p>Uninstalling deletes your saved checkmarks for this module.</p>
            <div className="actions">
              <button className="btn" disabled={busy} onClick={() => setConfirmRemoval(false)}>
                Cancel
              </button>
              <button
                className="btn"
                disabled={busy}
                onClick={() =>
                  void update({
                    action: 'uninstall',
                    installationId: installed.installationId,
                  })
                }
              >
                Uninstall and delete checkmarks
              </button>
            </div>
          </>
        ) : (
          <button className="btn" disabled={busy} onClick={() => setConfirmRemoval(true)}>
            Uninstall
          </button>
        ))}
    </div>
  )
}
