import { useEffect, useState, type FormEvent } from 'react'
import { api, Avatar, Field, FormActions, Modal } from '../ui'
import { channelName, limits, type Conversation, type NotifyLevel } from '../team-chat'
import type { Meta, Shared } from './Conversation'

const botPeople = ({ chat }: Shared) => chat.bots.map((b) => ({ id: b.id, name: b.name + ' (bot)' }))
export function PeoplePicker({
  people,
  chosen,
  choose,
}: {
  people: { id: string; name: string }[]
  chosen: string[]
  choose: (ids: string[]) => void
}) {
  const [filter, setFilter] = useState('')
  const shown = people.filter((p) => p.name.toLowerCase().includes(filter.trim().toLowerCase()))
  return (
    <div className="tc-people">
      {people.length > 6 && (
        <input
          type="search"
          aria-label="Find a teammate"
          placeholder="Find a teammate"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      )}
      <div>
        {shown.map((p) => (
          <label key={p.id}>
            <input
              type="checkbox"
              checked={chosen.includes(p.id)}
              onChange={(e) =>
                choose(e.target.checked ? [...chosen, p.id] : chosen.filter((id) => id !== p.id))
              }
            />
            <span aria-hidden="true">
              <Avatar name={p.name} />
            </span>
            {p.name}
          </label>
        ))}
        {!shown.length && <p>No teammates found.</p>}
      </div>
    </div>
  )
}
export function CreateDialog({
  direct,
  shared,
  close,
  open,
}: {
  direct: boolean
  shared: Shared
  close: () => void
  open: (id: string) => void
}) {
  const [name, setName] = useState('')
  const [topic, setTopic] = useState('')
  const [hidden, hide] = useState(false)
  const [chosen, choose] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const people = [...shared.members.filter((m) => m.id !== shared.me.id), ...botPeople(shared)]
  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    try {
      const { id } = await api<{ id: string }>('chat/conversations', {
        kind: direct ? 'dm' : hidden ? 'private' : 'channel',
        members: chosen,
        ...(direct ? {} : { name, topic }),
      })
      await shared.chat.sync()
      close()
      open(id)
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }
  const slug = channelName(name)
  return (
    <Modal title={direct ? 'New message' : 'New channel'} onClose={close}>
      <form className="stack" onSubmit={(e) => void submit(e)}>
        {!direct && (
          <>
            <Field label="Name">
              <input
                autoFocus
                value={name}
                maxLength={limits.name}
                placeholder="for example, website"
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            {slug && slug !== name && <small>Shows as #{slug}</small>}
            <Field label="Description (optional)">
              <input value={topic} maxLength={limits.topic} onChange={(e) => setTopic(e.target.value)} />
            </Field>
            <label className="check">
              <input type="checkbox" checked={hidden} onChange={(e) => hide(e.target.checked)} />
              Private. Only people you add can find or read it.
            </label>
          </>
        )}
        <b>{direct ? 'Who is it for?' : 'Add people (optional)'}</b>
        <PeoplePicker people={people} chosen={chosen} choose={choose} />
        {error && <p role="alert">{error}</p>}
        <FormActions
          close={close}
          submit={direct ? 'Start conversation' : 'Create channel'}
          disabled={busy || (direct ? !chosen.length : !slug)}
        />
      </form>
    </Modal>
  )
}
export function BrowseDialog({
  close,
  open,
  create,
}: {
  close: () => void
  open: (id: string) => void
  create: () => void
}) {
  const [channels, setChannels] =
    useState<
      { id: string; name: string; topic: string; people: number; joined: boolean; archived: boolean }[]
    >()
  const [filter, setFilter] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    api<{ channels: NonNullable<typeof channels> }>('chat/channels')
      .then((r) => setChannels(r.channels))
      .catch((e: Error) => setError(e.message))
  }, [])
  const shown = channels?.filter((c) =>
    (c.name + ' ' + c.topic).toLowerCase().includes(filter.trim().toLowerCase()),
  )
  return (
    <Modal title="Browse channels" onClose={close}>
      <div className="stack">
        <input
          autoFocus
          type="search"
          aria-label="Find a channel"
          placeholder="Find a channel"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <div className="result-list">
          {shown?.map((c) => (
            <button
              key={c.id}
              onClick={() => {
                close()
                open(c.id)
              }}
            >
              #{c.name}
              <small>
                {c.archived
                  ? 'Archived'
                  : c.joined
                    ? 'Joined'
                    : c.people + (c.people === 1 ? ' person' : ' people')}
                {c.topic && ' · ' + c.topic}
              </small>
            </button>
          ))}
        </div>
        {shown && !shown.length && <p>No channels found.</p>}
        {error && <p role="alert">{error}</p>}
        <button className="btn" onClick={create}>
          Create a channel
        </button>
      </div>
    </Modal>
  )
}
const levels: [NotifyLevel, string][] = [
  ['default', 'Standard'],
  ['all', 'Every message'],
  ['mentions', 'Only mentions'],
  ['none', 'Mute'],
]
export function DetailsDialog({
  meta,
  summary,
  shared,
  close,
  left,
}: {
  meta: Meta
  summary?: Conversation
  shared: Shared
  close: () => void
  left: () => void
}) {
  const { me, members, names, chat } = shared
  const [name, setName] = useState(summary?.name ?? meta.name)
  const [topic, setTopic] = useState(summary?.topic ?? meta.topic)
  const [adding, setAdding] = useState<string[]>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [asking, ask] = useState<'archive' | 'leave'>()
  const channel = meta.kind === 'channel' || meta.kind === 'private'
  const manager = me.role !== 'member' || summary?.createdBy === me.id
  const here = summary?.members ?? []
  async function act(body: object, done?: () => void) {
    setBusy(true)
    setError('')
    try {
      await api('chat/conversations/' + meta.id, body)
      await chat.sync()
      done?.()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title={channel ? '#' + (summary?.name ?? meta.name) : 'Conversation details'} onClose={close}>
      <div className="stack tc-details">
        {summary && (
          <Field label="Unread badges and alerts">
            <select
              value={summary.notify}
              disabled={busy}
              onChange={(e) => void act({ action: 'notify', level: e.target.value })}
            >
              {levels.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
        )}
        {channel && !meta.archived && (summary || meta.kind === 'channel') && (
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              void act({ action: 'edit', topic, ...(manager ? { name } : {}) }, () =>
                shared.notify('Channel updated'),
              )
            }}
          >
            {manager && (
              <Field label="Name">
                <input value={name} maxLength={limits.name} onChange={(e) => setName(e.target.value)} />
              </Field>
            )}
            <Field label="Description">
              <input value={topic} maxLength={limits.topic} onChange={(e) => setTopic(e.target.value)} />
            </Field>
            <button
              className="btn"
              disabled={
                busy || (name === (summary?.name ?? meta.name) && topic === (summary?.topic ?? meta.topic))
              }
            >
              Save changes
            </button>
          </form>
        )}
        {here.length > 0 && (
          <div>
            <h3>{here.length === 1 ? '1 person' : here.length + ' people'}</h3>
            <ul className="tc-roster">
              {here.map((id) => (
                <li key={id}>
                  <span aria-hidden="true">
                    <Avatar name={names(id)} />
                  </span>
                  <span>
                    {names(id)}
                    {id === me.id && ' (you)'}
                  </span>
                  {channel && manager && !summary?.everyone && id !== me.id && (
                    <button
                      className="btn small"
                      disabled={busy}
                      aria-label={'Remove ' + names(id)}
                      onClick={() => void act({ action: 'remove', member: id })}
                    >
                      Remove
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
        {channel &&
          summary &&
          !summary.everyone &&
          (adding ? (
            <>
              <PeoplePicker
                people={[...members, ...botPeople(shared)].filter((m) => !here.includes(m.id))}
                chosen={adding}
                choose={setAdding}
              />
              <button
                className="btn primary"
                disabled={busy || !adding.length}
                onClick={() => void act({ action: 'invite', members: adding }, () => setAdding(undefined))}
              >
                Add {adding.length || ''} to channel
              </button>
            </>
          ) : (
            <button className="btn" onClick={() => setAdding([])}>
              Add people
            </button>
          ))}
        {error && <p role="alert">{error}</p>}
        {meta.kind === 'record' && (
          <button
            className="btn"
            disabled={busy}
            onClick={() => void act({ action: summary ? 'leave' : 'join' }, summary ? left : undefined)}
          >
            {summary ? 'Stop following' : 'Follow this discussion'}
          </button>
        )}
        {channel && !summary?.everyone && (
          <div className="actions">
            {meta.archived ? (
              manager && (
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => void act({ action: 'unarchive' }, left)}
                >
                  Restore channel
                </button>
              )
            ) : asking ? (
              <>
                <p>
                  {asking === 'archive'
                    ? 'Archive this channel for everyone? Messages stay readable and it can be restored.'
                    : meta.kind === 'private'
                      ? 'Leave this private channel? Someone inside must add you back.'
                      : 'Leave this channel? You can join again any time.'}
                </p>
                <button
                  className="btn primary"
                  disabled={busy}
                  onClick={() => void act({ action: asking }, left)}
                >
                  {asking === 'archive' ? 'Archive channel' : 'Leave channel'}
                </button>
                <button className="btn" onClick={() => ask(undefined)}>
                  Cancel
                </button>
              </>
            ) : (
              <>
                {summary && (
                  <button className="btn" onClick={() => ask('leave')}>
                    Leave
                  </button>
                )}
                {manager && (summary || meta.kind === 'channel') && (
                  <button className="btn" onClick={() => ask('archive')}>
                    Archive
                  </button>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </Modal>
  )
}
