import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { botGroups } from '../team-chat'
import { api, CopyButton, Field, Modal } from '../ui'
import type { Shared } from './Conversation'

interface Bot {
  id: string
  name: string
  ownerId: string
  active: boolean
  hasKey: boolean
  hookConversation: string | null
  lastUsed: number | null
  address: string | null
  off: string[]
}
interface Detail {
  versions: { version: number; body: string; savedAt: number }[]
  calls: { id: number; at: number; tool: string; detail: string; ok: number }[]
  mail: { id: string; sent: number; from: string; to: string; subject: string; body: string; at: string }[]
}
const groupNames: Record<string, string> = { Inbox: 'Your inbox', Sales: 'Deals', Automations: 'Workflows' }

function BotSettings({
  bot,
  domain,
  shared,
  busy,
  act,
}: {
  bot: Bot
  domain: string
  shared: Shared
  busy: boolean
  act: (body: object, done?: () => void) => Promise<void>
}) {
  const { me, members, names } = shared
  const own = bot.ownerId === me.id
  const admin = me.role === 'admin'
  const [detail, setDetail] = useState<Detail>()
  const [error, setError] = useState('')
  const [text, setText] = useState('')
  const [address, setAddress] = useState(bot.address?.split('@')[0] ?? '')
  const [ownerId, setOwner] = useState(bot.ownerId)
  const load = useCallback(
    (fill: boolean) =>
      api<Detail>('chat/bots?id=' + encodeURIComponent(bot.id)).then(
        (r) => {
          setDetail(r)
          if (fill) setText(r.versions[0]?.body ?? '')
        },
        (e: Error) => setError(e.message),
      ),
    [bot.id],
  )
  useEffect(() => void load(true), [load])
  const current = detail?.versions[0]
  return (
    <div className="stack tc-bot-settings">
      {error && <p role="alert">{error}</p>}
      {own ? (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault()
            void act(
              { action: 'instructions', id: bot.id, text, version: current?.version ?? 0 },
              () => void load(true),
            )
          }}
        >
          <Field label="Instructions">
            <textarea
              rows={7}
              maxLength={20000}
              value={text}
              disabled={!detail}
              placeholder="What it does, how it should write, and when to ask you."
              onChange={(e) => setText(e.target.value)}
            />
          </Field>
          <div className="actions">
            <button
              className="btn small primary"
              disabled={busy || !detail || text.trim() === (current?.body ?? '')}
            >
              Save instructions
            </button>
            {(detail?.versions.length ?? 0) > 1 && (
              <select
                aria-label="Earlier instructions"
                value=""
                onChange={(e) =>
                  setText(detail!.versions.find((v) => v.version === Number(e.target.value))?.body ?? text)
                }
              >
                <option value="">Load an earlier version</option>
                {detail!.versions.slice(1).map((v) => (
                  <option key={v.version} value={v.version}>
                    {new Date(v.savedAt).toLocaleString()}
                  </option>
                ))}
              </select>
            )}
          </div>
        </form>
      ) : (
        <p>Only {names(bot.ownerId)} can write its instructions, create its key or read its mail.</p>
      )}
      <fieldset className="tc-bot-access" disabled={busy}>
        <legend>What it can use, up to {own ? 'your' : names(bot.ownerId) + '’s'} own access</legend>
        {botGroups.map((group) => (
          <label key={group}>
            <input
              type="checkbox"
              checked={!bot.off.includes(group)}
              onChange={(e) =>
                void act({
                  action: 'access',
                  id: bot.id,
                  off: e.target.checked ? bot.off.filter((g) => g !== group) : [...bot.off, group],
                })
              }
            />
            {group === 'Inbox' && !own ? 'Their inbox' : (groupNames[group] ?? group)}
          </label>
        ))}
      </fieldset>
      {admin && (
        <form
          className="tc-bot-row"
          onSubmit={(e) => {
            e.preventDefault()
            void act({
              action: 'address',
              id: bot.id,
              address: address.trim() && address.trim() + '@' + domain,
            })
          }}
        >
          <Field label={domain ? 'Email address, before @' + domain : 'Email address'}>
            <input
              value={address}
              disabled={!domain}
              placeholder={domain ? '' : 'Set up company email first'}
              onChange={(e) => setAddress(e.target.value)}
            />
          </Field>
          <button
            className="btn small"
            disabled={busy || !domain || address.trim() === (bot.address?.split('@')[0] ?? '')}
          >
            Save address
          </button>
        </form>
      )}
      {admin && (
        <form
          className="tc-bot-row"
          onSubmit={(e) => {
            e.preventDefault()
            void act({ action: 'owner', id: bot.id, ownerId })
          }}
        >
          <Field label="In charge. A change stops the current key.">
            <select value={ownerId} onChange={(e) => setOwner(e.target.value)}>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </Field>
          <button className="btn small" disabled={busy || ownerId === bot.ownerId}>
            Change
          </button>
        </form>
      )}
      {!!detail?.mail.length && (
        <details>
          <summary>Its mail</summary>
          <ul className="tc-bot-log">
            {detail.mail.map((m) => (
              <li key={m.id}>
                <details>
                  <summary>
                    {m.sent ? 'To ' + m.to : 'From ' + m.from} · {m.subject}
                    <small> {new Date(m.at).toLocaleString()}</small>
                  </summary>
                  <p className="tc-bot-mail">{m.body}</p>
                </details>
              </li>
            ))}
          </ul>
        </details>
      )}
      <details>
        <summary>Recent activity</summary>
        {detail && !detail.calls.length && <p>Nothing yet.</p>}
        <ul className="tc-bot-log">
          {detail?.calls.map((c) => (
            <li key={c.id}>
              <code>{c.tool}</code> {c.detail} {!c.ok && <b>Failed</b>}
              <small> {new Date(c.at).toLocaleString()}</small>
            </li>
          ))}
        </ul>
      </details>
    </div>
  )
}
export function BotsDialog({
  shared,
  titles,
  close,
}: {
  shared: Shared
  titles: (id: string) => string
  close: () => void
}) {
  const { chat, members, names, me } = shared
  const [bots, setBots] = useState<Bot[]>()
  const admin = me.role === 'admin'
  const [domain, setDomain] = useState('')
  const [open, setOpen] = useState('')
  const [name, setName] = useState('')
  const [ownerId, setOwner] = useState(me.id)
  const [secret, setSecret] = useState<{ bot: string; kind: 'key' | 'address'; value: string }>()
  const [target, setTarget] = useState<Record<string, string>>({})
  const [stopping, stop] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const load = useCallback(
    () =>
      api<{ bots: Bot[]; domain: string }>('chat/bots').then(
        (r) => {
          setBots(r.bots)
          setDomain(r.domain)
        },
        (e: Error) => setError(e.message),
      ),
    [],
  )
  useEffect(() => void load(), [load])
  async function act<T>(body: object, done?: (result: T) => void) {
    setBusy(true)
    setError('')
    try {
      // Kept apart: done?.(await …) would skip the request when there is no callback.
      const result = await api<T>('chat/bots', body)
      done?.(result)
      await Promise.all([load(), chat.sync()])
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  function create(e: FormEvent) {
    e.preventDefault()
    void act({ action: 'create', name, ownerId }, () => setName(''))
  }
  return (
    <Modal title="Bots" wide onClose={close}>
      <div className="stack">
        <p>
          A bot works with the access of the person in charge of it, including their email and files. In chat
          it reads only conversations it was added to. <b>Anyone there can ask it for things</b>, so tell it
          in its instructions what to keep private.
        </p>
        {secret && (
          <div className="tc-secret" role="status">
            <b>
              {secret.kind === 'key' ? 'MCP key' : 'Posting address'} for {secret.bot}
            </b>
            <code>{secret.value}</code>
            <CopyButton value={secret.value} />
            <small>
              Shown once. Store it in a password manager.{' '}
              {secret.kind === 'key'
                ? 'Connect the bot to ' + location.origin + '/mcp with this key as a bearer token.'
                : 'Send it Slack or Mattermost style messages. Anyone with the address can post.'}
            </small>
          </div>
        )}
        {bots?.map((bot) => {
          const inside = chat.conversations.filter((c) => c.members.includes(bot.id) && c.kind !== 'dm')
          return (
            <section key={bot.id} className="tc-bot" aria-label={bot.name}>
              <div>
                <b>{bot.name}</b>
                <small>
                  {bot.active ? '' : 'Off · '}
                  {bot.address && bot.address + ' · '}
                  {names(bot.ownerId)} is in charge ·{' '}
                  {bot.lastUsed ? 'last used ' + new Date(bot.lastUsed).toLocaleString() : 'never used'}
                  {bot.hookConversation && ' · posts to ' + titles(bot.hookConversation)}
                </small>
              </div>
              {!bot.active ? (
                <button
                  className="btn small"
                  disabled={busy}
                  onClick={() => void act({ action: 'enable', id: bot.id })}
                >
                  Turn on
                </button>
              ) : stopping === bot.id ? (
                <div className="actions">
                  <span>Its key and posting address stop working.</span>
                  <button
                    className="btn small primary"
                    disabled={busy}
                    onClick={() => void act({ action: 'disable', id: bot.id }, () => stop(''))}
                  >
                    Turn off {bot.name}
                  </button>
                  <button className="btn small" onClick={() => stop('')}>
                    Cancel
                  </button>
                </div>
              ) : (
                <div className="actions">
                  <button
                    className="btn small"
                    aria-expanded={open === bot.id}
                    onClick={() => setOpen(open === bot.id ? '' : bot.id)}
                  >
                    Settings
                  </button>
                  {bot.ownerId === me.id && (
                    <button
                      className="btn small"
                      disabled={busy}
                      onClick={() =>
                        void act<{ token: string }>({ action: 'key', id: bot.id }, (r) =>
                          setSecret({ bot: bot.name, kind: 'key', value: r.token }),
                        )
                      }
                    >
                      {bot.hasKey ? 'Replace MCP key' : 'Create MCP key'}
                    </button>
                  )}
                  {admin && inside.length > 0 && (
                    <>
                      <select
                        aria-label={'Where ' + bot.name + ' posts'}
                        value={target[bot.id] ?? inside[0].id}
                        onChange={(e) => setTarget({ ...target, [bot.id]: e.target.value })}
                      >
                        {inside.map((c) => (
                          <option key={c.id} value={c.id}>
                            {titles(c.id)}
                          </option>
                        ))}
                      </select>
                      <button
                        className="btn small"
                        disabled={busy}
                        onClick={() =>
                          void act<{ path: string }>(
                            { action: 'hook', id: bot.id, conversationId: target[bot.id] ?? inside[0].id },
                            (r) =>
                              setSecret({ bot: bot.name, kind: 'address', value: location.origin + r.path }),
                          )
                        }
                      >
                        {bot.hookConversation ? 'Replace posting address' : 'Create posting address'}
                      </button>
                    </>
                  )}
                  <button className="btn small" onClick={() => stop(bot.id)}>
                    Turn off
                  </button>
                </div>
              )}
              {bot.active && open === bot.id && (
                <BotSettings
                  key={bot.id + bot.ownerId + bot.address}
                  bot={bot}
                  domain={domain}
                  shared={shared}
                  busy={busy}
                  act={act}
                />
              )}
            </section>
          )
        })}
        {bots && !bots.length && <p>No bots yet.</p>}
        {admin && (
          <form className="tc-new-bot" onSubmit={create}>
            <Field label="New bot name">
              <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label="Who is in charge">
              <select value={ownerId} onChange={(e) => setOwner(e.target.value)}>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </Field>
            <button className="btn primary" disabled={busy || !name.trim()}>
              Add bot
            </button>
          </form>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  )
}
