import ContactFilters from './ContactFilters'
import { lazy, Suspense } from 'react'
import { useI18n } from './i18n'
import { viewColumns } from './view-columns'
import { hostedDemo } from './AIConnections'
import RelatedRecords from './RelatedRecords'
const RecordViews = lazy(() => import('./RecordViews'))
const ContactCleanup = lazy(() => import('./ContactCleanup'))
import CampaignButton from './CampaignButton'
import { contactPasses, emptyFilters, usable, type Criteria } from './contact-filters'
import { loadCheckpoint } from './import-csv'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  GripVertical,
  Plus,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react'
import { newId, type Contact, type Deal, type Stage } from './model'
import { api, Avatar, Field, FormActions, Modal, PageHeader, Toggle, money } from './ui'
import ContactActivity from './ContactActivity'
import ContactSelect from './ContactSelect'
import {
  contactsUrl,
  dealMatches,
  dealsUrl,
  fieldRows,
  finishContact,
  localDetail,
  mergeById,
  stageIsPartial,
  stageTotals,
  tagList,
  upsertById,
  type ContactDetail,
  type ContactPage,
  type CrmContact,
  type CrmProps,
  type DealPage,
  type FieldRow,
} from './crm-data'
import './crm.css'

export const colors = ['#bb9351', '#729788', '#879cc4', '#aa88a7', '#57926d', '#c87d64']
export function makeStages(names: string[], pipelineId: string): Stage[] {
  return names.map((name, i) => ({
    name,
    id: newId(),
    color: colors[i % colors.length],
    pipelineId,
    outcome: /^(closed )?won$/i.test(name) ? 'won' : /^(closed )?lost$/i.test(name) ? 'lost' : 'open',
  }))
}
const errorText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)
// Large workspaces load a bounded page per request; stop after this many all-duplicate pages in a row.
const SKIP_PAGES = 8

function useDebounced(value: string, ms = 250) {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms)
    return () => clearTimeout(timer)
  }, [value, ms])
  return debounced
}

export function ContactEditor({
  item,
  close,
  props,
  saved,
}: {
  item?: CrmContact
  close: () => void
  props: CrmProps
  /** Called with the stored contact so a paged list can replace its stale copy. */
  saved?: (contact: CrmContact) => void
}) {
  const { data, demo, me, go } = props
  const [c, setForm] = useState<CrmContact>(
    () =>
      item ?? {
        id: newId(),
        name: '',
        company: '',
        email: '',
        phone: '',
        notes: '',
        smsConsent: false,
        emailConsent: false,
      },
  )
  const [rows, setRows] = useState<FieldRow[]>(() => fieldRows(item?.customFields))
  const [remote, setRemote] = useState<ContactDetail | null>(null)
  const [activityError, setActivityError] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const dirty = useRef(false)
  // The copy the person started editing; the server compares it to detect concurrent changes.
  const original = useRef<CrmContact | undefined>(item)
  const set = (next: CrmContact) => {
    dirty.current = true
    setForm(next)
  }

  useEffect(() => {
    if (!item || demo) return
    const controller = new AbortController()
    api<ContactDetail>('contacts/' + encodeURIComponent(item.id), undefined, 'GET', controller.signal).then(
      (detail) => {
        setRemote(detail)
        if (detail.contact && !dirty.current) {
          original.current = detail.contact
          setForm(detail.contact)
          setRows(fieldRows(detail.contact.customFields))
        }
      },
      (e) => {
        if (!controller.signal.aborted) setActivityError(errorText(e, 'Activity is unavailable right now.'))
      },
    )
    return () => controller.abort()
  }, [item?.id, demo]) // eslint-disable-line react-hooks/exhaustive-deps
  const local = useMemo(() => (item && demo ? localDetail(data, item) : null), [data, item, demo])
  const detail = demo ? local : remote
  const canOpenDeals = me.role === 'admin' || me.access.includes('Pipeline')

  async function submit(e: { preventDefault: () => void }) {
    e.preventDefault()
    if (busy) return
    const next = finishContact(c, rows, original.current)
    setError('')
    if (demo) {
      if (await props.save({ contacts: upsertById(data.contacts, next) }, 'Contact saved')) {
        saved?.(next)
        close()
      }
      return
    }
    setBusy(true)
    try {
      const result = await api<{ contact?: CrmContact }>(
        'contacts',
        original.current ? { contact: next, original: original.current } : { contact: next },
      )
      saved?.(result.contact ?? next)
      await props.refresh()
      props.notify('Contact saved')
      close()
    } catch (e) {
      setError(errorText(e, 'Unable to save this contact.'))
      setBusy(false)
    }
  }
  return (
    <Modal title={item ? 'Edit contact' : 'New contact'} onClose={close}>
      <form onSubmit={submit}>
        <div className="form-grid">
          {(['name', 'company', 'email', 'phone'] as const).map((key) => (
            <Field key={key} label={key === 'name' ? 'Full name' : key[0].toUpperCase() + key.slice(1)}>
              <input
                type={key === 'email' ? 'email' : key === 'phone' ? 'tel' : 'text'}
                required={key === 'name'}
                value={c[key]}
                onChange={(e) => set({ ...c, [key]: e.target.value })}
                placeholder={key === 'phone' ? '+1 555 010 1000' : ''}
              />
            </Field>
          ))}
          <Field wide label="Tags">
            <input
              value={c.tags ?? ''}
              onChange={(e) => set({ ...c, tags: e.target.value })}
              placeholder="client, newsletter, referral"
            />
          </Field>
          <Field wide label="Notes">
            <textarea rows={4} value={c.notes} onChange={(e) => set({ ...c, notes: e.target.value })} />
          </Field>
          <fieldset className="custom-fields span-2">
            <legend>Custom fields</legend>
            {rows.map((row, i) => (
              <div className="custom-field" key={i}>
                <input
                  aria-label={'Custom field name ' + (i + 1)}
                  placeholder="Field name"
                  value={row.key}
                  onChange={(e) => {
                    dirty.current = true
                    setRows(rows.map((r, j) => (i === j ? { ...r, key: e.target.value } : r)))
                  }}
                />
                <input
                  aria-label={'Custom field value ' + (i + 1)}
                  placeholder="Value"
                  value={row.value}
                  onChange={(e) => {
                    dirty.current = true
                    setRows(rows.map((r, j) => (i === j ? { ...r, value: e.target.value } : r)))
                  }}
                />
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={'Remove custom field ' + (i + 1)}
                  onClick={() => {
                    dirty.current = true
                    setRows(rows.filter((_, j) => j !== i))
                  }}
                >
                  <Trash2 />
                </button>
              </div>
            ))}
            <button
              type="button"
              className="btn small"
              onClick={() => {
                dirty.current = true
                setRows([...rows, { key: '', value: '' }])
              }}
            >
              <Plus />
              Add field
            </button>
          </fieldset>
          <Toggle
            label="Email consent recorded"
            checked={c.emailConsent}
            onChange={(v) => set({ ...c, emailConsent: v })}
          />
          <Toggle
            label="SMS consent recorded"
            checked={c.smsConsent}
            onChange={(v) => set({ ...c, smsConsent: v })}
          />
        </div>
        {item && (
          <ContactActivity
            detail={detail}
            stages={data.stages}
            error={activityError}
            openDeal={
              canOpenDeals
                ? (id) => {
                    close()
                    go('Pipeline', id)
                  }
                : undefined
            }
          />
        )}
        {error && (
          <p className="request-error" role="alert">
            {error}
          </p>
        )}
        {item && !demo && !hostedDemo && <RelatedRecords type="contacts" id={item.id} />}
        <FormActions
          close={close}
          submit={item ? 'Save contact' : 'Create contact'}
          disabled={!c.name.trim() || busy}
        />
      </form>
    </Modal>
  )
}

