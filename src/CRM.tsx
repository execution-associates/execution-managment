import { useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  GripVertical,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react'
import { newId, type Contact, type Deal, type PageProps, type Stage } from './model'
import { Avatar, Field, FormActions, Modal, PageHeader, Toggle, money } from './ui'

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
function upsert<T extends { id: string }>(rows: T[], row: T) {
  return rows.some((r) => r.id === row.id) ? rows.map((r) => (r.id === row.id ? row : r)) : [...rows, row]
}
export function ContactEditor({
  item,
  close,
  props,
}: {
  item?: Contact
  close: () => void
  props: PageProps
}) {
  const [c, set] = useState<Contact>(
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
  const { save, data } = props
  return (
    <Modal title={item ? 'Edit contact' : 'New contact'} onClose={close}>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          if (await save({ contacts: upsert(data.contacts, c) }, 'Contact saved')) close()
        }}
      >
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
          <Field wide label="Notes">
            <textarea rows={4} value={c.notes} onChange={(e) => set({ ...c, notes: e.target.value })} />
          </Field>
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
        <FormActions
          close={close}
          submit={item ? 'Save contact' : 'Create contact'}
          disabled={!c.name.trim()}
        />
      </form>
    </Modal>
  )
}
export function Contacts(props: PageProps & { openId?: string }) {
  const { data } = props
  const [filter, search] = useState('')
  const [edit, set] = useState<Contact | null | undefined>(() =>
    data.contacts.find((c) => c.id === props.openId),
  )
  const contacts = data.contacts.filter((c) =>
    [c.name, c.company, c.email, c.phone].join(' ').toLowerCase().includes(filter.toLowerCase()),
  )
  return (
    <>
      <PageHeader
        title="Contacts"
        description={data.contacts.length + ' people in your address book'}
        actions={
          <button className="btn primary" onClick={() => set(null)}>
            <Plus />
            New contact
          </button>
        }
      />
      <div className="card table-card">
        <label className="filter">
          <Search size={17} />
          <input
            type="search"
            placeholder="Find a person or company"
            aria-label="Search contacts"
            value={filter}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Company</th>
                <th>Email</th>
                <th>Phone</th>
                <th>Deals</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {contacts.map((c) => (
                <tr key={c.id} onClick={() => set(c)}>
                  <td>
                    <button className="person">
                      <Avatar name={c.name} />
                      {c.name}
                    </button>
                  </td>
                  <td>{c.company || '—'}</td>
                  <td>{c.email || '—'}</td>
                  <td>{c.phone || '—'}</td>
                  <td>{data.deals.filter((d) => d.contactId === c.id).length}</td>
                  <td>
                    <ArrowUpRight size={15} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!contacts.length && (
          <div className="empty">
            {filter ? 'No contacts match your search.' : 'Add your first contact to start a conversation.'}
          </div>
        )}
      </div>
      {edit !== undefined && (
        <ContactEditor props={props} item={edit ?? undefined} close={() => set(undefined)} />
      )}
    </>
  )
}
export function DealEditor({
  item,
  close,
  props,
  stageId,
}: {
  item?: Deal
  close: () => void
  props: PageProps
  stageId?: string
}) {
  const { data, save, me } = props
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
  return (
    <Modal title={item ? 'Deal details' : 'New deal'} onClose={close}>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          if (
            await save(
              {
                deals: upsert(data.deals, {
                  ...d,
                  value: Number(value),
                  updatedAt: new Date().toISOString(),
                }),
              },
              'Deal saved',
            )
          )
            close()
        }}
      >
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
          <Field label="Contact">
            <select value={d.contactId} onChange={(e) => set({ ...d, contactId: e.target.value })}>
              <option value="">Unassigned</option>
              {data.contacts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </Field>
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
        <FormActions
          close={close}
          disabled={!d.title.trim() || !d.stageId}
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
  props: PageProps
  close: (id?: string) => void
}) {
  const { data, save } = props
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
                pipelines: upsert(data.pipelines, { id, name }),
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
          const inUse =
            data.deals.some((d) => d.stageId === s.id) || data.rules.some((r) => r.stageId === s.id)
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
export function Pipeline(props: PageProps & { openId?: string }) {
  const { data, me, save } = props
  const item = data.deals.find((d) => d.id === props.openId)
  const targetStageId = item?.stageId ?? props.openId
  const [id, select] = useState(
    data.stages.find((s) => s.id === targetStageId)?.pipelineId ?? data.pipelines[0]?.id ?? '',
  )
  const [editor, edit] = useState<string>()
  const [deal, setDeal] = useState<{ item?: Deal; stageId?: string } | null>(item ? { item } : null)
  const stages = data.stages.filter((s) => s.pipelineId === id)
  const admin = me.role === 'admin'
  const [over, setOver] = useState('')
  return (
    <>
      <PageHeader
        title="Pipeline"
        actions={
          <>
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
      {!id ? (
        <div className="card empty">
          {admin
            ? 'Create a pipeline to organize your deals.'
            : 'An administrator can set up your first pipeline.'}
        </div>
      ) : (
        <div className="board">
          {stages.map((stage) => {
            const deals = data.deals.filter((d) => d.stageId === stage.id)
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
                  const source = e.dataTransfer.getData('text/deal')
                  const d = data.deals.find((d) => d.id === source)
                  if (d && d.stageId !== stage.id)
                    void save(
                      {
                        deals: upsert(data.deals, {
                          ...d,
                          stageId: stage.id,
                          updatedAt: new Date().toISOString(),
                        }),
                      },
                      'Moved to ' + stage.name,
                    )
                }}
              >
                <header>
                  <div className="row">
                    <span className="dot" style={{ background: stage.color }} />
                    <b>{stage.name}</b>
                    <span className="count">{deals.length}</span>
                    <button
                      className="icon-btn"
                      aria-label={'New deal in ' + stage.name}
                      onClick={() => setDeal({ stageId: stage.id })}
                    >
                      <Plus />
                    </button>
                  </div>
                  <strong>{money(deals.reduce((n, d) => n + d.value, 0))}</strong>
                </header>
                {deals.map((d) => {
                  const c = data.contacts.find((c) => c.id === d.contactId)
                  const owner = data.members.find((m) => m.id === d.ownerId)
                  return (
                    <button
                      draggable
                      key={d.id}
                      onDragStart={(e) => e.dataTransfer.setData('text/deal', d.id)}
                      onDragEnd={() => setOver('')}
                      onClick={() => setDeal({ item: d })}
                      className="deal card"
                    >
                      <span className="row">
                        <small>{c?.company || c?.name || 'Unassigned'}</small>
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
                {!deals.length && (
                  <button className="lane-add" onClick={() => setDeal({ stageId: stage.id })}>
                    <Plus size={15} /> Add deal
                  </button>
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
      {deal && <DealEditor {...deal} props={props} close={() => setDeal(null)} />}
    </>
  )
}
