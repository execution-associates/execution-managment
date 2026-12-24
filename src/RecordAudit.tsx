import { useEffect, useState } from 'react'
import type { PageProps } from './model'
import { api, Field, Modal } from './ui'

type Entry = {
  id: number
  at: string
  entity: 'contacts' | 'deals'
  recordId: string
  actorId: string | null
  agent?: 'key' | 'oauth' | 'shared' | 'playbook' | null
  action: 'created' | 'updated' | 'deleted'
  fields: string[]
}
type Page = { entries: Entry[]; nextBefore: number | null }
const fieldLabels: Record<string, string> = {
  contactId: 'Contact',
  customFields: 'Custom fields',
  emailConsent: 'Email consent',
  ownerId: 'Owner',
  smsConsent: 'SMS consent',
  stageId: 'Stage',
}
const actions = { created: 'Created', updated: 'Updated', deleted: 'Deleted' }
const emptyFilters = { entity: '', recordId: '', actorId: '' }

export default function RecordAudit({ data, close }: PageProps & { close: () => void }) {
  const [filters, setFilters] = useState(emptyFilters)
  const [query, setQuery] = useState({ filters: emptyFilters, before: null as number | null })
  const [page, setPage] = useState<Page | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const people = new Map(data.members.map((member) => [member.id, member.name]))

  useEffect(() => {
    const controller = new AbortController()
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(query.filters)) if (value.trim()) params.set(key, value.trim())
    if (query.before !== null) params.set('before', String(query.before))
    api<Page>('record-audit?' + params.toString(), undefined, 'GET', controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setPage(result)
      })
      .catch((err: Error) => {
        if (!controller.signal.aborted) setError(err.message)
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [query])

  function load(nextFilters: typeof filters, before: number | null) {
    setPage(null)
    setError('')
    setLoading(true)
    setQuery({ filters: nextFilters, before })
  }

  return (
    <Modal title="Record audit trail" onClose={close} wide>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          load(filters, null)
        }}
      >
        <div className="form-grid">
          <Field label="Record type">
            <select
              value={filters.entity}
              onChange={(event) => setFilters({ ...filters, entity: event.target.value })}
            >
              <option value="">All records</option>
              <option value="contacts">Contacts</option>
              <option value="deals">Deals</option>
            </select>
          </Field>
          <Field label="Record ID">
            <input
              value={filters.recordId}
              maxLength={256}
              onChange={(event) => setFilters({ ...filters, recordId: event.target.value })}
            />
          </Field>
          <Field label="Actor ID">
            <input
              list="record-audit-members"
              value={filters.actorId}
              maxLength={256}
              onChange={(event) => setFilters({ ...filters, actorId: event.target.value })}
            />
            <datalist id="record-audit-members">
              {data.members.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.name}
                </option>
              ))}
            </datalist>
          </Field>
        </div>
        <button className="btn primary" type="submit">
          Search
        </button>
      </form>
      {loading && <p role="status">Loading audit entries…</p>}
      {error && <p role="alert">{error}</p>}
      {page &&
        (page.entries.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  <th scope="col">Record</th>
                  <th scope="col">Actor</th>
                  <th scope="col">Change</th>
                </tr>
              </thead>
              <tbody>
                {page.entries.map((entry) => (
                  <tr key={entry.id}>
                    <td>
                      <time dateTime={entry.at}>{new Date(entry.at).toLocaleString()}</time>
                    </td>
                    <td>
                      {entry.entity === 'contacts' ? 'Contact' : 'Deal'}
                      <br />
                      <code>{entry.recordId}</code>
                    </td>
                    <td>
                      {entry.actorId ? people.get(entry.actorId) || entry.actorId : 'System'}
                      {entry.agent && (
                        <small>
                          {' '}
                          ·{' '}
                          {
                            { key: 'MCP key', oauth: 'MCP app', shared: 'Shared MCP', playbook: 'Playbook' }[
                              entry.agent
                            ]
                          }
                        </small>
                      )}
                    </td>
                    <td>
                      {actions[entry.action]}
                      {entry.fields.length > 0 && (
                        <div>{entry.fields.map((field) => fieldLabels[field] ?? field).join(', ')}</div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p role="status">No matching audit entries.</p>
        ))}
      {(query.before !== null || page?.nextBefore != null) && (
        <div className="actions">
          {query.before !== null && (
            <button className="btn" type="button" onClick={() => load(query.filters, null)}>
              Newest entries
            </button>
          )}
          {page?.nextBefore != null && (
            <button className="btn" type="button" onClick={() => load(query.filters, page.nextBefore)}>
              Older entries
            </button>
          )}
        </div>
      )}
    </Modal>
  )
}