interface RemoteContacts {
  q: string
  rows: CrmContact[]
  /** Server offset of the next page; rows can be fewer because duplicates of the snapshot are skipped. */
  next: number
  total: number
  loading: boolean
  error: string
}

export function Contacts(
  props: CrmProps & { openId?: string; openImport?: () => void; openCsv?: () => void },
) {
  const { data, me, demo, contactCount, openImport, openId } = props
  const { t } = useI18n()
  const [cleanup, showCleanup] = useState(false)
  const [views, showViews] = useState(false)
  const pending = me.role === 'admin' && !demo && openImport ? loadCheckpoint() : undefined
  const [filters, setFilters] = useState<Criteria>(emptyFilters)
  const [selected, select] = useState<string[]>([])
  const [version, bump] = useState(0)
  const lastCount = useRef(contactCount)
  useEffect(() => {
    if (lastCount.current !== contactCount) {
      lastCount.current = contactCount
      bump((n) => n + 1)
    }
  }, [contactCount])
  const change = (next: Criteria) => {
    select([])
    setFilters(next)
  }
  const [edit, set] = useState<CrmContact | null | undefined>(() =>
    data.contacts.find((c) => c.id === openId),
  )
  const [remote, setRemote] = useState<RemoteContacts | null>(null)
  const query = { ...filters, q: filters.q.trim(), rules: filters.rules.filter(usable) }
  const incomplete = query.rules.length !== filters.rules.length
  const advanced = !!(query.list || query.rules.length)
  const term = advanced ? JSON.stringify(query) : query.q
  const debounced = useDebounced(term)
  const current = useRef(term)
  current.current = term
  // The snapshot is complete unless the server says it holds more contacts than the snapshot carries.
  const partial = !demo && (advanced || (contactCount !== undefined && contactCount > data.contacts.length))
  const requestPage = (offset: number, signal?: AbortSignal) =>
    advanced
      ? api<ContactPage>('contact-lists', { action: 'query', filters: query, offset }, 'POST', signal)
      : api<ContactPage>(contactsUrl(query.q, offset), undefined, 'GET', signal)

  // A contact outside the snapshot (opened from Inbox or search) is fetched on demand.
  useEffect(() => {
    if (!openId || demo || data.contacts.some((c) => c.id === openId)) return
    const controller = new AbortController()
    api<{ contact?: CrmContact }>(
      'contacts/' + encodeURIComponent(openId),
      undefined,
      'GET',
      controller.signal,
    ).then(
      (r) => r.contact && set(r.contact),
      (e) => {
        if (!controller.signal.aborted) props.notify(errorText(e, 'That contact is no longer available.'))
      },
    )
    return () => controller.abort()
  }, [openId]) // eslint-disable-line react-hooks/exhaustive-deps

  // The request key includes every rule and the selected list, so late pages cannot replace newer results.
  useEffect(() => {
    if (term !== debounced || incomplete) return
    if (!partial || !debounced) {
      setRemote((r) => (r && r.q === '' ? r : null))
      return
    }
    const controller = new AbortController()
    setRemote({ q: debounced, rows: [], next: 0, total: 0, loading: true, error: '' })
    requestPage(0, controller.signal).then(
      (page) =>
        !controller.signal.aborted &&
        setRemote({
          q: debounced,
          rows: page.contacts,
          next: page.contacts.length,
          total: page.total,
          loading: false,
          error: '',
        }),
      (e) => {
        if (!controller.signal.aborted)
          setRemote({
            q: debounced,
            rows: [],
            next: 0,
            total: 0,
            loading: false,
            error: errorText(e, 'Search failed.'),
          })
      },
    )
    return () => controller.abort()
  }, [debounced, partial, term, version, incomplete])

  async function loadMore() {
    const base: RemoteContacts =
      remote && remote.q === term
        ? remote
        : { q: term, rows: [], next: 0, total: contactCount ?? 0, loading: false, error: '' }
    setRemote({ ...base, loading: true, error: '' })
    // Browsing starts from the snapshot's recent rows, so skip pages that add nothing new.
    const seen = new Set<string>([
      ...(term ? [] : data.contacts.map((c) => c.id)),
      ...base.rows.map((c) => c.id),
    ])
    let { rows, next, total } = base
    try {
      for (let attempt = 0; attempt < SKIP_PAGES; attempt++) {
        const page = await requestPage(next)
        const fresh = page.contacts.filter((c) => !seen.has(c.id))
        fresh.forEach((c) => seen.add(c.id))
        rows = [...rows, ...fresh]
        next += page.contacts.length
        total = page.total
        if (fresh.length || !page.contacts.length || next >= total) break
      }
      if (current.current === base.q) setRemote({ q: base.q, rows, next, total, loading: false, error: '' })
    } catch (e) {
      if (current.current === base.q)
        setRemote({ ...base, rows, next, total, loading: false, error: errorText(e, 'Unable to load more.') })
    }
  }

  const matches = data.contacts.filter((c) => contactPasses(c, query))
  const live = remote && remote.q === term ? remote : null
  const contacts: CrmContact[] = incomplete
    ? []
    : advanced && !demo
      ? (live?.rows ?? [])
      : !partial
        ? matches
        : !term
          ? mergeById<CrmContact>(data.contacts, live?.rows ?? [])
          : live
            ? mergeById<CrmContact>(live.rows, matches)
            : matches
  const total = incomplete
    ? undefined
    : !partial
      ? contacts.length
      : term
        ? live?.error || (live?.loading && !live.rows.length)
          ? undefined
          : live?.total
        : (live?.total ?? contactCount)
  const more =
    !incomplete &&
    partial &&
    (live ? live.next < live.total : !term && (contactCount ?? 0) > data.contacts.length)
  const searching = !incomplete && partial && Boolean(term) && (!live || live.loading)
  const dealCount = (c: Contact) => {
    const n = data.deals.filter((d) => d.contactId === c.id).length
    const partialDeals =
      props.dealTotals &&
      Object.values(props.dealTotals).reduce((total, s) => total + s.count, 0) > data.deals.length
    return partialDeals ? (n ? String(n) + '+' : '—') : String(n)
  }
  const refreshFilters = () => {
    select([])
    bump((n) => n + 1)
  }
  const replace = (next: CrmContact) => {
    setRemote((r) => r && { ...r, rows: r.rows.map((c) => (c.id === next.id ? next : c)) })
    refreshFilters()
  }
  return (
    <>
      <PageHeader
        title={t(['Contacts', 'Contactos', 'Contacts'])}
        description={
          (contactCount ?? data.contacts.length).toLocaleString() +
          t([' people in your address book', ' personas en tu agenda', ' personnes dans votre carnet'])
        }
        actions={
          <>
            {props.openCsv && me.role === 'admin' && (
              <button className="btn" onClick={props.openCsv}>
                <Upload />
                {t(['Upload CSV', 'Subir CSV', 'Importer un CSV'])}
              </button>
            )}
            {openImport && me.role === 'admin' && (
              <button className="btn" onClick={openImport}>
                <Sparkles />
                {t(['Import from CRM', 'Importar desde CRM', 'Importer depuis un CRM'])}
              </button>
            )}
            <button className="btn primary" onClick={() => set(null)}>
              <Plus />
              {t(['New contact', 'Nuevo contacto', 'Nouveau contact'])}
            </button>
          </>
        }
      />
      <div className="tabs">
        <button className={!views ? 'selected' : ''} onClick={() => showViews(false)}>
          {t(['Directory', 'Directorio', 'Répertoire'])}
        </button>
        <button
          className={views ? 'selected' : ''}
          onClick={() => {
            select([])
            showViews(true)
          }}
        >
          {t(['Saved views', 'Vistas guardadas', 'Vues enregistrées'])}
        </button>
        {!demo && !hostedDemo && (
          <>
            <button onClick={() => props.go('Contacts', 'collections')}>
              {t(['Custom objects', 'Objetos personalizados', 'Objets personnalisés'])}
            </button>
            {me.role === 'admin' && (
              <button onClick={() => showCleanup(true)}>
                {t(['Clean up contacts', 'Depurar contactos', 'Nettoyer les contacts'])}
              </button>
            )}
          </>
        )}
      </div>
      {cleanup && me.role === 'admin' && !demo && !hostedDemo && (
        <Suspense fallback={<p role="status">Loading…</p>}>
          <ContactCleanup
            {...props}
            selected={selected}
            filters={filters}
            close={() => {
              showCleanup(false)
              refreshFilters()
            }}
          />
        </Suspense>
      )}
      {(pending?.pendingFinal || pending?.finalPass) && (
        <div className="card inset stack">
          <strong>Final CRM import pending</strong>
          <p>
            {pending.finalPass
              ? 'Keep old entries paused. Resume the final import and reconcile changes before switching off the old CRM.'
              : 'Keep adding records in the old CRM. Hold changes to fields and automations. At the cutoff, pause old entries and import the remaining records before retiring it.'}
          </p>
          <div>
            <button className="btn small" onClick={openImport}>
              Review cutover
            </button>
          </div>
        </div>
      )}
      <div className="card table-card">
        <ContactFilters
          campaign={
            !selected.length && <CampaignButton me={me} demo={demo} filters={filters} disabled={incomplete} />
          }
          criteria={filters}
          change={change}
          rows={data.contacts}
          demo={!!demo}
          selected={selected}
          clearSelected={() => select([])}
          total={total}
          loading={searching || incomplete}
          version={version}
          refresh={refreshFilters}
          notify={props.notify}
        />
        {views ? (
          <Suspense fallback={<p role="status">Opening views…</p>}>
            {partial && (
              <p className="muted">
                Views use the contacts loaded below. Use the directory filters above to search all contacts.
              </p>
            )}
            <RecordViews
              storageKey={'crm-views:' + (demo ? 'demo:' : '') + me.id + ':contacts'}
              columns={viewColumns.Contacts}
              shared={demo || hostedDemo ? undefined : { area: 'Contacts', publish: me.role === 'admin' }}
              rows={contacts.map((c) => ({
                id: c.id,
                values: {
                  name: c.name,
                  company: c.company,
                  email: c.email,
                  phone: c.phone,
                  tags: c.tags ?? '',
                  emailConsent: c.emailConsent ? 'Yes' : 'No',
                  smsConsent: c.smsConsent ? 'Yes' : 'No',
                },
              }))}
              onOpen={(id) => set(contacts.find((c) => c.id === id))}
              editableKeys={['name', 'company', 'tags']}
              onEdit={async (id, key, value) => {
                const original = contacts.find((c) => c.id === id)
                if (!original || !['name', 'company', 'tags'].includes(key))
                  throw new Error('Reopen the contact to edit that field.')
                if (key === 'name' && !value.trim()) throw new Error('Enter a full name.')
                const contact = { ...original, [key]: value.trim() }
                if (demo) {
                  if (!(await props.save({ contacts: upsertById(data.contacts, contact) }, 'Contact saved')))
                    throw new Error('Could not save contact.')
                  replace(contact)
                } else {
                  const result = await api<{ contact: CrmContact }>('contacts', { contact, original })
                  replace(result.contact ?? contact)
                  await props.refresh()
                }
              }}
            />
          </Suspense>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  {!demo && (
                    <th className="cf-check">
                      <input
                        type="checkbox"
                        aria-label="Select loaded contacts"
                        disabled={!contacts.length || contacts.length > 1000}
                        checked={!!contacts.length && selected.length === contacts.length}
                        onChange={(e) => select(e.target.checked ? contacts.map((c) => c.id) : [])}
                      />
                    </th>
                  )}
                  <th>Name</th>
                  <th>Company</th>
                  <th>Email</th>
                  <th>Phone</th>
                  <th>Deals</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {contacts.map((c) => {
                  const tags = tagList(c.tags)
                  return (
                    <tr key={c.id} onClick={() => set(c)}>
                      {!demo && (
                        <td className="cf-check" onClick={(e) => e.stopPropagation()}>
                          <input
                            aria-label={'Select ' + c.name}
                            type="checkbox"
                            disabled={selected.length >= 1000 && !selected.includes(c.id)}
                            checked={selected.includes(c.id)}
                            onChange={(e) =>
                              select(
                                e.target.checked ? [...selected, c.id] : selected.filter((id) => id !== c.id),
                              )
                            }
                          />
                        </td>
                      )}
                      <td>
                        <button className="person">
                          <Avatar name={c.name} />
                          {c.name}
                        </button>
                        {tags.length > 0 && (
                          <span className="tag-row">
                            {tags.slice(0, 3).map((t) => (
                              <span className="tag-chip" key={t}>
                                {t}
                              </span>
                            ))}
                            {tags.length > 3 && <span className="tag-chip">+{tags.length - 3}</span>}
                          </span>
                        )}
                      </td>
                      <td>{c.company || '—'}</td>
                      <td>{c.email || '—'}</td>
                      <td>{c.phone || '—'}</td>
                      <td>{dealCount(c)}</td>
                      <td>
                        <ArrowUpRight size={15} />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        {!views && !contacts.length && !searching && !incomplete && !live?.error && (
          <div className="empty">
            {term ? 'No contacts match your search.' : 'Add your first contact to start a conversation.'}
          </div>
        )}
        {partial && !incomplete && (
          <div className="crm-more" role="status" aria-live="polite">
            <small>
              {searching
                ? 'Searching all contacts…'
                : live?.error ||
                  `Showing ${contacts.length.toLocaleString()}${total !== undefined && total > contacts.length ? ' of ' + total.toLocaleString() : ''}`}
            </small>
            {more && (
              <button className="btn small" disabled={live?.loading} onClick={() => void loadMore()}>
                Load more
              </button>
            )}
          </div>
        )}
      </div>
      {edit !== undefined && (
        <ContactEditor props={props} item={edit ?? undefined} saved={replace} close={() => set(undefined)} />
      )}
    </>
  )
}

export function DealEditor({
  item,
  close,
  props,
  stageId,
  contact,
  saved,
}: {
  item?: Deal
  close: () => void
  props: CrmProps
  stageId?: string
  /** The linked contact when the caller already has it (GET deals/:id or a loaded lane). */
  contact?: Contact
  /** Called with the stored deal so a paged lane can drop its stale copy. */
  saved?: (deal: Deal) => void
}) {
  const { data, save, me, demo } = props
  const [d, set] = useState<Deal>(
    () =>
      item ?? {
        id: newId(),
        title: '',
        value: 0,
        ownerId: me.id,
        contactId: '',
        notes: '',
        stageId: stageId || data.stages[0]?.id || '',
        updatedAt: '',
      },
  )
  const [value, setValue] = useState(item ? String(item.value) : '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit(e: { preventDefault: () => void }) {
    e.preventDefault()
    if (busy) return
    const next = { ...d, value: Number(value), updatedAt: new Date().toISOString() }
    setError('')
    if (demo) {
      if (await save({ deals: upsertById(data.deals, next) }, 'Deal saved')) {
        saved?.(next)
        close()
      }
      return
    }
    setBusy(true)
    try {
      const result = await api<{ deal?: Deal }>(
        'deals',
        item ? { deal: next, original: item } : { deal: next },
      )
      saved?.(result.deal ?? next)
      await props.refresh()
      props.notify('Deal saved')
      close()
    } catch (e) {
      setError(errorText(e, 'Unable to save this deal.'))
      setBusy(false)
    }
  }
  return (
    <Modal title={item ? 'Deal details' : 'New deal'} onClose={close}>
      <form onSubmit={submit}>
        <div className="form-grid">
          <Field wide label="Deal name">
            <input required value={d.title} onChange={(e) => set({ ...d, title: e.target.value })} />
          </Field>
          <Field label="Value (USD)">
            <input
              type="number"
              min="0"
              step=".01"
              required
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </Field>
          <ContactSelect
            data={data}
            demo={demo}
            value={d.contactId}
            contact={contact}
            label="Contact"
            empty="Unassigned"
            onChange={(id) => set({ ...d, contactId: id })}
          />
          <Field label="Pipeline stage">
            <select required value={d.stageId} onChange={(e) => set({ ...d, stageId: e.target.value })}>
              {data.pipelines.map((p) => (
                <optgroup key={p.id} label={p.name}>
                  {data.stages
                    .filter((s) => s.pipelineId === p.id)
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
          </Field>
          <Field label="Owner">
            <select
              disabled={me.role === 'member'}
              value={d.ownerId}
              onChange={(e) => set({ ...d, ownerId: e.target.value })}
            >
              {data.members
                .filter((m) => m.active)
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
            </select>
          </Field>
          <Field wide label="Notes">
            <textarea rows={3} value={d.notes} onChange={(e) => set({ ...d, notes: e.target.value })} />
          </Field>
        </div>
        {item && !demo && !hostedDemo && (me.role === 'admin' || me.access.includes('Contacts')) && (
          <RelatedRecords type="deals" id={item.id} />
        )}
        {error && (
          <p className="request-error" role="alert">
            {error}
          </p>
        )}
        <FormActions
          close={close}
          disabled={!d.title.trim() || !d.stageId || busy}
          submit={item ? 'Save deal' : 'Create deal'}
        />
      </form>
    </Modal>
  )
}
function PipelineEditor({
  pipelineId,
  props,
  close,
}: {
  pipelineId: string
  props: CrmProps
  close: (id?: string) => void
}) {
  const { data, save, dealTotals } = props
  const [id] = useState(() => pipelineId || newId())
  const [name, setName] = useState(data.pipelines.find((p) => p.id === id)?.name ?? '')
  const [rows, setRows] = useState(() =>
    pipelineId
      ? data.stages.filter((s) => s.pipelineId === id)
      : makeStages(['Inquiry', 'Proposal', 'Won', 'Lost'], id),
  )
  const change = (i: number, v: Partial<Stage>) => setRows(rows.map((s, j) => (i === j ? { ...s, ...v } : s)))
  function move(i: number, dir: number) {
    const next = [...rows]
    const row = next.splice(i, 1)[0]
    next.splice(i + dir, 0, row)
    setRows(next)
  }
  return (
    <Modal title={pipelineId ? 'Customize pipeline' : 'Create pipeline'} onClose={() => close()} wide>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          if (
            await save(
              {
                pipelines: upsertById(data.pipelines, { id, name }),
                stages: [...data.stages.filter((s) => s.pipelineId !== id), ...rows],
              },
              'Pipeline saved',
            )
          )
            close(id)
        }}
      >
        <Field label="Pipeline name">
          <input required value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <p className="label-hint">Stages · Move any linked deals or workflows before removing a stage.</p>
        {rows.map((s, i) => {
          // Server totals cover deals the snapshot does not carry.
          const inUse =
            data.deals.some((d) => d.stageId === s.id) ||
            (dealTotals?.[s.id]?.count ?? 0) > 0 ||
            data.rules.some((r) => r.stageId === s.id)
          return (
            <div className="stage-editor" key={s.id}>
              <input
                aria-label="Stage color"
                type="color"
                value={s.color}
                onChange={(e) => change(i, { color: e.target.value })}
              />
              <input
                aria-label="Stage name"
                required
                value={s.name}
                onChange={(e) => change(i, { name: e.target.value })}
              />
              <select
                aria-label="Stage outcome"
                value={s.outcome}
                onChange={(e) => change(i, { outcome: e.target.value as Stage['outcome'] })}
              >
                <option value="open">Open</option>
                <option value="won">Won</option>
                <option value="lost">Lost</option>
              </select>
              <button
                type="button"
                className="icon-btn"
                aria-label="Move up"
                disabled={!i}
                onClick={() => move(i, -1)}
              >
                <ArrowUp />
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label="Move down"
                disabled={i === rows.length - 1}
                onClick={() => move(i, 1)}
              >
                <ArrowDown />
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label="Remove stage"
                disabled={inUse || rows.length === 1}
                onClick={() => setRows(rows.filter((x) => x !== s))}
              >
                <Trash2 />
              </button>
            </div>
          )
        })}
        <button
          className="btn small"
          type="button"
          onClick={() => setRows([...rows, ...makeStages(['New stage'], id)])}
        >
          <Plus />
          Add stage
        </button>
        <FormActions
          close={() => close()}
          submit="Save pipeline"
          disabled={!name.trim() || !rows.length || rows.some((s) => !s.name.trim())}
        />
      </form>
    </Modal>
  )
}

// Server-backed older deals for one lane. `q` ties the rows to the search term they answer.
interface Lane {
  q: string
  deals: Deal[]
  next: number
  total: number
  value: number
  loading: boolean
  error: string
}

export function Pipeline(props: CrmProps & { openId?: string }) {
  const [views, showViews] = useState(false)
  const { data, me, save, demo, dealTotals, openId } = props
  const item = data.deals.find((d) => d.id === openId)
  const targetStageId = item?.stageId ?? openId
  const [id, select] = useState(
    data.stages.find((s) => s.id === targetStageId)?.pipelineId ?? data.pipelines[0]?.id ?? '',
  )
  const [editor, edit] = useState<string>()
  const [deal, setDeal] = useState<{ item?: Deal; stageId?: string; contact?: Contact } | null>(
    item ? { item } : null,
  )
  const stages = data.stages.filter((s) => s.pipelineId === id)
  const admin = me.role === 'admin'
  const [over, setOver] = useState('')
  const [query, setQuery] = useState('')
  const [lanes, setLanes] = useState<Record<string, Lane>>({})
  const [extraContacts, setExtraContacts] = useState<Contact[]>([])
  const term = query.trim()
  const debounced = useDebounced(term, 300)
  const current = useRef(term)
  current.current = term

  const localByStage = (stageId: string) => data.deals.filter((d) => d.stageId === stageId)
  // Stages whose server total exceeds what the snapshot carries; only these ever need remote requests.
  const partialIds = stages
    .filter((s) => !demo && stageIsPartial(s, localByStage(s.id), dealTotals))
    .map((s) => s.id)
    .join('|')
  const contactOf = useMemo(() => {
    const map = new Map<string, Contact>()
    for (const c of [...extraContacts, ...data.contacts]) map.set(c.id, c)
    return (cid: string) => map.get(cid)
  }, [data.contacts, extraContacts])
  const known = useMemo(() => {
    const map = new Map<string, Deal>()
    for (const lane of Object.values(lanes)) for (const d of lane.deals) map.set(d.id, d)
    for (const d of data.deals) map.set(d.id, d)
    return map
  }, [data.deals, lanes])
  const addContacts = (rows: Contact[]) => rows.length && setExtraContacts((prev) => mergeById(prev, rows))

  // A deal outside the snapshot (opened from Projects or search) is fetched on demand.
  useEffect(() => {
    if (!openId || demo || item || data.stages.some((s) => s.id === openId)) return
    const controller = new AbortController()
    api<{ deal?: Deal; contact?: Contact }>(
      'deals/' + encodeURIComponent(openId),
      undefined,
      'GET',
      controller.signal,
    ).then(
      (r) => {
        if (!r.deal) return
        const stage = data.stages.find((s) => s.id === r.deal!.stageId)
        if (stage) select(stage.pipelineId)
        setDeal({ item: r.deal, contact: r.contact })
      },
      (e) => {
        if (!controller.signal.aborted) props.notify(errorText(e, 'That deal is no longer available.'))
      },
    )
    return () => controller.abort()
  }, [openId]) // eslint-disable-line react-hooks/exhaustive-deps

  // Remote search: one request per partial stage, and only while a term is typed.
  useEffect(() => {
    const ids = partialIds ? partialIds.split('|') : []
    if (!debounced || !ids.length) {
      setLanes((l) => {
        const keep = Object.entries(l).filter(([, lane]) => lane.q === '')
        return keep.length === Object.keys(l).length ? l : Object.fromEntries(keep)
      })
      return
    }
    const controller = new AbortController()
    const blank = { q: debounced, deals: [], next: 0, total: 0, value: 0, error: '' }
    setLanes((l) => ({
      ...Object.fromEntries(Object.entries(l).filter(([, lane]) => lane.q === '')),
      ...Object.fromEntries(ids.map((sid) => [sid, { ...blank, loading: true }])),
    }))
    for (const sid of ids)
      api<DealPage>(dealsUrl(sid, debounced, 0), undefined, 'GET', controller.signal).then(
        (page) => {
          setLanes((l) => ({
            ...l,
            [sid]: {
              q: debounced,
              deals: page.deals,
              next: page.deals.length,
              total: page.total,
              value: page.value,
              loading: false,
              error: '',
            },
          }))
          addContacts(page.contacts)
        },
        (e) => {
          if (!controller.signal.aborted)
            setLanes((l) => ({
              ...l,
              [sid]: { ...blank, loading: false, error: errorText(e, 'Search failed.') },
            }))
        },
      )
    return () => controller.abort()
  }, [debounced, partialIds]) // eslint-disable-line react-hooks/exhaustive-deps

  async function loadMore(stage: Stage) {
    const base: Lane =
      lanes[stage.id]?.q === term
        ? lanes[stage.id]
        : {
            q: term,
            deals: [],
            next: 0,
            total: stageTotals(stage.id, [], dealTotals).count,
            value: 0,
            loading: false,
            error: '',
          }
    setLanes((l) => ({ ...l, [stage.id]: { ...base, loading: true, error: '' } }))
    const seen = new Set<string>([...localByStage(stage.id).map((d) => d.id), ...base.deals.map((d) => d.id)])
    let { deals, next, total, value } = base
    try {
      // Page 1 usually repeats the snapshot's recent deals, so keep going until something new arrives.
      for (let attempt = 0; attempt < SKIP_PAGES; attempt++) {
        const page = await api<DealPage>(dealsUrl(stage.id, term, next))
        addContacts(page.contacts)
        const fresh = page.deals.filter((d) => !seen.has(d.id))
        fresh.forEach((d) => seen.add(d.id))
        deals = [...deals, ...fresh]
        next += page.deals.length
        total = page.total
        value = page.value
        if (fresh.length || !page.deals.length || next >= total) break
      }
      if (current.current === base.q)
        setLanes((l) => ({
          ...l,
          [stage.id]: { q: base.q, deals, next, total, value, loading: false, error: '' },
        }))
    } catch (e) {
      if (current.current === base.q)
        setLanes((l) => ({
          ...l,
          [stage.id]: {
            q: base.q,
            deals,
            next,
            total,
            value,
            loading: false,
            error: errorText(e, 'Unable to load more deals.'),
          },
        }))
    }
  }
  // After a write the refreshed snapshot carries the deal, so drop any stale copy from the lanes.
  const dropRemote = (dealId: string) =>
    setLanes((l) =>
      Object.fromEntries(
        Object.entries(l).map(([k, lane]) => [
          k,
          { ...lane, deals: lane.deals.filter((d) => d.id !== dealId) },
        ]),
      ),
    )
  async function move(d: Deal, stage: Stage) {
    const next = { ...d, stageId: stage.id, updatedAt: new Date().toISOString() }
    if (demo) {
      void save({ deals: upsertById(data.deals, next) }, 'Moved to ' + stage.name)
      return
    }
    try {
      await api('deals', { deal: next, original: d })
      dropRemote(d.id)
      await props.refresh()
      props.notify('Moved to ' + stage.name)
    } catch (e) {
      props.notify(errorText(e, 'Unable to move this deal.'))
    }
  }
  const showSearch = Boolean(partialIds) || data.deals.length > 6 || Boolean(term)
  const viewDeals = views
    ? stages.flatMap((stage) => {
        const local = localByStage(stage.id).filter(
          (d) => !term || dealMatches(d, term, contactOf(d.contactId)),
        )
        return mergeById(local, lanes[stage.id]?.q === term ? lanes[stage.id].deals : [])
      })
    : []
  return (
    <>
      <PageHeader
        title="Pipeline"
        actions={
          <>
            {id && (
              <button className="btn" aria-pressed={views} onClick={() => showViews(!views)}>
                {views ? 'Pipeline board' : 'Saved views'}
              </button>
            )}
            {admin && (
              <button className="btn" onClick={() => edit(id)}>
                <SlidersHorizontal />
                {id ? 'Edit stages' : 'Create pipeline'}
              </button>
            )}
            {id && (
              <button className="btn primary" onClick={() => setDeal({ stageId: stages[0]?.id })}>
                <Plus />
                New deal
              </button>
            )}
          </>
        }
      />
      <div className="tabs">
        {data.pipelines.map((p) => (
          <button className={id === p.id ? 'selected' : ''} key={p.id} onClick={() => select(p.id)}>
            {p.name}
          </button>
        ))}
        {admin && id && (
          <button onClick={() => edit('')}>
            <Plus size={14} /> Add pipeline
          </button>
        )}
      </div>
      {id && showSearch && (
        <label className="crm-search">
          <Search size={16} />
          <input
            type="search"
            aria-label="Search deals"
            placeholder="Search deals by name, notes or contact"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      )}
      {!id ? (
        <div className="card empty">
          {admin
            ? 'Create a pipeline to organize your deals.'
            : 'An administrator can set up your first pipeline.'}
        </div>
      ) : views ? (
        <Suspense fallback={<p role="status">Opening views…</p>}>
          {!!partialIds && (
            <p className="muted">
              Views use loaded deals. Search above to narrow results or load more deals from the pipeline
              board.
            </p>
          )}
          <RecordViews
            storageKey={'crm-views:' + (demo ? 'demo:' : '') + me.id + ':pipeline:' + id}
            columns={viewColumns.Pipeline}
            shared={demo || hostedDemo ? undefined : { area: 'Pipeline', publish: admin }}
            rows={viewDeals.map((d) => ({
              id: d.id,
              values: {
                title: d.title,
                stage: stages.find((s) => s.id === d.stageId)?.name ?? '',
                value: String(d.value),
                owner: data.members.find((m) => m.id === d.ownerId)?.name ?? '',
                contact: contactOf(d.contactId)?.name ?? '',
                updated: d.updatedAt,
              },
            }))}
            onOpen={(key) => {
              const item = viewDeals.find((d) => d.id === key)
              if (item) setDeal({ item, contact: contactOf(item.contactId) })
            }}
            editableKeys={['title', 'value']}
            onEdit={async (key, field, v) => {
              const original = viewDeals.find((d) => d.id === key)
              if (!original || !['title', 'value'].includes(field) || !v.trim())
                throw new Error('Enter a title or amount.')
              if (field === 'value' && (!Number.isFinite(Number(v)) || Number(v) < 0))
                throw new Error('Enter a nonnegative amount.')
              const deal = {
                ...original,
                [field]: field === 'value' ? Number(v) : v.trim(),
                updatedAt: new Date().toISOString(),
              }
              if (demo) {
                if (!(await props.save({ deals: upsertById(data.deals, deal) }, 'Deal saved')))
                  throw new Error('Could not save deal.')
              } else {
                await api('deals', { original, deal })
                dropRemote(key)
                await props.refresh()
              }
            }}
          />
        </Suspense>
      ) : (
        <div className="board">
          {stages.map((stage) => {
            const local = localByStage(stage.id)
            const live = lanes[stage.id]?.q === term ? lanes[stage.id] : undefined
            const shown = term ? local.filter((d) => dealMatches(d, term, contactOf(d.contactId))) : local
            const deals = mergeById(shown, live?.deals ?? [])
            const totals =
              live && term
                ? { count: Math.max(live.total, deals.length), value: live.value }
                : term
                  ? { count: deals.length, value: deals.reduce((n, d) => n + d.value, 0) }
                  : stageTotals(stage.id, local, dealTotals)
            const more = live
              ? live.next < live.total
              : !term && !demo && stageIsPartial(stage, local, dealTotals)
            const waiting = Boolean(live?.loading)
            return (
              <section
                className={'lane' + (over === stage.id ? ' dragover' : '')}
                key={stage.id}
                onDragOver={(e) => {
                  e.preventDefault()
                  setOver(stage.id)
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  setOver('')
                  const d = known.get(e.dataTransfer.getData('text/deal'))
                  if (d && d.stageId !== stage.id) void move(d, stage)
                }}
              >
                <header>
                  <div className="row">
                    <span className="dot" style={{ background: stage.color }} />
                    <b>{stage.name}</b>
                    <span className="count">{totals.count}</span>
                    <button
                      className="icon-btn"
                      aria-label={'New deal in ' + stage.name}
                      onClick={() => setDeal({ stageId: stage.id })}
                    >
                      <Plus />
                    </button>
                  </div>
                  <strong>{money(totals.value)}</strong>
                </header>
                {deals.map((d) => {
                  const c = contactOf(d.contactId)
                  const owner = data.members.find((m) => m.id === d.ownerId)
                  return (
                    <button
                      draggable
                      key={d.id}
                      onDragStart={(e) => e.dataTransfer.setData('text/deal', d.id)}
                      onDragEnd={() => setOver('')}
                      onClick={() => setDeal({ item: d, contact: c })}
                      className="deal card"
                    >
                      <span className="row">
                        <small>
                          {c?.company || c?.name || (d.contactId ? 'Linked contact' : 'Unassigned')}
                        </small>
                        <GripVertical size={15} />
                      </span>
                      <b>{d.title}</b>
                      <span className="row">
                        <strong>{money(d.value)}</strong>
                        {owner && <Avatar name={owner.name} />}
                      </span>
                    </button>
                  )
                })}
                {!deals.length && !term && (
                  <button className="lane-add" onClick={() => setDeal({ stageId: stage.id })}>
                    <Plus size={15} /> Add deal
                  </button>
                )}
                {!deals.length && Boolean(term) && !waiting && (
                  <p className="lane-note">No matching deals.</p>
                )}
                {(more || waiting || live?.error) && (
                  <div className="lane-foot" role="status" aria-live="polite">
                    <small>
                      {waiting && !deals.length
                        ? 'Searching…'
                        : live?.error || `Showing ${deals.length} of ${totals.count}`}
                    </small>
                    {more && (
                      <button
                        className="btn small"
                        aria-label={'Load more deals in ' + stage.name}
                        disabled={waiting}
                        onClick={() => void loadMore(stage)}
                      >
                        Load more
                      </button>
                    )}
                  </div>
                )}
              </section>
            )
          })}
        </div>
      )}
      {editor !== undefined && (
        <PipelineEditor
          pipelineId={editor}
          props={props}
          close={(next) => {
            if (next) select(next)
            edit(undefined)
          }}
        />
      )}
      {deal && (
        <DealEditor {...deal} props={props} saved={(d) => dropRemote(d.id)} close={() => setDeal(null)} />
      )}
    </>
  )
}
