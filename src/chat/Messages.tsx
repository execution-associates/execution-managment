import { useState } from 'react'
import { CornerDownRight, EllipsisVertical, MessageSquareText, RotateCcw } from 'lucide-react'
import { api, Avatar } from '../ui'
import { decodeMentions, encodeMentions, joinRefs, splitRefs, type ChatMessage } from '../team-chat'
import { Attachments, Body, dayOf, EmojiButton, timeOf, type Names } from './parts'
import type { Person } from './Composer'

export type Pending = ChatMessage & { pending: 'sending' | 'failed'; error?: string }
export type Item = ChatMessage | Pending
export interface MessageTools {
  me: string
  admin: boolean
  canSave: boolean
  names: Names
  people: Person[]
  notify: (message: string) => void
  update: (message: ChatMessage) => void
  openThread?: (id: string) => void
  createTask?: (message: ChatMessage) => void
  markUnread?: (message: ChatMessage) => void
  retry: (message: Pending) => void
  discard: (message: Pending) => void
}
function EditBox({
  message,
  tools,
  close,
}: {
  message: ChatMessage
  tools: MessageTools
  close: () => void
}) {
  const { text: words, refs } = splitRefs(message.body)
  const [text, setText] = useState(() => decodeMentions(words, (id) => tools.names(id)))
  const [busy, setBusy] = useState(false)
  async function save() {
    if (!text.trim() || busy) return
    setBusy(true)
    try {
      const body = joinRefs(encodeMentions(text.trim(), tools.people), refs)
      tools.update(
        (await api<{ message: ChatMessage }>('chat/messages/' + message.id, { body }, 'PATCH')).message,
      )
      close()
    } catch (e) {
      tools.notify((e as Error).message)
      setBusy(false)
    }
  }
  return (
    <div className="tc-edit">
      <textarea
        autoFocus
        aria-label="Edit message"
        value={text}
        rows={Math.min(10, text.split('\n').length + 1)}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            close()
          }
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void save()
          }
        }}
      />
      <button className="btn" onClick={close}>
        Cancel
      </button>
      <button className="btn primary" disabled={busy || !text.trim()} onClick={() => void save()}>
        Save
      </button>
    </div>
  )
}
function Row({
  message,
  compact,
  tools,
  inThread,
}: {
  message: Item
  compact: boolean
  tools: MessageTools
  inThread: boolean
}) {
  const [editing, edit] = useState(false)
  const [menu, setMenu] = useState(false)
  const [confirming, confirm] = useState(false)
  const pending = 'pending' in message ? message : undefined
  const own = message.author.kind === 'member' && message.author.id === tools.me
  const name = tools.names(message.author.id, message.author.name)
  async function react(emoji: string) {
    const on = !message.reactions.find((r) => r.emoji === emoji)?.members.includes(tools.me)
    try {
      tools.update(
        (await api<{ message: ChatMessage }>('chat/messages/' + message.id + '/reactions', { emoji, on }))
          .message,
      )
    } catch (e) {
      tools.notify((e as Error).message)
    }
  }
  async function remove() {
    try {
      await api('chat/messages/' + message.id, undefined, 'DELETE')
      tools.update({ ...message, body: '', files: [], reactions: [], deleted: true })
    } catch (e) {
      tools.notify((e as Error).message)
    }
    confirm(false)
    setMenu(false)
  }
  async function copy(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value)
      tools.notify(label)
    } catch {
      tools.notify('Copying is unavailable in this browser.')
    }
    setMenu(false)
  }
  const thread = message.thread
  return (
    <article
      id={(inThread ? 'thread-' : 'message-') + message.id}
      className={
        'tc-message' +
        (compact ? ' compact' : '') +
        (pending ? ' ' + pending.pending : '') +
        (menu ? ' menu-open' : '')
      }
      aria-label={name + ', ' + timeOf(message.createdAt)}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && menu) {
          e.stopPropagation()
          setMenu(false)
          confirm(false)
        }
      }}
      onBlur={(e) => {
        if (menu && !e.currentTarget.contains(e.relatedTarget) && e.relatedTarget) setMenu(false)
      }}
    >
      {compact ? <time className="tc-gutter">{timeOf(message.createdAt)}</time> : <Avatar name={name} />}
      <div className="tc-content">
        {!compact && (
          <header>
            <b>{name}</b>
            {message.author.kind === 'bot' && <small className="tc-tag">Bot</small>}
            {message.viaAi && <small className="tc-tag">via AI</small>}
            <time
              dateTime={new Date(message.createdAt).toISOString()}
              title={new Date(message.createdAt).toLocaleString()}
            >
              {timeOf(message.createdAt)}
            </time>
          </header>
        )}
        {message.parentId && !inThread && !message.deleted && (
          <button className="tc-replied" onClick={() => tools.openThread?.(message.parentId!)}>
            <CornerDownRight size={13} /> Replied in a thread
          </button>
        )}
        {message.deleted ? (
          <p className="tc-gone">Message deleted</p>
        ) : editing ? (
          <EditBox message={message} tools={tools} close={() => edit(false)} />
        ) : (
          <div className="tc-body">
            <Body body={message.body} me={tools.me} names={tools.names} />
            {message.editedAt && <small className="tc-edited">(edited)</small>}
          </div>
        )}
        {message.files.length > 0 && (
          <Attachments files={message.files} canSave={tools.canSave} notify={tools.notify} />
        )}
        {message.reactions.length > 0 && (
          <div className="tc-reactions">
            {message.reactions.map((r) => {
              const who = r.members.map((id) => tools.names(id)).join(', ')
              return (
                <button
                  key={r.emoji}
                  aria-pressed={r.members.includes(tools.me)}
                  aria-label={r.emoji + ' ' + who}
                  title={who}
                  onClick={() => void react(r.emoji)}
                >
                  {r.emoji} {r.members.length}
                </button>
              )
            })}
          </div>
        )}
        {thread && !inThread && (
          <button className="tc-thread-link" onClick={() => tools.openThread?.(message.id)}>
            <span className="tc-faces">
              {thread.people.slice(0, 3).map((id) => (
                <Avatar key={id} name={tools.names(id)} />
              ))}
            </span>
            <b>
              {thread.replies} {thread.replies === 1 ? 'reply' : 'replies'}
            </b>
            <small>
              Last {dayOf(thread.lastAt) === 'Today' ? '' : dayOf(thread.lastAt) + ' '}at{' '}
              {timeOf(thread.lastAt)}
            </small>
          </button>
        )}
        {pending?.pending === 'failed' && (
          <div className="tc-failed" role="alert">
            Not sent. {pending.error}{' '}
            <button className="link" onClick={() => tools.retry(pending)}>
              <RotateCcw size={13} /> Try again
            </button>
            <button className="link" onClick={() => tools.discard(pending)}>
              Discard
            </button>
          </div>
        )}
      </div>
      {!pending && !message.deleted && !editing && (
        <div className="tc-tools">
          <EmojiButton label="Add reaction" pick={(emoji) => void react(emoji)} />
          {!inThread && tools.openThread && (
            <button
              className="icon-btn"
              aria-label="Reply in thread"
              title="Reply in thread"
              onClick={() => tools.openThread!(message.parentId ?? message.id)}
            >
              <MessageSquareText size={17} />
            </button>
          )}
          <button
            className="icon-btn"
            aria-label="More actions"
            title="More actions"
            aria-expanded={menu}
            onClick={() => setMenu(!menu)}
          >
            <EllipsisVertical size={17} />
          </button>
          {menu && (
            <div className="tc-menu">
              {confirming ? (
                <>
                  <p>Delete this message{message.files.length ? ' and its files' : ''} for everyone?</p>
                  <button className="danger" onClick={() => void remove()}>
                    Delete message
                  </button>
                  <button onClick={() => confirm(false)}>Keep it</button>
                </>
              ) : (
                <>
                  <button
                    onClick={() =>
                      void copy(
                        location.origin + '/#Chat/' + message.conversationId + '/' + message.id,
                        'Link copied',
                      )
                    }
                  >
                    Copy link
                  </button>
                  {message.body && (
                    <button
                      onClick={() =>
                        void copy(
                          decodeMentions(message.body, (id) => tools.names(id)),
                          'Text copied',
                        )
                      }
                    >
                      Copy text
                    </button>
                  )}
                  {tools.markUnread && !inThread && (
                    <button
                      onClick={() => {
                        tools.markUnread!(message)
                        setMenu(false)
                      }}
                    >
                      Mark unread from here
                    </button>
                  )}
                  {tools.createTask && (
                    <button
                      onClick={() => {
                        tools.createTask!(message)
                        setMenu(false)
                      }}
                    >
                      Create task
                    </button>
                  )}
                  {own && message.body && (
                    <button
                      onClick={() => {
                        edit(true)
                        setMenu(false)
                      }}
                    >
                      Edit
                    </button>
                  )}
                  {(own || tools.admin) && (
                    <button className="danger" onClick={() => confirm(true)}>
                      Delete
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}
    </article>
  )
}
export function MessageList({
  items,
  tools,
  unreadAfter,
  inThread = false,
}: {
  items: Item[]
  tools: MessageTools
  unreadAfter?: number
  inThread?: boolean
}) {
  let marked = false
  return items.map((message, i) => {
    const before = items[i - 1]
    const newDay = !before || dayOf(before.createdAt) !== dayOf(message.createdAt)
    const firstUnread =
      !marked &&
      unreadAfter !== undefined &&
      message.seq > unreadAfter &&
      !('pending' in message) &&
      message.author.id !== tools.me
    if (firstUnread) marked = true
    const compact =
      !newDay &&
      !firstUnread &&
      !!before &&
      before.author.id === message.author.id &&
      !!before.viaAi === !!message.viaAi &&
      message.createdAt - before.createdAt < 5 * 60_000 &&
      (!message.parentId || inThread)
    return (
      <div key={message.id}>
        {newDay && !inThread && (
          <div className="tc-day" role="separator">
            <span>{dayOf(message.createdAt)}</span>
          </div>
        )}
        {firstUnread && (
          <div className="tc-day tc-new" role="separator">
            <span>New</span>
          </div>
        )}
        <Row message={message} compact={compact} tools={tools} inThread={inThread} />
      </div>
    )
  })
}
