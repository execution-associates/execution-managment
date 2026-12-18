import { useEffect, useRef, useState } from 'react'
import { Bot, Globe, Inbox, Mail, MessageCircle, MessageSquare, Send } from 'lucide-react'
import { CopyButton, Field, Modal, Toggle, api } from './ui'
import { gateways } from './assistant'
import './support-desk.css'

const channels = {
  web: ['Website', Globe],
  messenger: ['Meta Messenger', MessageCircle],
  sms: ['SMS', MessageSquare],
  email: ['Email', Mail],
} as const
const engines = { manual: 'Team only', cli: 'Local CLI', ...gateways }
const roles = {
  user: 'Customer',
  agent: 'Team',
  assistant: 'AI',
  draft: 'Draft for review',
  error: 'Delivery notice',
}
type Channel = keyof typeof channels
type Settings = Record<Channel, boolean> & {
  name: string
  instructions: string
  engine: keyof typeof engines
  model: string
  automatic: boolean
}
type Conversation = {
  id: string
  channel: Channel
  sender: string
  updatedAt: number
  paused: boolean
  messages: { role: keyof typeof roles; text: string; at: number }[]
}
type Desk = {
  settings: Settings
  ready: Record<Exclude<Channel, 'web'> | keyof typeof gateways | 'cli', boolean>
  conversations: Conversation[]
}
type Change =
  | { action: 'settings'; settings: Settings }
  | { action: 'reply'; id: string; text: string }
  | { action: 'pause'; id: string; paused: boolean }
  | { action: 'dismiss'; id: string }

function sample(): Desk {
  const now = Date.now()
  return {
    settings: {
      name: 'Support',
      instructions: 'Help visitors book a consultation. Ask before sharing their information.',
      engine: 'cli',
      model: '',
      web: true,
      messenger: false,
      sms: false,
      email: false,
      automatic: false,
    },
    ready: {
      openrouter: false,
      cheaperinference: false,
      cli: true,
      email: true,
      sms: true,
      messenger: false,
    },
    conversations: [
      {
        id: 'example',
        sender: 'Website visitor',
        channel: 'web',
        paused: false,
        updatedAt: now,
        messages: [
          { role: 'user', text: 'Can we book a call next week?', at: now - 60000 },
          { role: 'draft', text: 'Of course. What day and time zone work best for you?', at: now },
        ],
      },
    ],
  }
}
function preview(data: Desk, change: Change): Desk {
  if (change.action === 'settings') return { ...data, settings: change.settings }
  return {
    ...data,
    conversations: data.conversations.map((c) => {
      if (c.id !== change.id) return c
      if (change.action === 'pause') return { ...c, paused: change.paused }
      const messages = c.messages.filter((m) => m.role !== 'draft')
      if (change.action === 'reply') messages.push({ role: 'agent', text: change.text, at: Date.now() })
      return { ...c, paused: change.action === 'reply' || c.paused, messages, updatedAt: Date.now() }
    }),
  }
}

