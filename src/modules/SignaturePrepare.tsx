import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { ArrowDown, ArrowLeft, ArrowUp, Plus, Send, Trash2 } from 'lucide-react'
import ContactSelect from '../ContactSelect'
import { newId, type PageProps } from '../model'
import PdfPages, { openPdf, type Pdf } from '../pdf-pages'
import {
  fieldLabel,
  fieldSize,
  maxSigners,
  type FieldKind,
  type SignDetail,
  type SignField,
} from '../signing'
import { api, Field, Modal, PageHeader, sessionFetch, Toggle } from '../ui'
import { errorText } from './Signatures'

type Person = { id: string; name: string; email: string }
interface Draft {
  title: string
  message: string
  days: number
  ordered: boolean
  shared: boolean
  contactId: string
  dealId: string
  signers: Person[]
  fields: SignField[]
}
const kinds = Object.keys(fieldLabel) as FieldKind[]
const clamp = (n: number, max: number) => Math.max(0, Math.min(max, n))

export default function SignaturePrepare({
  detail,
  onSent,
  data,
  me,
  demo,
  notify,
}: PageProps & { detail: SignDetail; onSent: (d: SignDetail) => void }) {
  const [draft, setDraft] = useState<Draft>(() => ({
    title: detail.title,
    message: detail.message,
    days: detail.days,
    ordered: detail.ordered,
    shared: detail.shared,
    contactId: detail.contactId,
    dealId: detail.dealId,
    signers: detail.signers.length
      ? detail.signers.map(({ id, name, email }) => ({ id, name, email }))
      : [{ id: newId(), name: '', email: '' }],
    fields: detail.fields,
  }))
  const [active, setActive] = useState(draft.signers[0]?.id)
  const [tool, setTool] = useState<FieldKind | undefined>('signature')
  const [selected, select] = useState<string>()
  const [pdf, setPdf] = useState<Pdf>()
  const [error, setError] = useState('')
  const [state, setState] = useState<'saved' | 'edited' | 'saving'>('saved')
  const [confirming, confirm] = useState(false)
  const [sending, setSending] = useState(false)
  const revision = useRef(detail.revision)
  const latest = useRef(draft)
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  latest.current = draft
  const path = 'signatures/' + encodeURIComponent(detail.id)
  const can = (section: 'Contacts' | 'Pipeline') => me.role === 'admin' || me.access.includes(section)

  useEffect(() => {
    let current = true
    void sessionFetch('/api/' + path + '/document', {})
      .then(async (r) => {
        if (!r.ok)
          throw Error(
            ((await r.json().catch(() => null)) as { error?: string } | null)?.error ||
              'Could not open the document.',
          )
        const opened = await openPdf(await r.arrayBuffer())
        if (current) setPdf(opened)
      })
      .catch((e) => current && setError(errorText(e)))
    return () => {
      current = false
    }
  }, [path])

  // Saves run one at a time so each one starts from the revision the last one returned.
  const save = useCallback(() => {
    const run = queue.current
      .catch(() => undefined)
      .then(async () => {
        const sent = latest.current
        setState('saving')
        try {
          const result = await api<SignDetail>(path, { action: 'save', revision: revision.current, ...sent })
          revision.current = result.revision
          setState(latest.current === sent ? 'saved' : 'edited')
          setError('')
        } catch (e) {
          setState('edited')
          throw e
        }
      })
    queue.current = run
    return run
  }, [path])
  useEffect(() => {
    if (state !== 'edited' || sending) return
    const timer = setTimeout(() => void save().catch((e) => setError(errorText(e))), 1200)
    return () => clearTimeout(timer)
  }, [draft, state, save, sending])
  useEffect(() => {
    if (state === 'saved') return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [state])
  const leaving = useRef(false)
  leaving.current = state !== 'saved'
  useEffect(
    () => () => {
      if (leaving.current) void save().catch(() => undefined)
    },
    [save],
  )

  function edit(change: Partial<Draft> | ((d: Draft) => Partial<Draft>)) {
    setDraft((d) => ({ ...d, ...(typeof change === 'function' ? change(d) : change) }))
    setState('edited')
  }
  const person = (id: string, change: Partial<Person>) =>
    edit((d) => ({ signers: d.signers.map((s) => (s.id === id ? { ...s, ...change } : s)) }))
  const field = (id: string, change: Partial<SignField>) =>
    edit((d) => ({ fields: d.fields.map((f) => (f.id === id ? { ...f, ...change } : f)) }))
  function add(name = '', email = '') {
    const blank = draft.signers.find((s) => !s.name && !s.email)
    if (blank && name) {
      person(blank.id, { name, email })
      setActive(blank.id)
      return
    }
    const id = newId()
    edit((d) => ({ signers: [...d.signers, { id, name, email }] }))
    setActive(id)
  }
  function move(index: number, by: number) {
    edit((d) => {
      const signers = [...d.signers]
      const [row] = signers.splice(index, 1)
      signers.splice(index + by, 0, row)
      return { signers }
    })
  }
  function removePerson(id: string) {
    const rest = draft.signers.filter((s) => s.id !== id)
    edit((d) => ({
      signers: d.signers.filter((s) => s.id !== id),
      fields: d.fields.filter((f) => f.signerId !== id),
    }))
    if (active === id) setActive(rest[0]?.id)
  }
  function removeField(id: string) {
    edit((d) => ({ fields: d.fields.filter((f) => f.id !== id) }))
    select(undefined)
  }
  const label = (id: string) => {
    const index = draft.signers.findIndex((s) => s.id === id)
    return draft.signers[index]?.name || 'Signer ' + (index + 1)
  }
  const color = (id: string) => draft.signers.findIndex((s) => s.id === id) % 5

  function placeAt(page: number, x: number, y: number) {
    if (!tool || !active) return
    const size = detail.pages[page]
    const w = Math.min(fieldSize[tool].w / size.w, 0.9)
    const h = fieldSize[tool].h / size.h
    const id = newId()
    // The printed line sits under the pointer, as it does with a pen.
    const next: SignField = {
      id,
      signerId: active,
      kind: tool,
      page,
      x: clamp(x, 1 - w),
      y: clamp(y - h * 0.8, 1 - h),
      w,
      h,
    }
    edit((d) => ({ fields: [...d.fields, next] }))
    select(id)
  }
  function drag(e: PointerEvent<HTMLElement>, f: SignField, resize: boolean) {
    e.preventDefault()
    e.stopPropagation()
    select(f.id)
    const box = e.currentTarget.closest('.pdf-page')!.getBoundingClientRect()
    const target = e.currentTarget
    const from = { x: e.clientX, y: e.clientY }
    target.setPointerCapture(e.pointerId)
    const moved = (event: globalThis.PointerEvent) => {
      const dx = (event.clientX - from.x) / box.width
      const dy = (event.clientY - from.y) / box.height
      field(
        f.id,
        resize
          ? {
              w: Math.max(0.05, Math.min(1 - f.x, f.w + dx)),
              h: Math.max(0.012, Math.min(1 - f.y, f.h + dy)),
            }
          : { x: clamp(f.x + dx, 1 - f.w), y: clamp(f.y + dy, 1 - f.h) },
      )
    }
    const stop = () => {
      target.removeEventListener('pointermove', moved)
      target.removeEventListener('pointerup', stop)
      target.removeEventListener('pointercancel', stop)
    }
    target.addEventListener('pointermove', moved)
    target.addEventListener('pointerup', stop)
    target.addEventListener('pointercancel', stop)
  }
  function keys(e: KeyboardEvent, f: SignField) {
    const step = e.shiftKey ? 0.02 : 0.003
    const by = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[
      e.key
    ]
    if (by) field(f.id, { x: clamp(f.x + by[0], 1 - f.w), y: clamp(f.y + by[1], 1 - f.h) })
    else if (e.key === 'Delete' || e.key === 'Backspace') removeField(f.id)
    else return
    e.preventDefault()
  }

  const problem = !draft.signers.length
    ? 'Add at least one signer.'
    : draft.signers.some((s) => !s.name.trim() || !/^\S+@\S+\.\S+$/.test(s.email.trim()))
      ? 'Enter a name and email address for every signer.'
      : (draft.signers.find((s) => !draft.fields.some((f) => f.signerId === s.id && f.kind === 'signature'))
          ?.id ?? '')
  const missing =
    problem && draft.signers.some((s) => s.id === problem)
      ? `Place a signature for ${label(problem)}.`
      : problem
  const blocked = missing || detail.blocker

  async function send() {
    setSending(true)
    setError('')
    try {
      await save()
      onSent(await api<SignDetail>(path, { action: 'send', revision: revision.current }))
    } catch (e) {
      setError(errorText(e))
      confirm(false)
      setSending(false)
    }
  }
  async function discard() {
    try {
      await queue.current.catch(() => undefined)
      await api(path, { action: 'discard' })
      leaving.current = false
      setState('saved')
      notify('Draft discarded')
      location.hash = '#signatures'
    } catch (e) {
      setError(errorText(e))
    }
  }

  return (
    <>
      <PageHeader
        title="Prepare for signature"
        description={'From ' + detail.sourceName}
        actions={
          <>
            <small role="status">{state === 'saved' ? 'Draft saved' : 'Saving draft…'}</small>
            <a className="btn" href="#signatures">
              <ArrowLeft /> All signatures
            </a>
            <button
              className="btn primary"
              disabled={Boolean(blocked) || sending || !pdf}
              onClick={() => confirm(true)}
            >
              <Send /> Review and send
            </button>
          </>
        }
      />
      {error && (
        <p className="work-error" role="alert">
          {error}
        </p>
      )}
      {detail.blocker && <p className="sign-notice">{detail.blocker}</p>}
      {detail.sourceName.toLowerCase().endsWith('.docx') && (
        <div className="sign-notice">
          <strong>Read this copy before you send it.</strong> The CRM turned your Word file into the PDF
          below. Line and page breaks can differ from Word. For Word’s exact layout, choose Save as PDF in
          Word and use that file.
          {detail.notes.map((n) => (
            <p key={n}>{n}</p>
          ))}
        </div>
      )}
      <div className="sign-prepare">
        <aside>
          <section className="work-panel">
            <div className="work-panel-head">
              <h2>1. Signers</h2>
            </div>
            <div className="work-panel-body stack">
              {draft.signers.map((s, i) => (
                <fieldset
                  key={s.id}
                  className="sign-person"
                  data-color={color(s.id)}
                  data-active={active === s.id || undefined}
                  onFocus={() => setActive(s.id)}
                >
                  <legend>
                    {draft.ordered
                      ? `Signs ${['first', 'second', 'third'][i] ?? 'number ' + (i + 1)}`
                      : 'Signer ' + (i + 1)}
                  </legend>
                  <input
                    aria-label={`Name of signer ${i + 1}`}
                    placeholder="Full name"
                    maxLength={120}
                    value={s.name}
                    onChange={(e) => person(s.id, { name: e.target.value })}
                  />
                  <input
                    aria-label={`Email of signer ${i + 1}`}
                    placeholder="name@example.com"
                    type="email"
                    maxLength={254}
                    value={s.email}
                    onChange={(e) => person(s.id, { email: e.target.value })}
                  />
                  <div className="work-inline">
                    {draft.ordered && (
                      <>
                        <button
                          type="button"
                          className="work-icon-button"
                          aria-label={`Move ${label(s.id)} earlier`}
                          disabled={!i}
                          onClick={() => move(i, -1)}
                        >
                          <ArrowUp size={15} />
                        </button>
                        <button
                          type="button"
                          className="work-icon-button"
                          aria-label={`Move ${label(s.id)} later`}
                          disabled={i === draft.signers.length - 1}
                          onClick={() => move(i, 1)}
                        >
                          <ArrowDown size={15} />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="work-icon-button"
                      aria-label={`Remove ${label(s.id)}`}
                      onClick={() => removePerson(s.id)}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                </fieldset>
              ))}
              {draft.signers.length < maxSigners && (
                <div className="work-inline work-inline-wrap">
                  <button className="btn small" onClick={() => add()}>
                    <Plus /> Add signer
                  </button>
                  {me.email &&
                    !draft.signers.some((s) => s.email.toLowerCase() === me.email.toLowerCase()) && (
                      <button className="btn small" onClick={() => add(me.name, me.email)}>
                        Add me
                      </button>
                    )}
                </div>
              )}
              {can('Contacts') && draft.signers.length < maxSigners && (
                <ContactSelect
                  data={data}
                  demo={demo}
                  value=""
                  label="Add from contacts"
                  empty="Choose a contact"
                  onChange={(id, contact) => {
                    if (!contact) return
                    add(contact.name, contact.email)
                    if (!draft.contactId) edit({ contactId: id })
                  }}
                />
              )}
              <Toggle
                label="Sign in this order, one after another"
                checked={draft.ordered}
                onChange={(ordered) => edit({ ordered })}
              />
            </div>
          </section>
          <section className="work-panel">
            <div className="work-panel-head">
              <h2>2. Details</h2>
            </div>
            <div className="work-panel-body stack">
              <Field label="Document title">
                <input
                  maxLength={200}
                  value={draft.title}
                  onChange={(e) => edit({ title: e.target.value })}
                />
              </Field>
              <Field label="Message to signers (optional)">
                <textarea
                  rows={3}
                  maxLength={2000}
                  value={draft.message}
                  onChange={(e) => edit({ message: e.target.value })}
                />
              </Field>
              <Field label="Links expire after">
                <select value={draft.days} onChange={(e) => edit({ days: Number(e.target.value) })}>
                  {[3, 7, 14, 30, 60, 90].map((n) => (
                    <option key={n} value={n}>
                      {n} days
                    </option>
                  ))}
                </select>
              </Field>
              {can('Contacts') && (
                <ContactSelect
                  data={data}
                  demo={demo}
                  value={draft.contactId}
                  label="Linked contact"
                  empty="None"
                  onChange={(contactId) => edit({ contactId })}
                />
              )}
              {can('Pipeline') && (
                <Field label="Linked deal">
                  <select value={draft.dealId} onChange={(e) => edit({ dealId: e.target.value })}>
                    <option value="">None</option>
                    {draft.dealId && !data.deals.some((d) => d.id === draft.dealId) && (
                      <option value={draft.dealId}>Linked deal</option>
                    )}
                    {data.deals.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.title}
                      </option>
                    ))}
                  </select>
                </Field>
              )}
              <Toggle
                label="Share this record and the signed copy with the team"
                checked={draft.shared}
                onChange={(shared) => edit({ shared })}
              />
              <button className="link" onClick={() => void discard()}>
                Discard draft
              </button>
            </div>
          </section>
          <section className="work-panel sign-tools">
            <div className="work-panel-head">
              <h2>3. Place fields</h2>
            </div>
            <div className="work-panel-body stack">
              <Field label="Fields for">
                <select value={active ?? ''} onChange={(e) => setActive(e.target.value)}>
                  {draft.signers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {label(s.id)}
                    </option>
                  ))}
                </select>
              </Field>
              <div className="sign-kinds" role="group" aria-label="Field to place">
                {kinds.map((k) => (
                  <button
                    key={k}
                    type="button"
                    className="btn small"
                    aria-pressed={tool === k}
                    onClick={() => setTool(tool === k ? undefined : k)}
                  >
                    {fieldLabel[k]}
                  </button>
                ))}
              </div>
              <small>
                {tool
                  ? `Click the page where the ${fieldLabel[tool].toLowerCase()} goes. Drag to move it, or use the arrow keys.`
                  : 'Choose a field, then click the page.'}
              </small>
            </div>
          </section>
        </aside>
        <div className="sign-canvas" data-placing={(tool && active) || undefined}>
          {pdf ? (
            <PdfPages
              pdf={pdf}
              pages={detail.pages}
              onError={() =>
                setError('Part of this document could not be shown. Print it to PDF and use that copy.')
              }
              overlay={(page) => (
                <div
                  className="sign-layer"
                  onClick={(e) => {
                    if (e.target !== e.currentTarget) return
                    const box = e.currentTarget.getBoundingClientRect()
                    placeAt(page, (e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height)
                  }}
                >
                  {draft.fields
                    .filter((f) => f.page === page)
                    .map((f) => (
                      <div
                        key={f.id}
                        className="pdf-field sign-place"
                        data-color={color(f.signerId)}
                        data-selected={selected === f.id || undefined}
                        style={{
                          left: f.x * 100 + '%',
                          top: f.y * 100 + '%',
                          width: f.w * 100 + '%',
                          height: f.h * 100 + '%',
                        }}
                      >
                        <button
                          type="button"
                          className="sign-grab"
                          aria-label={`${fieldLabel[f.kind]} for ${label(f.signerId)}, page ${page + 1}`}
                          onPointerDown={(e) => drag(e, f, false)}
                          onFocus={() => select(f.id)}
                          onKeyDown={(e) => keys(e, f)}
                        >
                          {fieldLabel[f.kind]} · {label(f.signerId)}
                        </button>
                        {selected === f.id && (
                          <>
                            <button
                              type="button"
                              className="sign-remove"
                              aria-label="Remove field"
                              onClick={() => removeField(f.id)}
                            >
                              <Trash2 size={13} />
                            </button>
                            <span
                              className="sign-size"
                              aria-hidden="true"
                              onPointerDown={(e) => drag(e, f, true)}
                            />
                          </>
                        )}
                      </div>
                    ))}
                </div>
              )}
            />
          ) : (
            !error && <p role="status">Loading the document…</p>
          )}
        </div>
      </div>
      {missing && <p className="sign-notice">Before you can send: {missing}</p>}
      {confirming && (
        <Modal title="Send for signature" onClose={() => !sending && confirm(false)}>
          <div className="stack">
            <p>
              <strong>{draft.title}</strong> goes by email to:
            </p>
            <ol>
              {draft.signers.map((s) => (
                <li key={s.id}>
                  {s.name} ({s.email})
                </li>
              ))}
            </ol>
            <p>
              {draft.ordered ? 'Each person is emailed after the one before has signed. ' : ''}
              After you send it, the document and its fields can’t change. To correct anything, cancel and
              send a new request.
            </p>
            <div className="modal-actions">
              <button className="btn" disabled={sending} onClick={() => confirm(false)}>
                Go back
              </button>
              <button className="btn primary" disabled={sending} onClick={() => void send()}>
                {sending ? 'Sending…' : 'Send now'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  )
}
