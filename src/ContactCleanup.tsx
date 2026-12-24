import { useEffect, useState } from 'react'
import { api, Field, Modal, Toggle } from './ui'
import { emptyFilters, importedName, type Criteria, type FilterCatalog } from './contact-filters'
import { tagList } from './crm-data'
import type { PageProps } from './model'
import {
  matchKinds,
  mergeFields,
  undoDays,
  type BulkPreview,
  type Candidate,
  type CleanupRecord,
  type DuplicateGroup,
  type DuplicatePage,
  type MatchKind,
  type MergeField,
  type MergePreview,
  type UndoResult,
} from './contact-cleanup'
import './contact-cleanup.css'

type Props = PageProps & {
  close: () => void
  /** Start a bulk edit from the Contacts view. */
  selected?: string[]
  filters?: Criteria
  /** Called after contacts change, so an open list can reload. */
  changed?: () => void
}
type Tab = 'duplicates' | 'edit' | 'history'
const post = <T,>(body: unknown) => api<T>('contact-cleanup', body)
const text = (e: unknown) => (e instanceof Error ? e.message : 'The request failed. Try again.')
const people = (n: number) => n.toLocaleString() + (n === 1 ? ' contact' : ' contacts')

export default function ContactCleanup(props: Props) {
  const { close, me, demo } = props
  const [tab, show] = useState<Tab>(props.selected?.length ? 'edit' : 'duplicates')
  const [busy, setBusy] = useState(false)
  const allowed = me.role === 'admin' && !demo
  async function done(message: string) {
    props.notify(message)
    props.changed?.()
    await props.refresh()
  }
  return (
    <Modal title="Clean up contacts" wide onClose={() => !busy && close()}>
      {!allowed ? (
        <p>
          {demo
            ? 'Contact cleanup is not available in the sample workspace.'
            : 'Ask an administrator to clean up contacts.'}
        </p>
      ) : (
        <div className="cleanup">
          <div className="tabs" role="group" aria-label="Cleanup tools">
            {(
              [
                ['duplicates', 'Duplicates'],
                ['edit', 'Bulk edit'],
                ['history', 'History'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={tab === key}
                className={tab === key ? 'selected' : ''}
                disabled={busy}
                onClick={() => show(key)}
              >
                {label}
              </button>
            ))}
          </div>
          {tab === 'duplicates' && <Duplicates done={done} working={setBusy} />}
          {tab === 'edit' && (
            <BulkEdit done={done} working={setBusy} selected={props.selected} filters={props.filters} />
          )}
          {tab === 'history' && <History done={done} working={setBusy} />}
        </div>
      )}
    </Modal>
  )
}

type Tool = { done: (message: string) => Promise<void>; working: (busy: boolean) => void }
/** One request at a time, with the modal held open while a change is being written. */
function useRequest(working: Tool['working']) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function run(task: () => Promise<void>) {
    setBusy(true)
    working(true)
    setError('')
    try {
      await task()
    } catch (e) {
      setError(text(e))
    }
    setBusy(false)
    working(false)
  }
  return { busy, error, run, clear: () => setError('') }
}
const Problem = ({ children }: { children: string }) =>
  children ? (
    <p className="request-error" role="alert">
      {children}
    </p>
  ) : null

