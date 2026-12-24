import { useCallback, useEffect, useState, type FormEvent } from 'react'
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
  const [name, setName] = useState('')
  const [ownerId, setOwner] = useState(me.id)
  const [secret, setSecret] = useState<{ bot: string; kind: 'key' | 'address'; value: string }>()
  const [target, setTarget] = useState<Record<string, string>>({})
  const [stopping, stop] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const load = useCallback(
    () =>
      api<{ bots: Bot[] }>('chat/bots').then(
        (r) => setBots(r.bots),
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
          A bot reads and posts only in conversations it was added to. It cannot open contacts, deals or
          files. Add one from a conversation’s details.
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
                  {names(bot.ownerId)} is responsible ·{' '}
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
                    disabled={busy}
                    onClick={() =>
                      void act<{ token: string }>({ action: 'key', id: bot.id }, (r) =>
                        setSecret({ bot: bot.name, kind: 'key', value: r.token }),
                      )
                    }
                  >
                    {bot.hasKey ? 'Replace MCP key' : 'Create MCP key'}
                  </button>
                  {inside.length > 0 && (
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
            </section>
          )
        })}
        {bots && !bots.length && <p>No bots yet.</p>}
        <form className="tc-new-bot" onSubmit={create}>
          <Field label="New bot name">
            <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Responsible teammate">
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
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  )
}
