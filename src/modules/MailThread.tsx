import { useEffect, useState } from 'react'
import { ChevronDown, MessagesSquare } from 'lucide-react'
import type { Message } from '../model'
import { api } from '../ui'
import { threadKey } from '../mail-compose'
import './mail.css'

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function merge(...lists: Message[][]) {
  const byId = new Map<string, Message>()
  for (const list of lists) for (const item of list) byId.set(item.id, item)
  return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}

/**
 * The selected message's conversation: what is already loaded, plus the member's
 * older messages from the server when they are on other pages.
 */
export function useConversation(
  message: Message | undefined,
  loaded: Message[],
  demo: boolean,
  version: unknown,
) {
  const key = message ? threadKey(message) : ''
  const local = loaded.filter((item) => threadKey(item) === key)
  const [fetched, setFetched] = useState<{ id: string; messages: Message[] }>()
  const id = message?.id
  const workflow = id?.startsWith('workflow:')
  useEffect(() => {
    if (demo || !id || workflow) return
    let active = true
    api<{ messages?: Message[] }>('mail?' + new URLSearchParams({ thread: id }))
      .then((result) => {
        if (active && Array.isArray(result.messages)) setFetched({ id, messages: result.messages })
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [demo, id, workflow, version])
  const remote =
    fetched && fetched.id === id ? fetched.messages.filter((item) => threadKey(item) === key) : []
  return message ? merge(remote, local) : []
}

export function MailThread({
  expanded,
  messages,
  current,
  onSelect,
}: {
  expanded?: boolean
  messages: Message[]
  current: string
  onSelect: (id: string) => void
}) {
  if (messages.length < 2) return null
  return (
    <details className="mail-thread" open={expanded}>
      <summary>
        <MessagesSquare size={14} aria-hidden="true" /> Conversation · {messages.length} messages
        <ChevronDown size={15} aria-hidden="true" />
      </summary>
      <ol aria-label="Messages in this conversation">
        {messages.map((item) => {
          const sent = item.direction === 'sent'
          const date = new Date(item.createdAt)
          return (
            <li key={item.id}>
              <button
                type="button"
                className="mail-thread-item"
                aria-current={item.id === current ? 'true' : undefined}
                onClick={() => onSelect(item.id)}
              >
                <span className="mail-thread-meta">
                  <strong className="work-truncate">{sent ? 'You → ' + item.to : item.from}</strong>
                  <time className="work-muted work-micro" dateTime={item.createdAt}>
                    {Number.isNaN(date.getTime()) ? '' : when.format(date)}
                  </time>
                </span>
                <span className="work-truncate work-muted">
                  {!sent && !item.read ? '● ' : ''}
                  {item.body.trim().replace(/\s+/g, ' ') || item.subject || '(No preview)'}
                </span>
              </button>
            </li>
          )
        })}
      </ol>
    </details>
  )
}
