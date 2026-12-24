import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowLeft, Bot, Hash, Lock, MessageSquareText, Plus, Search, WifiOff } from 'lucide-react'
import type { PageProps } from '../model'
import { api, Avatar } from '../ui'
import type { ChatMessage, Conversation, ThreadSummary } from '../team-chat'
import { ConversationView, sharedFrom, ThreadPanel, type Meta, type Shared } from './Conversation'
import { BrowseDialog, CreateDialog, DetailsDialog } from './dialogs'
import { Attachments, Body, conversationTitle, dayOf, namesFor, timeOf } from './parts'
import type { TeamChat } from './useTeamChat'
import { AlertsButton } from './Alerts'
import { BotsDialog } from './Bots'
import { recordIcons } from './context'
import './chat.css'

// #Chat, #Chat/threads, #Chat/search or #Chat/<conversation>[/<message>]
type Route = { view: 'home' | 'threads' | 'search' } | { view: 'conversation'; id: string; focus?: string }
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/
function readRoute(): Route {
  const [, first, second] = location.hash.split('/')
  if (first === 'threads' || first === 'search') return { view: first }
  if (uuid.test(first ?? ''))
    return { view: 'conversation', id: first, ...(uuid.test(second ?? '') ? { focus: second } : {}) }
  return { view: 'home' }
}
const wide = matchMedia('(min-width: 781px)')

function Badge({ c }: { c: Conversation }) {
  const loud = c.kind === 'dm' || c.notify === 'all' ? c.unread : c.mentions
  if (c.notify === 'none' || !loud) return null
  return (
    <span className="unread" aria-label={loud + ' unread'}>
      {loud > 99 ? '99+' : loud}
    </span>
  )
}
function Results({
  messages,
  shared,
  titles,
  go,
}: {
  messages: ChatMessage[]
  shared: Shared
  titles: (id: string) => string
  go: (m: ChatMessage) => void
}) {
  return messages.map((m) => (
    <article className="tc-result" key={m.id}>
      <header>
        <b>{titles(m.conversationId)}</b>
        <small>
          {shared.names(m.author.id, m.author.name)} · {dayOf(m.createdAt)}, {timeOf(m.createdAt)}
        </small>
        <button className="btn small" onClick={() => go(m)}>
          Open
        </button>
      </header>
      <div className="tc-body">
        <Body body={m.body} me={shared.me.id} names={shared.names} />
      </div>
      {m.files.length > 0 && <Attachments files={m.files} canSave={shared.canSave} notify={shared.notify} />}
    </article>
  ))
}
function SearchView({
  shared,
  titles,
  go,
  back,
}: {
  shared: Shared
  titles: (id: string) => string
  go: (m: ChatMessage) => void
  back: () => void
}) {
  const [text, setText] = useState('')
  const [from, setFrom] = useState('')
  const [inside, setInside] = useState('')
  const [found, setFound] = useState<{ messages: ChatMessage[]; more: boolean }>()
  const [error, setError] = useState('')
  const query = new URLSearchParams({
    q: text.trim(),
    ...(from && { from }),
    ...(inside && { in: inside }),
  }).toString()
  const blank = !text.trim() && !from
  useEffect(() => {
    if (blank) {
      setFound(undefined)
      return
    }
    const controller = new AbortController()
    const timer = setTimeout(() => {
      api<{ messages: ChatMessage[]; more: boolean }>(
        'chat/search?' + query,
        undefined,
        'GET',
        controller.signal,
      )
        .then((r) => {
          setFound(r)
          setError('')
        })
        .catch((e: Error) => !controller.signal.aborted && setError(e.message))
    }, 250)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [query, blank])
  async function more() {
    const last = found?.messages.at(-1)
    if (!last) return
    try {
      const next = await api<{ messages: ChatMessage[]; more: boolean }>(
        'chat/search?' + query + '&before=' + last.seq,
      )
      setFound({ messages: [...found!.messages, ...next.messages], more: next.more })
    } catch (e) {
      setError((e as Error).message)
    }
  }
  return (
    <section className="tc-main">
      <header className="tc-head">
        <button className="icon-btn tc-back" aria-label="Back to conversations" onClick={back}>
          <ArrowLeft size={18} />
        </button>
        <div>
          <h1>Search messages</h1>
        </div>
      </header>
      <div className="tc-filters">
        <input
          autoFocus
          type="search"
          aria-label="Search messages"
          placeholder="Words or file names"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <select aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)}>
          <option value="">From anyone</option>
          {shared.members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
        <select aria-label="In" value={inside} onChange={(e) => setInside(e.target.value)}>
          <option value="">Everywhere</option>
          {shared.chat.conversations.map((c) => (
            <option key={c.id} value={c.id}>
              {titles(c.id)}
            </option>
          ))}
        </select>
      </div>
      <div className="tc-scroll">
        {error && (
          <p className="tc-empty" role="alert">
            {error}
          </p>
        )}
        {found && <Results messages={found.messages} shared={shared} titles={titles} go={go} />}
        {found && !found.messages.length && <p className="tc-empty">No messages found.</p>}
        {found?.more && (
          <button className="btn" onClick={() => void more()}>
            Show older results
          </button>
        )}
      </div>
    </section>
  )
}
function ThreadsView({
  shared,
  titles,
  open,
  back,
}: {
  shared: Shared
  titles: (id: string) => string
  open: (root: ChatMessage) => void
  back: () => void
}) {
  const [threads, setThreads] = useState<ThreadSummary[]>()
  const [error, setError] = useState('')
  const load = useCallback(() => {
    api<{ threads: ThreadSummary[] }>('chat/threads')
      .then((r) => {
        setThreads(r.threads)
        setError('')
      })
      .catch((e: Error) => setError(e.message))
  }, [])
  useEffect(load, [load, shared.chat.threadUnread])
  useEffect(() => shared.chat.subscribe(load), [shared.chat.subscribe, load])
  return (
    <section className="tc-main">
      <header className="tc-head">
        <button className="icon-btn tc-back" aria-label="Back to conversations" onClick={back}>
          <ArrowLeft size={18} />
        </button>
        <div>
          <h1>Threads</h1>
          <p>Threads you started, joined, follow or were mentioned in</p>
        </div>
      </header>
      <div className="tc-scroll">
        {error && (
          <p className="tc-empty" role="alert">
            {error}
          </p>
        )}
        {threads?.map(({ root, unread }) => (
          <button className="tc-result tc-thread-row" key={root.id} onClick={() => open(root)}>
            <Avatar name={shared.names(root.author.id, root.author.name)} />
            <span>
              <small>
                {titles(root.conversationId)} · {shared.names(root.author.id, root.author.name)}
              </small>
              <span className="tc-body tc-clip">
                {root.deleted ? (
                  'Message deleted'
                ) : root.body ? (
                  <Body body={root.body} me={shared.me.id} names={shared.names} />
                ) : (
                  root.files.map((f) => f.name).join(', ')
                )}
              </span>
              <small>
                {root.thread?.replies ?? 0} {root.thread?.replies === 1 ? 'reply' : 'replies'}
                {root.thread && ' · last ' + dayOf(root.thread.lastAt) + ', ' + timeOf(root.thread.lastAt)}
              </small>
            </span>
            {unread > 0 && (
              <span className="unread" aria-label={unread + ' unread'}>
                {unread}
              </span>
            )}
          </button>
        ))}
        {threads && !threads.length && <p className="tc-empty">Threads you take part in appear here.</p>}
      </div>
    </section>
  )
}

