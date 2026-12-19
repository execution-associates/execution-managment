import { useEffect, useRef, useState } from 'react'
import { Bot, Globe, Inbox, Mail, MessageCircle, MessageSquare, Send } from 'lucide-react'
import { http, run } from './client'
import { SupportDesk as SupportDeskSchema } from './contracts'
import { CopyButton, Field, Modal } from './ui'
import { gateways } from './assistant'
import { teamAccess, type SupportSettings as Settings, type SupportAccess } from './support-policy'
import SupportTraining from './SupportTraining'
import VoiceSetup from './VoiceSetup'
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
      goal: 'Help visitors arrange a consultation.',
      instructions: 'Our team runs weekday consultations. Ask for a preferred day and time zone.',
      handoff: 'Pass requests for a confirmed date to the team.',
      faqs: [{ question: 'Do you take weekend calls?', answer: 'We offer weekday consultations.' }],
      context: 'latest',
      access: { ...teamAccess, web: 'draft' },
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

export default function SupportDesk({
  onClose,
  demo,
  initialVoice = false,
  ask,
}: {
  onClose: () => void
  demo: boolean
  initialVoice?: boolean
  ask: (prompt: string) => void
}) {
  const [voice, showVoice] = useState(initialVoice)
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
          const next = await run(http.get(SupportDeskSchema, 'support'))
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
      const result = demo
        ? preview(desk, change)
        : await run(http.post(SupportDeskSchema, 'support', change))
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
    if (settings) {
      const next = { ...settings, ...patch }
      setEdits({ ...next, automatic: Object.values(next.access).includes('automatic') })
    }
    report('')
  }
  const chat = location.origin + '/support'
  const callback = location.origin + '/api/support/meta'
  const twilio = location.origin + '/api/twilio/inbound'
  const gateway =
    settings?.engine === 'openrouter' || settings?.engine === 'cheaperinference' ? settings.engine : undefined
  const ids = Object.keys(channels) as Channel[]
  const automatic = ids.filter((id) => settings?.access[id] === 'automatic')
  const roomAI = room && desk?.settings.access[room.channel] !== 'team'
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
                  <button
                    className="btn small"
                    aria-pressed={!configure && !voice}
                    onClick={() => {
                      showVoice(false)
                      setConfigure(false)
                    }}
                  >
                    <Inbox />
                    Conversations{' '}
                    {waiting ? (
                      <span className="count">
                        {waiting} {waiting === 1 ? 'draft' : 'drafts'}
                      </span>
                    ) : null}
                  </button>
                  <button
                    className="btn small"
                    aria-pressed={configure && !voice}
                    onClick={() => {
                      showVoice(false)
                      setConfigure(true)
                    }}
                  >
                    <Bot />
                    Chatbot setup{edits ? ' •' : ''}
                  </button>
                  <button className="btn small" aria-pressed={voice} onClick={() => showVoice(true)}>
                    Voice setup
                  </button>
                </div>
                {voice ? (
                  <VoiceSetup
                    demo={demo}
                    ask={ask}
                    webEnabled={!!desk.settings.webSpeech && desk.settings.web}
                    chatbot={(speech) => {
                      if (speech) edit({ web: true, webSpeech: true })
                      showVoice(false)
                      setConfigure(true)
                    }}
                  />
                ) : configure ? (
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
                                access: teamAccess,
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
                        <SupportTraining
                          settings={settings}
                          edit={edit}
                          demo={demo}
                          ready={
                            gateway ? desk.ready[gateway] : desk.ready.cli && desk.settings.engine === 'cli'
                          }
                        />
                      )}
                      <div className="sd-section">
                        <h3>Channels &amp; access</h3>
                        <small>
                          Enable a channel to bring messages into this desk. Team only keeps them out of AI.
                          {settings.engine !== 'manual' &&
                            ' Choose draft for approval or automatic for immediate replies. Changing engines resets access to team only.'}
                        </small>
                      </div>
                      <div className="sd-channels">
                        {ids.map((id) => {
                          const [name, Icon] = channels[id]
                          return (
                            <div key={id} className="sd-channel">
                              <label className="sd-row">
                                <Icon size={16} />
                                {name}
                                <small>
                                  {id === 'web' ? 'Built in' : desk.ready[id] ? 'Configured' : 'Setup needed'}
                                </small>
                                <input
                                  type="checkbox"
                                  checked={settings[id]}
                                  onChange={(e) =>
                                    edit({
                                      [id]: e.target.checked,
                                      access: { ...settings.access, [id]: 'team' },
                                    })
                                  }
                                />
                              </label>
                              {settings[id] && settings.engine !== 'manual' && (
                                <select
                                  aria-label={name + ' AI access'}
                                  value={settings.access[id]}
                                  onChange={(e) =>
                                    edit({
                                      access: { ...settings.access, [id]: e.target.value as SupportAccess },
                                    })
                                  }
                                >
                                  <option value="team">Team only</option>
                                  <option value="draft">AI drafts for review</option>
                                  {id !== 'email' && <option value="automatic">Send automatically</option>}
                                </select>
                              )}
                            </div>
                          )
                        })}
                      </div>
                      {settings.web && (
                        <div className="sd-hint">
                          <label className="sd-row">
                            <input
                              type="checkbox"
                              checked={!!settings.webSpeech}
                              onChange={(e) => edit({ webSpeech: e.target.checked })}
                            />
                            Voice controls in chat
                          </label>
                          <p>
                            Visitors can dictate and review text or hear replies in supported browsers. Their
                            browser may use an external speech service.
                          </p>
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
                      {automatic.length > 0 && (
                        <div className="sd-hint" role="status">
                          <strong>
                            Automatic replies on {automatic.map((id) => channels[id][0]).join(', ')}
                          </strong>
                          <p>
                            Customers on these channels can receive AI replies without your review. Try a
                            practice question before saving.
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
                        {roomAI && (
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
                        roomAI &&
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