function Duplicates({ done, working }: Tool) {
  const [kind, setKind] = useState<MatchKind>('email')
  const [offset, setOffset] = useState(0)
  const [version, reload] = useState(0)
  const [page, setPage] = useState<DuplicatePage>()
  const [failed, fail] = useState('')
  const [review, setReview] = useState<Candidate[]>()
  const { busy, error, run } = useRequest(working)
  useEffect(() => {
    let stale = false
    setPage(undefined)
    fail('')
    post<DuplicatePage>({ action: 'duplicates', kind, offset }).then(
      (next) => {
        if (stale) return
        if (!next.groups.length && offset) setOffset(0)
        else setPage(next)
      },
      (e) => !stale && fail(text(e)),
    )
    return () => {
      stale = true
    }
  }, [kind, offset, version])
  if (review)
    return (
      <Merge
        contacts={review}
        working={working}
        back={() => setReview(undefined)}
        done={async (message) => {
          setReview(undefined)
          reload((n) => n + 1)
          await done(message)
        }}
      />
    )
  return (
    <div className="stack">
      <Field label="Find contacts with">
        <select
          value={kind}
          disabled={busy}
          onChange={(e) => {
            setKind(e.target.value as MatchKind)
            setOffset(0)
          }}
        >
          {Object.entries(matchKinds).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      {kind !== 'email' && (
        <p className="cleanup-hint">
          {kind === 'phone'
            ? 'Coworkers and families can share a number. Check the names before merging.'
            : 'Different people can share a name. Check the addresses before merging.'}
        </p>
      )}
      <Problem>{error || failed}</Problem>
      {failed && (
        <button type="button" className="btn" onClick={() => reload((n) => n + 1)}>
          Try again
        </button>
      )}
      {!page && !failed && <p role="status">Checking contacts…</p>}
      {page && !page.groups.length && <p role="status">No duplicates found.</p>}
      {page?.groups.map((group) => (
        <Group
          key={group.key + group.signature}
          group={group}
          busy={busy}
          review={setReview}
          keep={() =>
            run(async () => {
              await post({ action: 'keep-separate', kind, key: group.key, signature: group.signature })
              reload((n) => n + 1)
            })
          }
        />
      ))}
      {page && page.total > 20 && (
        <div className="cleanup-row">
          <span className="cleanup-hint">
            {offset + 1}–{Math.min(offset + 20, page.total)} of {page.total.toLocaleString()} groups
          </span>
          <button
            type="button"
            className="btn small"
            disabled={!offset}
            onClick={() => setOffset(offset - 20)}
          >
            Previous
          </button>
          <button
            type="button"
            className="btn small"
            disabled={offset + 20 >= page.total}
            onClick={() => setOffset(offset + 20)}
          >
            Next
          </button>
        </div>
      )}
    </div>
  )
}

function Group({
  group,
  busy,
  review,
  keep,
}: {
  group: DuplicateGroup
  busy: boolean
  review: (contacts: Candidate[]) => void
  keep: () => void
}) {
  const [picked, pick] = useState(() => group.contacts.map((c) => c.id))
  return (
    <section className="cleanup-card" aria-label={people(group.count) + ', ' + group.contacts[0]?.name}>
      {group.contacts.map((c) => (
        <label className="cleanup-person" key={c.id}>
          <input
            type="checkbox"
            checked={picked.includes(c.id)}
            onChange={(e) => pick(e.target.checked ? [...picked, c.id] : picked.filter((id) => id !== c.id))}
          />
          <span>
            <strong>{c.name || 'No name'}</strong>
            <small>{[c.company, c.email, c.phone].filter(Boolean).join(' · ')}</small>
          </span>
          <small>{c.deals === 1 ? '1 deal' : c.deals + ' deals'}</small>
        </label>
      ))}
      {group.count > group.contacts.length && (
        <p className="cleanup-hint">
          Showing {group.contacts.length} of {group.count.toLocaleString()}. Merge these first to see the
          rest.
        </p>
      )}
      <div className="cleanup-row">
        <button type="button" className="btn small" disabled={busy} onClick={keep}>
          Keep separate
        </button>
        <button
          type="button"
          className="btn small primary"
          disabled={busy || picked.length < 2}
          onClick={() => review(group.contacts.filter((c) => picked.includes(c.id)))}
        >
          Review merge
        </button>
      </div>
    </section>
  )
}

function Merge({ contacts, back, done, working }: Tool & { contacts: Candidate[]; back: () => void }) {
  const [keepId, setKeep] = useState(() => contacts.reduce((best, c) => (c.deals > best.deals ? c : best)).id)
  const [choices, choose] = useState<Partial<Record<MergeField, string>>>({})
  const [preview, setPreview] = useState<MergePreview>()
  const [failed, fail] = useState('')
  const [attempt, again] = useState(0)
  const { busy, error, run, clear } = useRequest(working)
  useEffect(() => {
    let stale = false
    setPreview(undefined)
    fail('')
    post<MergePreview>({ action: 'preview-merge', ids: contacts.map((c) => c.id), keepId, choices }).then(
      (next) => !stale && setPreview(next),
      (e) => !stale && fail(text(e)),
    )
    return () => {
      stale = true
    }
  }, [contacts, keepId, choices, attempt])
  const facts = (list: MergePreview['moves']) =>
    list.map((m) => m.label + ': ' + m.count.toLocaleString()).join(' · ')
  return (
    <div className="stack">
      <Field label="Contact to keep">
        <select
          value={keepId}
          disabled={busy}
          onChange={(e) => {
            clear()
            choose({})
            setKeep(e.target.value)
          }}
        >
          {contacts.map((c) => (
            <option key={c.id} value={c.id}>
              {[
                c.name || 'No name',
                c.company,
                c.email || c.phone,
                c.deals + (c.deals === 1 ? ' deal' : ' deals'),
              ]
                .filter(Boolean)
                .join(' · ')}
            </option>
          ))}
        </select>
      </Field>
      <div className="form-grid">
        {mergeFields.map((field) => {
          const options = contacts.filter(
            (c, i) => c[field].trim() && contacts.findIndex((o) => o[field].trim() === c[field].trim()) === i,
          )
          if (options.length < 2) return null
          const kept = contacts.find((c) => c.id === (choices[field] ?? keepId))!
          const value = options.find((c) => c[field].trim() === kept[field].trim()) ?? options[0]
          return (
            <Field key={field} label={field[0].toUpperCase() + field.slice(1)}>
              <select
                value={value.id}
                disabled={busy}
                onChange={(e) => {
                  clear()
                  choose({ ...choices, [field]: e.target.value })
                }}
              >
                {options.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c[field]}
                  </option>
                ))}
              </select>
            </Field>
          )
        })}
      </div>
      <Problem>{error || failed}</Problem>
      {!preview && !failed && <p role="status">Preparing preview…</p>}
      {preview && (
        <section className="cleanup-card" aria-label="Merge preview">
          <strong>{preview.after.name}</strong>
          <span>
            {[preview.after.company, preview.after.email, preview.after.phone].filter(Boolean).join(' · ')}
          </span>
          {preview.after.tags && <span>Tags: {preview.after.tags}</span>}
          <span>
            Email consent: {preview.after.emailConsent ? 'yes' : 'no'} · SMS consent:{' '}
            {preview.after.smsConsent ? 'yes' : 'no'}
          </span>
          {preview.moves.length > 0 && <span>Moves to this contact: {facts(preview.moves)}</span>}
          {preview.stops.length > 0 && (
            <span className="cleanup-warning">
              Will not be sent: {facts(preview.stops)}. Undo does not restart them.
            </span>
          )}
          {preview.consent.map((line) => (
            <span className="cleanup-warning" key={line}>
              {line}
            </span>
          ))}
          {preview.after.notes && (
            <details>
              <summary>Combined notes</summary>
              <p className="cleanup-notes">{preview.after.notes}</p>
            </details>
          )}
        </section>
      )}
      <div className="cleanup-row">
        <button type="button" className="btn" disabled={busy} onClick={back}>
          Back
        </button>
        {(error || failed) && (
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => {
              clear()
              again((n) => n + 1)
            }}
          >
            Preview again
          </button>
        )}
        <button
          type="button"
          className="btn primary"
          disabled={busy || !preview || !!error}
          onClick={() =>
            run(async () => {
              await post({ action: 'apply', id: preview!.id })
              await done('Contacts merged. You can undo this in History.')
            })
          }
        >
          {busy ? 'Merging…' : 'Merge ' + people(contacts.length)}
        </button>
      </div>
    </div>
  )
}