export default function SupportDesk({ onClose, demo }: { onClose: () => void; demo: boolean }) {
  const [desk, setDesk] = useState<Desk | undefined>(() => (demo ? sample() : undefined))
  const [configure, setConfigure] = useState(false)
  const [edits, setEdits] = useState<Settings>()
  const [selected, select] = useState('')
  const [replies, write] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [notice, report] = useState('')
  const [error, fail] = useState('')
  const [loadError, warn] = useState('')
  const [discard, confirm] = useState(false)
  const log = useRef<HTMLDivElement>(null)

  // Poll only while the desk is open. Mutations supersede outstanding reads.
  useEffect(() => {
    if (demo || busy) return
    let active = true
    let timer: number
    async function refresh() {
      try {
        if (document.visibilityState === 'visible') {
          const next = await api<Desk>('support')
          if (active) {
            setDesk(next)
            warn('')
          }
        }
      } catch (e) {
        if (active) warn(e instanceof Error ? e.message : 'Unable to refresh conversations.')
      }
      if (active) timer = window.setTimeout(refresh, 10000)
    }
    void refresh()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [demo, busy])

  const room = desk?.conversations.find((c) => c.id === selected) ?? desk?.conversations[0]
  const latest = room?.messages.at(-1)
  const reply = room ? (replies[room.id] ?? '') : ''
  const limit = room?.channel === 'sms' ? 1600 : 1800
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [room?.id, latest?.at, configure])
  useEffect(() => {
    if (room && room.id !== selected) select(room.id)
  }, [room, selected])

  async function submit(change: Change) {
    if (!desk || busy) return
    setBusy(true)
    fail('')
    report('')
    try {
      const result = demo ? preview(desk, change) : await api<Desk>('support', change)
      setDesk(result)
      warn('')
      if (change.action === 'settings') {
        setEdits(undefined)
        report('Support settings saved.')
      }
      if (change.action === 'reply' || (change.action === 'dismiss' && reply === latest?.text))
        write((previous) => ({ ...previous, [change.id]: '' }))
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Unable to save changes.')
    } finally {
      setBusy(false)
    }
  }
  function close() {
    if (busy) return
    if (edits || Object.values(replies).some((s) => s.trim())) confirm(true)
    else onClose()
  }
  const settings = edits ?? desk?.settings
  function edit(patch: Partial<Settings>) {
    if (settings) setEdits({ ...settings, ...patch })
    report('')
  }
  const chat = location.origin + '/support'
  const callback = location.origin + '/api/support/meta'
  const twilio = location.origin + '/api/twilio/inbound'
  const gateway =
    settings?.engine === 'openrouter' || settings?.engine === 'cheaperinference' ? settings.engine : undefined
  const ids = Object.keys(channels) as Channel[]
  const enabled = ids.filter((c) => desk?.settings[c])
  const waiting = desk?.conversations.filter((c) => c.messages.at(-1)?.role === 'draft').length
  return (
    <Modal wide title="Customer support" onClose={close}>
      <div className="support-desk">
        {discard ? (
          <div className="sd-row">
            <strong>Discard unsaved edits and replies?</strong>
            <button className="btn" onClick={() => confirm(false)}>
              Keep editing
            </button>
            <button className="btn primary" onClick={onClose}>
              Discard
            </button>
          </div>
        ) : (
          <>
            {demo && <small>Demo only. Changes stay in this window and no messages are sent.</small>}
            {(error || loadError) && <p role="alert">{error || loadError}</p>}
            {!desk && !loadError && <p role="status">Loading conversations…</p>}
            {desk && settings && (
              <>
                <div className="sd-row">
                  <button className="btn small" aria-pressed={!configure} onClick={() => setConfigure(false)}>
                    <Inbox />
                    Conversations{' '}
                    {waiting ? (
                      <span className="count">
                        {waiting} {waiting === 1 ? 'draft' : 'drafts'}
                      </span>
                    ) : null}
                  </button>
                  <button className="btn small" aria-pressed={configure} onClick={() => setConfigure(true)}>
                    <Bot />
                    Chatbot setup{edits ? ' •' : ''}
                  </button>
                </div>
                {configure ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault()
                      void submit({ action: 'settings', settings })
                    }}
                  >
                    <fieldset disabled={busy}>
                      <div className="form-grid">
                        <Field label="Chatbot name">
                          <input
                            required
                            maxLength={60}
                            value={settings.name}
                            onChange={(e) => edit({ name: e.target.value })}
                          />
                        </Field>
                        <Field label="Reply engine">
                          <select
                            value={settings.engine}
                            onChange={(e) =>
                              edit({
                                engine: e.target.value as Settings['engine'],
                                automatic: false,
                                model: '',
                              })
                            }
                          >
                            {Object.entries(engines).map(([key, name]) => (
                              <option key={key} value={key}>
                                {name}
                              </option>
                            ))}
                          </select>
                        </Field>
                      </div>
                      {gateway && (
                        <>
                          <small>
                            {desk.ready[gateway]
                              ? 'Connected through AI studio.'
                              : 'Open AI studio and save your ' + engines[gateway] + ' API key first.'}
                          </small>
                          <Field label="Model">
                            <input
                              maxLength={100}
                              placeholder="Use the configured model"
                              value={settings.model}
                              onChange={(e) => edit({ model: e.target.value })}
                            />
                          </Field>
                        </>
                      )}
                      {settings.engine === 'cli' && (
                        <div className="sd-hint">
                          {desk.ready.cli
                            ? 'Host token configured. '
                            : 'Set a random SUPPORT_TOKEN of at least 32 characters on the host. '}
                          On your computer or VM, set <code>CRM_URL</code> to <code>{location.origin}</code>{' '}
                          and match <code>SUPPORT_TOKEN</code> to the host secret. Run{' '}
                          <code>npm run support:cli -- codex</code> or replace <code>codex</code> with{' '}
                          <code>claude</code>.
                        </div>
                      )}
                      {settings.engine !== 'manual' && (
                        <>
                          <Field label="Instructions and business information">
                            <textarea
                              rows={5}
                              required={settings.automatic}
                              value={settings.instructions}
                              maxLength={4000}
                              placeholder="Share opening hours, booking links and when to hand off to a person. Leave out secrets."
                              onChange={(e) => edit({ instructions: e.target.value })}
                            />
                          </Field>
                          <small>
                            The selected engine receives customer messages and your instructions. Its usage
                            fees may apply.
                          </small>
                        </>
                      )}
                      <div className="sd-channels">
                        {ids.map((id) => {
                          const [name, Icon] = channels[id]
                          return (
                            <label className="sd-row" key={id}>
                              <Icon size={16} />
                              {name}
                              <small>
                                {id === 'web' ? 'Built in' : desk.ready[id] ? 'Connected' : 'Setup needed'}
                              </small>
                              <input
                                type="checkbox"
                                checked={settings[id]}
                                onChange={(e) => edit({ [id]: e.target.checked })}
                              />
                            </label>
                          )
                        })}
                      </div>
                      {settings.web && (
                        <div className="sd-hint">
                          The built-in site adds chat automatically. Link to this page from another website.
                          <div className="sd-row">
                            <code>{chat}</code>
                            <CopyButton label="Copy chat link" value={chat} />
                          </div>
                        </div>
                      )}
                      {settings.messenger && (
                        <div className="sd-hint">
                          Set META_PAGE_TOKEN, META_APP_SECRET, META_VERIFY_TOKEN and META_PAGE_ID on the
                          host. Subscribe your Facebook Page to messages using this webhook.
                          <div className="sd-row">
                            <code>{callback}</code>
                            <CopyButton label="Copy webhook" value={callback} />
                          </div>
                        </div>
                      )}
                      {settings.sms && (
                        <div className="sd-hint">
                          Connect Twilio in Settings. On the host, set SUPPORT_SMS_ENABLED=true,
                          TWILIO_AUTH_TOKEN and TWILIO_INBOX_EMAIL for a member with Inbox access.
                          <div className="sd-row">
                            <code>{twilio}</code>
                            <CopyButton label="Copy SMS webhook" value={twilio} />
                          </div>
                        </div>
                      )}
                      {settings.email && (
                        <div className="sd-hint">
                          Connect Cloudflare Email and route incoming mail to a dedicated team inbox. Set
                          SUPPORT_INBOX_EMAIL to that address and INBOX_SEND_DOMAIN to its domain on the host.
                          Always verify the sender and review email drafts before sending.
                        </div>
                      )}
                      {settings.engine !== 'manual' && (
                        <div className="sd-hint">
                          <Toggle
                            checked={settings.automatic}
                            onChange={(automatic) => edit({ automatic })}
                            label="Send AI replies automatically on web, Messenger and SMS"
                          />
                          <p>
                            {settings.automatic
                              ? 'Add business instructions above. Customers on enabled channels can receive replies without review. Email stays in draft.'
                              : 'Review each draft before sending. Pause AI in any conversation to take over.'}
                          </p>
                        </div>
                      )}
                      <div className="sd-row">
                        <button
                          type="submit"
                          className="btn primary"
                          disabled={!edits || !settings.name.trim()}
                        >
                          Save support settings
                        </button>
                        {notice && <span role="status">{notice}</span>}
                      </div>
                    </fieldset>
                  </form>
                ) : !room ? (
                  <div className="sd-start">
                    <MessageCircle size={25} />
                    <h3>{enabled.length ? 'Waiting for your first message' : 'How can we help?'}</h3>
                    <p>
                      {enabled.length
                        ? 'Messages from enabled channels will appear here.'
                        : 'Connect your inbox or add a chat window to your website. Start with your team or let AI draft the first reply.'}
                    </p>
                    {desk.settings.web && <CopyButton label="Copy chat link" value={chat} />}
                    <button className="btn primary" onClick={() => setConfigure(true)}>
                      Set up channels
                    </button>
                  </div>
                ) : (
                  <div className="sd-inbox">
                    <div className="sd-list" aria-label="Conversations">
                      {desk.conversations.map((c) => {
                        const [name, Icon] = channels[c.channel]
                        const last = c.messages.at(-1)
                        return (
                          <button key={c.id} aria-pressed={c.id === room.id} onClick={() => select(c.id)}>
                            <small>
                              <Icon size={14} />
                              {name}
                              {last?.role === 'draft' ? ' · Draft' : c.paused ? ' · Paused' : ''}
                            </small>
                            <strong>{c.sender}</strong>
                            <span>{last?.text}</span>
                          </button>
                        )
                      })}
                    </div>
                    <div className="sd-thread">
                      <div className="sd-row">
                        <strong>{room.sender}</strong>
                        <small>{channels[room.channel][0]}</small>
                        {desk.settings.engine !== 'manual' && (
                          <button
                            className="btn small"
                            disabled={busy}
                            onClick={() =>
                              void submit({ action: 'pause', id: room.id, paused: !room.paused })
                            }
                          >
                            {room.paused ? 'Resume AI' : 'Pause AI'}
                          </button>
                        )}
                      </div>
                      <div className="sd-messages" role="log" aria-label="Conversation history" ref={log}>
                        {room.messages.map((m, i) => (
                          <div className={'sd-message sd-' + m.role} key={i}>
                            <small>
                              {roles[m.role]} ·{' '}
                              {new Date(m.at).toLocaleString(undefined, {
                                dateStyle: 'short',
                                timeStyle: 'short',
                              })}
                            </small>
                            <div>{m.text}</div>
                            {m === latest && m.role === 'draft' && (
                              <div className="sd-row">
                                <button
                                  className="btn small"
                                  disabled={busy || !!reply}
                                  onClick={() => write({ ...replies, [room.id]: m.text })}
                                >
                                  Edit draft
                                </button>
                                <button
                                  className="btn small"
                                  disabled={busy}
                                  onClick={() => void submit({ action: 'dismiss', id: room.id })}
                                >
                                  Dismiss
                                </button>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                      <textarea
                        aria-label="Reply to customer"
                        disabled={busy}
                        rows={3}
                        maxLength={limit}
                        value={reply}
                        placeholder="Write a reply…"
                        onChange={(e) => write({ ...replies, [room.id]: e.target.value })}
                      />
                      {!desk.settings[room.channel] ? (
                        <small>Enable this channel in Chatbot setup to reply.</small>
                      ) : (
                        desk.settings.engine !== 'manual' &&
                        !room.paused && <small>Sending a reply pauses AI for this conversation.</small>
                      )}
                      <div className="sd-row">
                        <small>
                          {reply.length} / {limit}
                        </small>
                        <button
                          className="btn primary"
                          disabled={
                            busy || !desk.settings[room.channel] || !reply.trim() || reply.length > limit
                          }
                          onClick={() => void submit({ action: 'reply', id: room.id, text: reply.trim() })}
                        >
                          <Send />
                          Send reply
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