export default function ChatPage({
  chat,
  openId,
  revision,
  ...page
}: PageProps & { chat: TeamChat; openId?: string; revision: number }) {
  const { data, me } = page
  const behind = chat.revision > revision
  useEffect(() => {
    if (behind) void page.refresh()
  }, [behind, chat.revision])
  const [route, setRoute] = useState<Route>(() => {
    if (openId) history.replaceState(null, '', '#Chat/' + openId)
    return readRoute()
  })
  const [thread, setThread] = useState<{ id: string; conversation: string }>()
  const [dialog, setDialog] = useState<'channel' | 'dm' | 'browse' | 'bots' | Meta>()
  const names = useMemo(() => namesFor(data.members), [data.members])
  const shared: Shared = sharedFrom(chat, page)
  const go = useCallback((path: string) => {
    const hash = '#Chat' + (path && '/' + path)
    if (location.hash !== hash) history.pushState(null, '', hash)
    setRoute(readRoute())
  }, [])
  useEffect(() => {
    const changed = () => {
      setRoute(readRoute())
      setThread(undefined)
    }
    window.addEventListener('popstate', changed)
    window.addEventListener('hashchange', changed)
    return () => {
      window.removeEventListener('popstate', changed)
      window.removeEventListener('hashchange', changed)
    }
  }, [])
  // On a desktop, open somewhere useful. A phone shows the list first.
  const general = chat.conversations.find((c) => c.everyone) ?? chat.conversations[0]
  useEffect(() => {
    if (route.view !== 'home' || !general || !wide.matches) return
    history.replaceState(null, '', '#Chat/' + general.id)
    setRoute(readRoute())
  }, [route, general])

  const titles = useCallback(
    (id: string) => {
      const c = chat.conversations.find((x) => x.id === id)
      return c
        ? (c.kind === 'dm' || c.kind === 'record' ? '' : '#') + conversationTitle(c, me.id, names)
        : 'Channel'
    },
    [chat.conversations, me.id, names],
  )
  const openConversation = (id: string) => {
    setThread(undefined)
    go(id)
  }
  const home = () => {
    setThread(undefined)
    go('')
  }
  const channels = chat.conversations.filter((c) => c.kind === 'channel' || c.kind === 'private')
  const records = chat.conversations.filter((c) => c.kind === 'record').sort((a, b) => b.lastSeq - a.lastSeq)
  const direct = chat.conversations.filter((c) => c.kind === 'dm').sort((a, b) => b.lastSeq - a.lastSeq)
  const current = route.view === 'conversation' ? route.id : undefined
  const summary = chat.conversations.find((c) => c.id === current)
  const mark = (c: Conversation) => {
    const Icon = c.record ? recordIcons[c.record.kind] : Hash
    return <Icon size={15} aria-hidden="true" />
  }
  const row = (c: Conversation) => (
    <button
      key={c.id}
      aria-current={current === c.id ? 'page' : undefined}
      className={(c.unread && c.notify !== 'none' ? 'fresh' : '') + (c.notify === 'none' ? ' muted-row' : '')}
      onClick={() => openConversation(c.id)}
    >
      {c.kind === 'dm' ? (
        <Avatar name={conversationTitle(c, me.id, names)} />
      ) : c.kind === 'private' ? (
        <Lock size={15} aria-label="Private" />
      ) : (
        mark(c)
      )}
      <span>{conversationTitle(c, me.id, names)}</span>
      <Badge c={c} />
    </button>
  )
  return (
    <div className={'tc' + (route.view === 'home' ? ' at-home' : '') + (thread ? ' with-thread' : '')}>
      <aside className="tc-side" aria-label="Conversations">
        <nav>
          <button aria-current={route.view === 'search' ? 'page' : undefined} onClick={() => go('search')}>
            <Search size={15} />
            <span>Search messages</span>
          </button>
          <button
            className={chat.threadUnread ? 'fresh' : ''}
            aria-current={route.view === 'threads' ? 'page' : undefined}
            onClick={() => {
              setThread(undefined)
              go('threads')
            }}
          >
            <MessageSquareText size={15} />
            <span>Threads</span>
            {chat.threadUnread > 0 && (
              <span className="unread" aria-label={chat.threadUnread + ' unread'}>
                {chat.threadUnread > 99 ? '99+' : chat.threadUnread}
              </span>
            )}
          </button>
          <h2>
            Channels
            <button
              className="icon-btn"
              aria-label="Browse or create channels"
              title="Browse or create channels"
              onClick={() => setDialog('browse')}
            >
              <Plus size={16} />
            </button>
          </h2>
          {channels.map(row)}
          <h2>
            Direct messages
            <button
              className="icon-btn"
              aria-label="New direct message"
              title="New direct message"
              onClick={() => setDialog('dm')}
            >
              <Plus size={16} />
            </button>
          </h2>
          {direct.map(row)}
          {!direct.length && <p>Start a private conversation with a teammate.</p>}
          {records.length > 0 && (
            <>
              <h2>Record discussions</h2>
              {records.map(row)}
            </>
          )}
        </nav>
        {(me.role === 'admin' || chat.bots.some((b) => b.ownerId === me.id)) && (
          <button className="tc-alerts" onClick={() => setDialog('bots')}>
            <Bot size={15} /> Manage bots
          </button>
        )}
        <AlertsButton memberId={me.id} />
        {!chat.online && (
          <p className="tc-offline" role="status">
            <WifiOff size={14} /> Offline. Trying to reconnect.
          </p>
        )}
      </aside>
      {route.view === 'conversation' && (
        <ConversationView
          key={route.id + ':' + (route.focus ?? '')}
          id={route.id}
          focusId={route.focus}
          summary={summary}
          shared={shared}
          openThread={(id) => setThread({ id, conversation: route.id })}
          openDetails={setDialog}
          back={home}
        />
      )}
      {route.view === 'search' && (
        <SearchView
          shared={shared}
          titles={titles}
          go={(m) => openConversation(m.conversationId + '/' + m.id)}
          back={home}
        />
      )}
      {route.view === 'threads' && (
        <ThreadsView
          shared={shared}
          titles={titles}
          open={(root) => setThread({ id: root.id, conversation: root.conversationId })}
          back={home}
        />
      )}
      {route.view === 'home' && <section className="tc-main tc-blank">Choose a conversation.</section>}
      {thread && (
        <ThreadPanel
          key={thread.id}
          rootId={thread.id}
          title={titles(thread.conversation)}
          shared={shared}
          close={() => setThread(undefined)}
        />
      )}
      {(dialog === 'channel' || dialog === 'dm') && (
        <CreateDialog
          direct={dialog === 'dm'}
          shared={shared}
          close={() => setDialog(undefined)}
          open={openConversation}
        />
      )}
      {dialog === 'browse' && (
        <BrowseDialog
          close={() => setDialog(undefined)}
          open={openConversation}
          create={() => setDialog('channel')}
        />
      )}
      {dialog === 'bots' && <BotsDialog shared={shared} titles={titles} close={() => setDialog(undefined)} />}
      {typeof dialog === 'object' && (
        <DetailsDialog
          meta={dialog}
          summary={summary}
          shared={shared}
          close={() => setDialog(undefined)}
          left={() => {
            setDialog(undefined)
            home()
          }}
        />
      )}
    </div>
  )
}
