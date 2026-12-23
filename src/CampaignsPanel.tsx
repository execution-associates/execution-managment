import { useEffect, useState, useRef } from 'react'
import { Clock, Mail, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { api, Field, Modal } from './ui'
import {
  emptyFilters,
  importedName,
  fields,
  labels,
  type Criteria,
  type FilterCatalog,
} from './contact-filters'
import {
  asRule,
  senders,
  type Campaign,
  type CampaignRecord as Row,
  type Delivery,
  type Letter,
  type Sender,
} from './campaigns'
import { previewAutomation } from './workflow-template'
import './campaigns.css'

type Page = { settings: Delivery; rows: Row[]; more: boolean }
const sample = {
  id: 'example',
  email: 'alex@example.org',
  name: 'Alex Kim',
  company: 'Northwind',
  phone: '+15555550100',
  notes: '',
  emailConsent: true,
  smsConsent: false,
}
const blank = (wait = 0): Letter => ({ subject: '', body: '', wait })
const fresh = (filters: Criteria, provider: Sender = 'cloudflare'): Campaign => ({
  name: '',
  filters,
  provider,
  start: 0,
  steps: [blank()],
})
function delay(wait: number) {
  return wait % 1440 === 0 ? wait / 1440 + 'd' : wait % 60 === 0 ? wait / 60 + 'h' : wait + ' min'
}
function local(ts: number) {
  if (!ts) return ''
  const d = new Date(ts)
  return new Date(ts - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
function filtersText(f: Criteria) {
  return [
    f.q && 'Search “' + f.q + '”',
    f.rules
      .map((r) => [fields[r.field], labels[r.op], r.value].join(' ').trim())
      .join(f.mode === 'all' ? ' AND ' : ' OR '),
  ]
    .filter(Boolean)
    .join(' · ')
}
function Delay({ step, onChange }: { step: Letter; onChange: (v: number) => void }) {
  const [unit, set] = useState(step.wait % 1440 === 0 ? 1440 : step.wait % 60 === 0 ? 60 : 1)
  return (
    <div className="cp-line cp-delay">
      <Clock size={15} />
      Wait
      <input
        aria-label="Wait length"
        type="number"
        required
        min={1}
        max={525600 / unit}
        value={step.wait / unit || ''}
        onChange={(e) => onChange(Number(e.target.value) * unit)}
      />
      <select
        aria-label="Wait unit"
        value={unit}
        onChange={(e) => {
          const n = Number(e.target.value)
          set(n)
          onChange((n * step.wait) / unit)
        }}
      >
        <option value={1}>minutes</option>
        <option value={60}>hours</option>
        <option value={1440}>days</option>
      </select>{' '}
      after the previous email
    </div>
  )
}

export default function CampaignsPanel({
  filters = emptyFilters,
  close,
}: {
  filters?: Criteria
  close: () => void
}) {
  const [page, setPage] = useState<Page>()
  const [catalog, setCatalog] = useState<FilterCatalog>({ tags: [], lists: [] })
  const [offset, at] = useState(0)
  const [view, show] = useState<'list' | 'edit' | 'review'>(filters.list ? 'edit' : 'list')
  const [record, select] = useState<Row>()
  const [draft, set] = useState<Campaign>(fresh(filters))
  const [busy, wait] = useState(false)
  const [issue, fail] = useState('')
  const [approved, approve] = useState(false)
  const [editing, index] = useState(0)
  const [dirty, mark] = useState(false)
  const top = useRef<HTMLDivElement>(null)
  const back = () => !busy && (!dirty || confirm('Discard your unsaved changes?'))
  function change(v: Partial<Campaign>) {
    set({ ...draft, ...v })
    mark(true)
    fail('')
  }
  function letter(v: Partial<Letter>) {
    change({ steps: draft.steps.map((s, i) => (i === editing ? { ...s, ...v } : s)) })
  }
  const step = draft.steps[editing]
  function edit(row?: Row) {
    select(row)
    set(row?.config ?? fresh(filters, page?.settings.ready[0]))
    index(0)
    approve(false)
    fail('')
    mark(false)
    show('edit')
  }
  async function run(fn: () => Promise<void>) {
    wait(true)
    fail('')
    try {
      await fn()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  async function load(n = 0) {
    const p = await api<Page>('campaigns?offset=' + n)
    setPage(p)
    at(n)
    return p
  }
  useEffect(() => {
    void run(async () => {
      const [c, p] = await Promise.all([api<FilterCatalog>('contact-lists'), load()])
      setCatalog(c)
      set(fresh(filters, p.settings.ready[0]))
    })
  }, [])
  useEffect(() => {
    top.current?.closest('dialog')?.scrollTo(0, 0)
  }, [view, editing, issue])
  function act(action: string, row = record) {
    if (
      (action === 'cancel' || action === 'discard') &&
      !confirm(
        action === 'cancel'
          ? 'Cancel all remaining emails? An email already sending may still arrive.'
          : 'Delete this draft?',
      )
    )
      return
    void run(async () => {
      const res = await api<{ row: Row; settings: Delivery }>('campaigns', {
        action,
        id: row?.id,
        revision: row?.revision,
        config: action === 'review' ? draft : undefined,
        approved: action === 'launch' && approved ? row?.total : undefined,
      })
      approve(false)
      mark(false)
      if (action === 'review') {
        select(res.row)
        set(res.row.config)
        setPage((p) => p && { ...p, settings: res.settings })
        show('review')
      } else {
        show('list')
        await load()
      }
    })
  }
  const options = [
    ...catalog.lists.map((l) => ({ id: l.id, name: l.name, kind: l.smart ? 'Smart' : 'Manual' })),
    ...catalog.tags
      .filter((t) => /^list:/i.test(t))
      .map((t) => ({ id: t, name: importedName(t), kind: 'Imported' })),
  ]
  const name = (id: string) => options.find((o) => o.id === id)?.name ?? 'List unavailable'
  const extra = filtersText(draft.filters)
  const blocked =
    page?.settings.blocker ||
    (!page?.settings.ready.includes(draft.provider)
      ? 'Connect ' + senders[draft.provider] + ' in Settings to start.'
      : '')
  const time = draft.start ? new Date(draft.start).toLocaleString() : 'Next delivery run'
  return (
    <Modal
      wide
      title="Email campaigns"
      onClose={() => {
        if (back()) close()
      }}
    >
      <div ref={top} className="cp-panel stack" aria-busy={busy}>
        {issue && (
          <p className="cp-note" role="alert">
            {issue}
          </p>
        )}
        {!page ? (
          <>
            {busy ? (
              'Loading campaigns…'
            ) : (
              <button className="btn" onClick={close}>
                Close and try again
              </button>
            )}
          </>
        ) : (
          <>
            <div className="cp-line cp-top">
              {view === 'list' ? (
                <>
                  <button className="btn primary" disabled={busy || !options.length} onClick={() => edit()}>
                    <Plus size={16} />
                    New campaign
                  </button>
                  <button
                    className="btn"
                    disabled={busy}
                    onClick={() => void run(() => load(offset).then(() => {}))}
                  >
                    <RefreshCw size={15} />
                    Refresh
                  </button>
                </>
              ) : (
                <>
                  <button
                    className="sub-link"
                    disabled={busy}
                    onClick={() => {
                      if (back()) {
                        mark(false)
                        fail('')
                        show('list')
                        void run(async () => {
                          await load()
                        })
                      }
                    }}
                  >
                    All campaigns
                  </button>
                  <strong>{view === 'edit' ? '1 · Write emails' : '2 · Review & schedule'}</strong>
                </>
              )}
            </div>
            {view === 'list' && (
              <>
                {!options.length ? (
                  <p className="cp-note">Open Contacts and choose New list to save your audience first.</p>
                ) : (
                  !page.rows.length && (
                    <div className="cp-card stack">
                      <Mail size={22} />
                      <strong>Send one email or a drip sequence</strong>
                      <p>
                        Pick a list, write your emails and review who qualifies. You control when delivery
                        starts.
                      </p>
                    </div>
                  )
                )}
                {page.rows.map((r) => (
                  <section className="cp-card stack" key={r.id}>
                    <div className="cp-line cp-top">
                      <strong>{r.config.name}</strong>
                      <span className="cp-status">
                        {r.status === 'active' && r.config.start > Date.now() ? 'scheduled' : r.status}
                      </span>
                    </div>
                    <p>
                      {name(r.config.filters.list)} · {r.total.toLocaleString()} addresses ·{' '}
                      {r.config.steps.length === 1 ? 'One email' : r.config.steps.length + ' emails'} ·{' '}
                      {senders[r.config.provider]}
                    </p>
                    {r.status !== 'draft' && (
                      <small>
                        {r.accepted} accepted · {r.skipped} skipped · {r.failed} failed · {r.uncertain}{' '}
                        unknown
                      </small>
                    )}
                    {r.status === 'paused' && (
                      <small>
                        {r.notice || 'Paused manually.'} Failed and unknown deliveries will not retry.
                      </small>
                    )}
                    <div className="cp-line">
                      <button
                        className="btn small"
                        disabled={busy}
                        onClick={() => {
                          select(r)
                          set(r.config)
                          show('review')
                          approve(false)
                          fail('')
                        }}
                      >
                        {r.status === 'draft' ? 'Review draft' : 'View emails'}
                      </button>
                      {r.status === 'draft' && (
                        <button className="btn small" disabled={busy} onClick={() => act('discard', r)}>
                          Delete draft
                        </button>
                      )}
                      {r.status === 'active' && (
                        <button className="btn small" disabled={busy} onClick={() => act('pause', r)}>
                          Pause
                        </button>
                      )}
                      {r.status === 'paused' && r.own && (
                        <button className="btn small" disabled={busy} onClick={() => act('resume', r)}>
                          Resume
                        </button>
                      )}
                      {['active', 'paused'].includes(r.status) && (
                        <button className="btn small" disabled={busy} onClick={() => act('cancel', r)}>
                          Cancel campaign
                        </button>
                      )}
                    </div>
                  </section>
                ))}
                <div className="cp-line">
                  {offset > 0 && (
                    <button
                      className="btn"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await load(offset - 20)
                        })
                      }
                    >
                      Previous
                    </button>
                  )}
                  {page.more && (
                    <button
                      className="btn"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await load(offset + 20)
                        })
                      }
                    >
                      Next
                    </button>
                  )}
                </div>
              </>
            )}

            {view === 'edit' && (
              <form
                className="stack"
                inert={busy}
                onSubmit={(e) => {
                  e.preventDefault()
                  act('review')
                }}
              >
                <div className="form-grid">
                  <Field label="Campaign name">
                    <input
                      required
                      maxLength={120}
                      placeholder="Spring open house"
                      value={draft.name}
                      onChange={(e) => change({ name: e.target.value })}
                    />
                  </Field>
                  <Field label="Audience list">
                    <select
                      required
                      value={draft.filters.list}
                      onChange={(e) => change({ filters: { ...draft.filters, list: e.target.value } })}
                    >
                      <option value="">Choose a list</option>
                      {options.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.name} · {o.kind}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Email provider">
                    <select
                      value={draft.provider}
                      onChange={(e) => change({ provider: e.target.value as Sender })}
                    >
                      {(Object.keys(senders) as Sender[]).map((k) => (
                        <option key={k} value={k}>
                          {senders[k]}
                          {page.settings.ready.includes(k) ? '' : ' · setup needed'}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Start time · local, leave blank to start on approval">
                    <input
                      type="datetime-local"
                      value={local(draft.start)}
                      onChange={(e) =>
                        change({ start: e.target.value ? new Date(e.target.value).getTime() : 0 })
                      }
                    />
                  </Field>
                </div>
                {extra && <p className="cp-note">Also filtering by {extra}</p>}
                <div className="cp-line">
                  <strong>{draft.steps.length === 1 ? 'One email' : 'Drip sequence'}</strong>
                  {draft.steps.length < 10 && (
                    <button
                      type="button"
                      className="btn small"
                      onClick={() => {
                        change({ steps: [...draft.steps, blank(1440)] })
                        index(draft.steps.length)
                      }}
                    >
                      <Plus size={14} />
                      {draft.steps.length === 1 ? 'Add drip email' : 'Add email'}
                    </button>
                  )}
                </div>
                <section className="cp-card stack">
                  <div className="cp-line">
                    {draft.steps.map((s, i) => (
                      <button
                        key={i}
                        type="button"
                        aria-pressed={i === editing}
                        className={'btn small' + (i === editing ? ' primary' : '')}
                        onClick={() => index(i)}
                      >
                        Email {i + 1}
                        {i ? ' · +' + delay(s.wait) : ''}
                      </button>
                    ))}
                    {editing > 0 && (
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label="Remove email"
                        onClick={() => {
                          change({ steps: draft.steps.filter((_, i) => i !== editing) })
                          index(editing - 1)
                        }}
                      >
                        <Trash2 size={16} />
                      </button>
                    )}
                  </div>
                  {editing > 0 && <Delay key={editing} step={step} onChange={(wait) => letter({ wait })} />}
                  <Field label="Subject">
                    <input
                      required
                      maxLength={250}
                      value={step.subject}
                      onChange={(e) => letter({ subject: e.target.value })}
                    />
                  </Field>
                  <Field label="Message">
                    <textarea
                      rows={6}
                      required
                      maxLength={10000}
                      value={step.body}
                      placeholder="Write a personal message…"
                      onChange={(e) => letter({ body: e.target.value })}
                    />
                  </Field>
                  <small>
                    Personalize with {'{{firstName}}, {{name}} or {{company}}'}. An unsubscribe link is
                    included automatically.
                  </small>
                </section>
                <div className="cp-line cp-top">
                  <small>Review saves a draft. No emails go out yet.</small>
                  <button type="submit" className="btn primary" disabled={busy}>
                    Save &amp; review
                  </button>
                </div>
              </form>
            )}
            {view === 'review' && record && (
              <>
                <div className="cp-card stack">
                  <strong>{draft.name}</strong>
                  <div className="cp-metrics">
                    <div>
                      <strong>{record.total.toLocaleString()}</strong>addresses before opt-outs
                    </div>
                    <div>
                      <strong>{draft.steps.length}</strong>emails per person
                    </div>
                    <div>
                      <strong>{(draft.steps.length * record.total).toLocaleString()}</strong>maximum emails
                    </div>
                  </div>
                  <p>
                    {name(draft.filters.list)}
                    {extra ? ' · ' + extra : ''} · {senders[draft.provider]} · {time}
                  </p>
                  <small>
                    The audience is fixed at review. Each send checks the list, filters, consent, address and
                    opt-outs again. New matches stay out. Up to {page.settings.perRun} emails per delivery run
                    across campaigns.{' '}
                    {record.total > page.settings.perRun &&
                      'Allow at least ' +
                        Math.ceil(record.total / page.settings.perRun).toLocaleString() +
                        ' minutes for the first email at one run per minute if every address qualifies.'}
                  </small>
                </div>
                <strong>Sample emails · Alex Kim</strong>
                {draft.steps.map((s, i) => {
                  const preview = previewAutomation(asRule(s, draft.provider), sample)
                  return (
                    <section className="cp-card stack" key={i}>
                      <small>
                        Email {i + 1} · {i ? delay(s.wait) + ' after previous email' : time}
                      </small>
                      <strong>{preview.subject}</strong>
                      <div className="cp-text">{preview.body}</div>
                      <small>Unsubscribe link added on delivery</small>
                    </section>
                  )
                })}
                {record.status === 'draft' && record.own && (
                  <>
                    {blocked && <p className="cp-note">{blocked} This draft is saved.</p>}
                    {!record.total && (
                      <p className="cp-note">
                        No matching contacts with email consent. Review the list before starting.
                      </p>
                    )}
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={approved}
                        disabled={!record.total || !!blocked}
                        onChange={(e) => approve(e.target.checked)}
                      />{' '}
                      I approve this audience and all {draft.steps.length}{' '}
                      {draft.steps.length === 1 ? 'email' : 'emails'}.
                    </label>
                    <div className="cp-line cp-top">
                      <button className="btn" disabled={busy} onClick={() => edit(record)}>
                        Edit draft
                      </button>
                      <button
                        className="btn primary"
                        disabled={busy || !!blocked || !approved}
                        onClick={() => act('launch')}
                      >
                        {draft.start ? 'Schedule campaign' : 'Launch campaign'}
                      </button>
                    </div>
                  </>
                )}
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