function BulkEdit({ done, working, selected, filters }: Tool & { selected?: string[]; filters?: Criteria }) {
  const [catalog, setCatalog] = useState<FilterCatalog>()
  const [unavailable, setUnavailable] = useState(false)
  const [useSelected, chooseSelected] = useState(!!selected?.length)
  const [criteria, setCriteria] = useState<Criteria>(filters ?? emptyFilters)
  const [form, setForm] = useState({
    add: '',
    remove: '',
    setCompany: false,
    company: '',
    field: '',
    value: '',
    withdrawEmail: false,
    withdrawSms: false,
  })
  const [preview, setPreview] = useState<BulkPreview>()
  const [approved, approve] = useState(false)
  const { busy, error, run, clear } = useRequest(working)
  useEffect(() => {
    let stale = false
    api<FilterCatalog>('contact-lists').then(
      (next) => !stale && setCatalog(next),
      () => !stale && setUnavailable(true),
    )
    return () => {
      stale = true
    }
  }, [])
  const set = (patch: Partial<typeof form>) => {
    clear()
    setForm({ ...form, ...patch })
  }
  const tag =
    criteria.rules.length === 1 && criteria.rules[0].field === 'tag' && criteria.rules[0].op === 'equals'
  const custom = criteria.rules.length > 0 && !tag
  const narrow = (patch: Partial<Criteria>) => {
    clear()
    setCriteria({ ...criteria, ...patch })
  }
  const nothing =
    !tagList(form.add).length &&
    !tagList(form.remove).length &&
    !form.setCompany &&
    !form.field.trim() &&
    !form.withdrawEmail &&
    !form.withdrawSms
  const everyone = !useSelected && !criteria.q.trim() && !criteria.list && !criteria.rules.length
  const describe = (v: BulkPreview['sample'][number]['before']) =>
    [
      v.tags !== undefined && 'Tags: ' + (v.tags || 'none'),
      v.company !== undefined && 'Company: ' + (v.company || 'blank'),
      v.custom !== undefined && form.field.trim() + ': ' + (v.custom || 'blank'),
    ]
      .filter(Boolean)
      .join(' · ')
  if (preview)
    return (
      <div className="stack">
        <section className="cleanup-card" aria-label="Bulk edit preview">
          <strong>
            {people(preview.changed)} will change out of {preview.matched.toLocaleString()} matched
          </strong>
          {preview.emailWithdrawn > 0 && (
            <span className="cleanup-warning">
              Email consent will be withdrawn from {people(preview.emailWithdrawn)}. This cannot be undone
              here.
            </span>
          )}
          {preview.smsWithdrawn > 0 && (
            <span className="cleanup-warning">
              SMS consent will be withdrawn from {people(preview.smsWithdrawn)}. This cannot be undone here.
            </span>
          )}
          {preview.sample.map((row) => (
            <div key={row.id} className="cleanup-change">
              <b>{row.name || 'No name'}</b>
              {describe(row.before) && (
                <>
                  <small>Before · {describe(row.before)}</small>
                  <small>After · {describe(row.after)}</small>
                </>
              )}
            </div>
          ))}
          {preview.changed > preview.sample.length && preview.sample.length > 0 && (
            <small>Showing the first {preview.sample.length}.</small>
          )}
        </section>
        <Problem>{error}</Problem>
        {preview.changed > 0 && (
          <Toggle checked={approved} onChange={approve} label={'Change all ' + people(preview.changed)} />
        )}
        <div className="cleanup-row">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => {
              clear()
              setPreview(undefined)
            }}
          >
            Back
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={busy || !approved || !preview.changed || !!error}
            onClick={() =>
              run(async () => {
                await post({ action: 'apply', id: preview.id })
                setPreview(undefined)
                await done(people(preview.changed) + ' updated.')
              })
            }
          >
            {busy ? 'Applying…' : 'Apply changes'}
          </button>
        </div>
      </div>
    )
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault()
        void run(async () => {
          approve(false)
          setPreview(
            await post<BulkPreview>({
              action: 'preview-bulk',
              ...(useSelected ? { ids: selected } : { filters: criteria }),
              changes: {
                addTags: tagList(form.add),
                removeTags: tagList(form.remove),
                ...(form.setCompany ? { company: form.company } : {}),
                ...(form.field.trim() ? { field: { name: form.field, value: form.value } } : {}),
                withdrawEmail: form.withdrawEmail,
                withdrawSms: form.withdrawSms,
              },
            }),
          )
        })
      }}
    >
      {!!selected?.length && (
        <Toggle
          checked={useSelected}
          onChange={chooseSelected}
          label={'Only the ' + people(selected.length) + ' selected'}
        />
      )}
      {!useSelected && (
        <div className="form-grid">
          <Field label="Search">
            <input
              type="search"
              maxLength={200}
              value={criteria.q}
              onChange={(e) => narrow({ q: e.target.value })}
            />
          </Field>
          <Field label="List">
            <select value={criteria.list} onChange={(e) => narrow({ list: e.target.value })}>
              <option value="">All contacts</option>
              {catalog?.lists.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
              {catalog?.tags
                .filter((t) => t.toLowerCase().startsWith('list:'))
                .map((t) => (
                  <option key={t} value={t}>
                    {importedName(t)}
                  </option>
                ))}
              {criteria.list && !catalog && <option value={criteria.list}>Current list</option>}
            </select>
          </Field>
          {custom ? (
            <div className="cleanup-row span-2">
              <span className="cleanup-hint">
                Uses {criteria.rules.length} {criteria.rules.length === 1 ? 'condition' : 'conditions'} from
                Contacts.
              </span>
              <button type="button" className="btn small" onClick={() => narrow({ rules: [] })}>
                Clear conditions
              </button>
            </div>
          ) : (
            <Field label="Tag">
              <select
                value={tag ? criteria.rules[0].value : ''}
                onChange={(e) =>
                  narrow({
                    rules: e.target.value ? [{ field: 'tag', op: 'equals', value: e.target.value }] : [],
                  })
                }
              >
                <option value="">Any tag</option>
                {(catalog?.tags ?? (tag ? [criteria.rules[0].value] : [])).map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </Field>
          )}
        </div>
      )}
      {unavailable && <p className="cleanup-hint">Lists and tags could not load. Search still works.</p>}
      {everyone && <p className="cleanup-warning">No filter is set. This edit covers every contact.</p>}
      <div className="form-grid">
        <Field label="Add tags">
          <input value={form.add} placeholder="client, 2027" onChange={(e) => set({ add: e.target.value })} />
        </Field>
        <Field label="Remove tags">
          <input value={form.remove} onChange={(e) => set({ remove: e.target.value })} />
        </Field>
        <Field label="Custom field">
          <input maxLength={200} value={form.field} onChange={(e) => set({ field: e.target.value })} />
        </Field>
        <Field label="Value (blank clears the field)">
          <input
            maxLength={2000}
            value={form.value}
            disabled={!form.field.trim()}
            onChange={(e) => set({ value: e.target.value })}
          />
        </Field>
      </div>
      <Toggle
        checked={form.setCompany}
        onChange={(setCompany) => set({ setCompany })}
        label="Change company"
      />
      {form.setCompany && (
        <Field label="Company (blank clears it)">
          <input maxLength={200} value={form.company} onChange={(e) => set({ company: e.target.value })} />
        </Field>
      )}
      <Toggle
        checked={form.withdrawEmail}
        onChange={(withdrawEmail) => set({ withdrawEmail })}
        label="Withdraw email consent"
      />
      <Toggle
        checked={form.withdrawSms}
        onChange={(withdrawSms) => set({ withdrawSms })}
        label="Withdraw SMS consent"
      />
      <Problem>{error}</Problem>
      <div className="cleanup-row">
        <button type="submit" className="btn primary" disabled={busy || nothing}>
          {busy ? 'Preparing…' : 'Preview changes'}
        </button>
      </div>
    </form>
  )
}

function History({ done, working }: Tool) {
  const [rows, setRows] = useState<CleanupRecord[]>()
  const [failed, fail] = useState('')
  const [version, reload] = useState(0)
  const [confirming, confirm] = useState('')
  const [result, setResult] = useState('')
  const { busy, error, run } = useRequest(working)
  useEffect(() => {
    let stale = false
    fail('')
    api<{ history: CleanupRecord[] }>('contact-cleanup').then(
      (r) => !stale && setRows(r.history),
      (e) => !stale && fail(text(e)),
    )
    return () => {
      stale = true
    }
  }, [version])
  return (
    <div className="stack">
      <p className="cleanup-hint">Changes can be undone for {undoDays} days. Later edits are kept.</p>
      <Problem>{error || failed}</Problem>
      {result && <p role="status">{result}</p>}
      {!rows && !failed && <p role="status">Loading history…</p>}
      {rows && !rows.length && <p>No merges or bulk edits yet.</p>}
      {rows?.map((row) => (
        <section className="cleanup-card" key={row.id} aria-label={row.title}>
          <strong>{row.title}</strong>
          <small>
            {row.actor} · {new Date(row.applied).toLocaleString()}
            {row.status === 'undone' ? ' · Undone' + (row.undoneBy ? ' by ' + row.undoneBy : '') : ''}
          </small>
          {row.undoable && (
            <div className="cleanup-row">
              {confirming === row.id ? (
                <>
                  <button type="button" className="btn small" disabled={busy} onClick={() => confirm('')}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn small primary"
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        const undone = await post<UndoResult>({ action: 'undo', id: row.id })
                        confirm('')
                        setResult(
                          [
                            people(undone.restored) + ' restored.',
                            undone.kept > 0 && people(undone.kept) + ' changed later and kept as is.',
                            ...undone.notes,
                          ]
                            .filter(Boolean)
                            .join(' '),
                        )
                        reload((n) => n + 1)
                        await done('Change undone.')
                      })
                    }
                  >
                    {busy ? 'Undoing…' : 'Confirm undo'}
                  </button>
                </>
              ) : (
                <button type="button" className="btn small" disabled={busy} onClick={() => confirm(row.id)}>
                  Undo
                </button>
              )}
            </div>
          )}
        </section>
      ))}
    </div>
  )
}
