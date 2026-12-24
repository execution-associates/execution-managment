import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type RefObject,
  type ReactNode,
} from 'react'
import { ArrowDown, ArrowLeft, Bell, BellOff, Hash, Lock, MessagesSquare, Users, X } from 'lucide-react'
import type { Member, PageProps } from '../model'
import { api } from '../ui'
import type { ChatFile, ChatMessage, Conversation as Summary } from '../team-chat'
import Composer, { type Outgoing, type Person } from './Composer'
import { MessageList, type Item, type MessageTools, type Pending } from './Messages'
import { conversationTitle, namesFor, type Names } from './parts'
import { TaskDialog } from './records'
import type { TeamChat } from './useTeamChat'

export interface Meta {
  id: string
  kind: Summary['kind']
  name: string
  topic: string
  joined: boolean
  archived: boolean
}
interface Page {
  conversation: Meta
  messages: ChatMessage[]
  older: boolean
  newer: boolean
}
export interface Shared {
  page: PageProps
  chat: TeamChat
  me: Member
  members: Member[]
  names: Names
  canSave: boolean
  notify: (message: string) => void
}
export function sharedFrom(chat: TeamChat, page: PageProps): Shared {
  const { me, data, notify } = page
  return {
    page,
    chat,
    me,
    members: data.members.filter((m) => m.active),
    names: namesFor([...data.members, ...chat.bots]),
    canSave: me.role === 'admin' || me.access.includes('Files'),
    notify,
  }
}
const canPlan = ({ me, page }: Shared) =>
  (me.role === 'admin' || me.access.includes('Projects')) && page.data.projects.length > 0
export const mentionable = (members: Member[], me: string): Person[] =>
  members.filter((m) => m.active && m.id !== me).map(({ id, name }) => ({ id, name }))

function merge<T extends Item>(list: T[], message: ChatMessage): T[] {
  return list.map((m) => (m.id === message.id ? (message as T) : m))
}
// Keeps unsent messages beside the saved ones. A retry repeats the same ID, so it can never post twice.
function useSending(
  conversationId: string,
  shared: Shared,
  parentId: string | undefined,
  sent: (m: ChatMessage) => void,
) {
  const [pending, setPending] = useState<Pending[]>([])
  const attempt = useCallback(
    async (message: Pending) => {
      setPending((list) =>
        list.map((m) => (m.id === message.id ? { ...m, pending: 'sending', error: undefined } : m)),
      )
      try {
        const result = await api<{ message: ChatMessage }>(
          'chat/conversations/' + conversationId + '/messages',
          {
            id: message.id,
            body: message.body,
            files: message.files.map((f: ChatFile) => f.id),
            ...(parentId ? { parentId, inChannel: message.inChannel } : {}),
          },
        )
        sent(result.message)
        setPending((list) => list.filter((m) => m.id !== message.id))
      } catch (e) {
        setPending((list) =>
          list.map((m) =>
            m.id === message.id ? { ...m, pending: 'failed', error: (e as Error).message } : m,
          ),
        )
      }
    },
    [conversationId, parentId, sent],
  )
  const { me } = shared
  function send({ body, files, inChannel }: Outgoing) {
    const message: Pending = {
      id: crypto.randomUUID(),
      seq: Number.MAX_SAFE_INTEGER,
      conversationId,
      ...(parentId ? { parentId } : {}),
      inChannel: !parentId || inChannel,
      author: { kind: 'member', id: me.id, name: me.name },
      body,
      files,
      createdAt: Date.now(),
      reactions: [],
      pending: 'sending',
    }
    setPending((list) => [...list, message])
    void attempt(message)
  }
  return {
    pending,
    send,
    retry: (m: Pending) => void attempt(m),
    discard: (m: Pending) => setPending((list) => list.filter((x) => x.id !== m.id)),
  }
}
function DropZone({
  children,
  className,
  disabled,
  drop,
}: {
  children: ReactNode
  className: string
  disabled?: boolean
  drop: (files: File[]) => void
}) {
  const [over, setOver] = useState(false)
  const depth = useRef(0)
  const files = (e: DragEvent) => !disabled && e.dataTransfer.types.includes('Files')
  return (
    <section
      className={className + (over ? ' dropping' : '')}
      onDragEnter={(e) => {
        if (!files(e)) return
        depth.current++
        setOver(true)
      }}
      onDragLeave={(e) => {
        if (files(e) && --depth.current <= 0) setOver(false)
      }}
      onDragOver={(e) => {
        if (files(e)) e.preventDefault()
      }}
      onDrop={(e) => {
        depth.current = 0
        setOver(false)
        if (!files(e)) return
        e.preventDefault()
        drop([...e.dataTransfer.files])
      }}
    >
      {children}
      {over && <div className="tc-drop">Drop files to attach them</div>}
    </section>
  )
}

// Images and record cards arrive after their message. Keep the newest one in view as the list grows.
function useStayAtEnd(
  scroller: RefObject<HTMLDivElement | null>,
  pinned: RefObject<boolean>,
  ready: boolean,
) {
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const observer = new ResizeObserver(() => {
      if (pinned.current) el.scrollTop = el.scrollHeight
    })
    observer.observe(el)
    for (const child of el.children) observer.observe(child)
    return () => observer.disconnect()
  }, [ready])
}

export function ConversationView({
  id,
  summary,
  focusId,
  shared,
  openThread,
  openDetails,
  back,
}: {
  id: string
  summary?: Summary
  focusId?: string
  shared: Shared
  openThread: (id: string) => void
  openDetails?: (meta: Meta) => void
  back?: () => void
}) {
  const { chat, me, members, names, notify } = shared
  const [page, setPage] = useState<Page>()
  const [error, setError] = useState('')
  const [planning, plan] = useState<ChatMessage>()
  const [dropped, setDropped] = useState<{ files: File[]; at: number }>()
  const [atEnd, setAtEnd] = useState(true)
  const [unreadAfter, setUnreadAfter] = useState<number>()
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const anchor = useRef<{ height: number; top: number }>(undefined)
  const loading = useRef(false)
  const held = useRef(false)
  const wanted = useRef(focusId)
  const path = 'chat/conversations/' + id

  const load = useCallback(
    async (query = '') => {
      loading.current = true
      try {
        const next = await api<Page>(path + '/messages' + query)
        setError('')
        return next
      } catch (e) {
        setError((e as Error).message)
      } finally {
        loading.current = false
      }
    },
    [path],
  )
  const open = useCallback(
    async (target?: string) => {
      let query = ''
      if (target) {
        try {
          const { root, replies } = await api<{ root: ChatMessage; replies: ChatMessage[] }>(
            'chat/messages/' + target + '/thread',
          )
          const found = [root, ...replies].find((m) => m.id === target)!
          if (!found.inChannel) {
            openThread(root.id)
            wanted.current = root.id
          }
          query = '?around=' + (found.inChannel ? found : root).seq
        } catch {
          notify('That message is unavailable.')
          wanted.current = undefined
        }
      }
      pinned.current = !query
      const next = await load(query)
      if (next) setPage(next)
    },
    [load],
  )
  useEffect(() => {
    setUnreadAfter(summary && summary.unread ? summary.readSeq : undefined)
    void open(focusId)
  }, [])

  const update = useCallback((message: ChatMessage) => {
    setPage((p) => {
      if (!p) return p
      if (p.messages.some((m) => m.id === message.id)) return { ...p, messages: merge(p.messages, message) }
      const last = p.messages.at(-1)
      // While reading history, new messages wait behind "Jump to latest".
      if (!message.inChannel || p.newer || (last && message.seq < last.seq)) return p
      return { ...p, messages: [...p.messages, message] }
    })
  }, [])
  useEffect(
    () =>
      chat.subscribe((changed, reset) => {
        if (reset) void open()
        else for (const m of changed) if (m.conversationId === id) update(m)
      }),
    [chat.subscribe, id, update, open],
  )
  const sending = useSending(id, shared, undefined, update)
  const items: Item[] = useMemo(() => {
    const saved = page?.messages ?? []
    const have = new Set(saved.map((m) => m.id))
    return [...saved, ...sending.pending.filter((m) => !have.has(m.id))]
  }, [page, sending.pending])

  useLayoutEffect(() => {
    const el = scroller.current
    if (!el || !page) return
    if (anchor.current) {
      el.scrollTop = el.scrollHeight - anchor.current.height + anchor.current.top
      anchor.current = undefined
    } else if (wanted.current) {
      const target = document.getElementById('message-' + wanted.current)
      wanted.current = undefined
      if (target) {
        target.scrollIntoView({ block: 'center' })
        target.classList.add('found')
        target.focus({ preventScroll: true })
      }
    } else if (pinned.current) el.scrollTop = el.scrollHeight
  }, [items, page])
  useStayAtEnd(scroller, pinned, !!page)

  async function older() {
    const first = page?.messages[0]
    if (!first || !page?.older || loading.current) return
    const next = await load('?before=' + first.seq)
    const el = scroller.current
    if (!next || !el) return
    anchor.current = { height: el.scrollHeight, top: el.scrollTop }
    setPage((p) => p && { ...p, messages: [...next.messages, ...p.messages], older: next.older })
  }
  async function newer() {
    const last = page?.messages.at(-1)
    if (!last || !page?.newer || loading.current) return
    const next = await load('?after=' + last.seq)
    if (next) {
      pinned.current = false
      setPage((p) => p && { ...p, messages: [...p.messages, ...next.messages], newer: next.newer })
    }
  }
  function scrolled() {
    const el = scroller.current!
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight
    pinned.current = gap < 60 && !page?.newer
    setAtEnd(gap < 60 && !page?.newer)
    if (el.scrollTop < 240) void older()
    if (gap < 240) void newer()
  }

  const lastSeq = page && !page.newer ? (page.messages.at(-1)?.seq ?? 0) : 0
  const unread = summary ? summary.readSeq < lastSeq : false
  useEffect(() => {
    if (!unread || !atEnd || held.current) return
    const mark = () => {
      if (document.visibilityState !== 'visible' || !document.hasFocus()) return
      void api(path, { action: 'read', seq: lastSeq })
        .then(chat.sync)
        .catch(() => {})
    }
    const timer = setTimeout(mark, 400)
    window.addEventListener('focus', mark)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('focus', mark)
    }
  }, [unread, atEnd, lastSeq, path, chat.sync])

  const people = useMemo(
    () => [...mentionable(members, me.id), ...chat.bots.filter((b) => summary?.members.includes(b.id))],
    [members, me.id, chat.bots, summary?.members],
  )
  const tools: MessageTools = {
    me: me.id,
    admin: me.role === 'admin',
    canSave: shared.canSave,
    names,
    people,
    notify,
    update,
    openThread,
    createTask: canPlan(shared) ? plan : undefined,
    markUnread: summary
      ? (m) => {
          held.current = true
          setUnreadAfter(m.seq - 1)
          void api(path, { action: 'read', seq: m.seq - 1, unread: true })
            .then(chat.sync)
            .catch((e: Error) => notify(e.message))
        }
      : undefined,
    retry: sending.retry,
    discard: sending.discard,
  }
  const meta = page?.conversation
  const info = summary ?? meta
  const title = summary ? conversationTitle(summary, me.id, names) : (meta?.name ?? '')
  const Icon = info?.kind === 'private' ? Lock : info?.kind === 'record' ? MessagesSquare : Hash
  async function join() {
    try {
      await api(path, { action: 'join' })
      await chat.sync()
      setPage((p) => p && { ...p, conversation: { ...p.conversation, joined: true } })
    } catch (e) {
      notify((e as Error).message)
    }
  }
  return (
    <DropZone
      className="tc-main"
      disabled={!meta || meta.archived}
      drop={(files) => setDropped({ files, at: Date.now() })}
    >
      <header className="tc-head">
        {back && (
          <button className="icon-btn tc-back" aria-label="Back to conversations" onClick={back}>
            <ArrowLeft size={18} />
          </button>
        )}
        <div>
          <h1>
            {info && info.kind !== 'dm' && <Icon size={17} aria-hidden="true" />}
            {title}
          </h1>
          {info?.topic && <p>{info.topic}</p>}
        </div>
        {summary?.notify === 'none' && <BellOff size={16} aria-label="Muted" />}
        {summary?.notify === 'all' && <Bell size={16} aria-label="Alerts for every message" />}
        {meta && openDetails && (
          <button className="btn small" onClick={() => openDetails(meta)} aria-label="Conversation details">
            <Users size={15} />
            {summary ? summary.members.length : 'Details'}
          </button>
        )}
      </header>
      <div
        className="tc-scroll"
        ref={scroller}
        onScroll={scrolled}
        tabIndex={0}
        aria-label={'Messages in ' + title}
        role="log"
      >
        {!page && !error && <p className="tc-empty">Loading messages…</p>}
        {error && (
          <p className="tc-empty" role="alert">
            {error}{' '}
            <button className="link" onClick={() => void open()}>
              Try again
            </button>
          </p>
        )}
        {page && !page.older && (
          <div className="tc-start">
            <h2>{info?.kind === 'dm' ? title : (info?.kind === 'record' ? '' : '# ') + title}</h2>
            <p>
              {info?.kind === 'dm'
                ? 'Only the people in this conversation can read it.'
                : info?.kind === 'private'
                  ? 'This is the start of a private channel. Only its members can read it.'
                  : info?.kind === 'record'
                    ? 'Anyone who can open this record can read its discussion.'
                    : 'This is the start of the channel. Everyone on the team can read it.'}
            </p>
          </div>
        )}
        <div>
          <MessageList items={items} tools={tools} unreadAfter={unreadAfter} />
        </div>
      </div>
      {!atEnd && (
        <button
          className="btn small tc-latest"
          onClick={() => {
            pinned.current = true
            if (page?.newer) void open()
            else scroller.current?.scrollTo({ top: scroller.current.scrollHeight })
          }}
        >
          <ArrowDown size={14} /> Jump to latest
        </button>
      )}
      {meta?.archived ? (
        <p className="tc-notice">This channel is archived. You can read it, but not post.</p>
      ) : (
        <>
          {meta && !meta.joined && !summary && meta.kind === 'channel' && (
            <p className="tc-notice">
              You are looking at a channel you haven’t joined.{' '}
              <button className="btn small" onClick={() => void join()}>
                Join channel
              </button>
            </p>
          )}
          {meta && (
            <Composer
              conversationId={id}
              draftKey={'crm-chat-draft:' + me.id + ':' + id}
              placeholder={
                'Message ' +
                (info?.kind === 'dm' ? title : info?.kind === 'record' ? 'the team' : '#' + title)
              }
              people={people}
              members={summary?.members ?? []}
              send={(message) => {
                pinned.current = true
                held.current = false
                if (page?.newer) void open()
                sending.send(message)
              }}
              dropped={dropped}
              autoFocus={!focusId}
            />
          )}
        </>
      )}
      {planning && <TaskDialog message={planning} shared={shared} close={() => plan(undefined)} />}
    </DropZone>
  )
}

interface ThreadPage {
  root: ChatMessage
  replies: ChatMessage[]
  following: boolean
  readSeq: number
}
export function ThreadPanel({
  rootId,
  shared,
  title,
  close,
}: {
  rootId: string
  shared: Shared
  title: string
  close: () => void
}) {
  const { chat, me, members, names, notify } = shared
  const [page, setPage] = useState<ThreadPage>()
  const [error, setError] = useState('')
  const [planning, plan] = useState<ChatMessage>()
  const [dropped, setDropped] = useState<{ files: File[]; at: number }>()
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const path = 'chat/messages/' + rootId + '/thread'
  const load = useCallback(async () => {
    try {
      setPage(await api<ThreadPage>(path))
      setError('')
    } catch (e) {
      setError((e as Error).message)
    }
  }, [path])
  useEffect(() => void load(), [load])
  const update = useCallback(
    (message: ChatMessage) =>
      setPage((p) => {
        if (!p) return p
        if (message.id === p.root.id) return { ...p, root: message }
        if (message.parentId !== p.root.id) return p
        return {
          ...p,
          replies: p.replies.some((m) => m.id === message.id)
            ? merge(p.replies, message)
            : [...p.replies, message].sort((a, b) => a.seq - b.seq),
        }
      }),
    [],
  )
  useEffect(
    () =>
      chat.subscribe((changed, reset) => {
        if (reset) void load()
        else changed.forEach(update)
      }),
    [chat.subscribe, load, update],
  )
  const summary = chat.conversations.find((c) => c.id === page?.root.conversationId)
  const sent = useCallback(
    (message: ChatMessage) => {
      update(message)
      setPage((p) => p && { ...p, following: true })
    },
    [update],
  )
  const sending = useSending(page?.root.conversationId ?? '', shared, page?.root.id, sent)
  const items: Item[] = useMemo(() => {
    const saved = page?.replies ?? []
    const have = new Set(saved.map((m) => m.id))
    return [...saved, ...sending.pending.filter((m) => !have.has(m.id))]
  }, [page, sending.pending])
  useLayoutEffect(() => {
    if (pinned.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight
  }, [items])
  useStayAtEnd(scroller, pinned, !!page)
  const lastSeq = page?.replies.at(-1)?.seq ?? 0
  const following = page?.following
  useEffect(() => {
    if (!lastSeq || !following) return
    const mark = () => {
      if (document.visibilityState !== 'visible' || !document.hasFocus()) return
      void api(path, { seq: lastSeq })
        .then(chat.sync)
        .catch(() => {})
    }
    const timer = setTimeout(mark, 400)
    window.addEventListener('focus', mark)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('focus', mark)
    }
  }, [lastSeq, following, path, chat.sync])
  const people = useMemo(
    () => [...mentionable(members, me.id), ...chat.bots.filter((b) => summary?.members.includes(b.id))],
    [members, me.id, chat.bots, summary?.members],
  )
  const tools: MessageTools = {
    me: me.id,
    admin: me.role === 'admin',
    canSave: shared.canSave,
    names,
    people,
    notify,
    update,
    createTask: canPlan(shared) ? plan : undefined,
    retry: sending.retry,
    discard: sending.discard,
  }
  async function follow() {
    if (!page) return
    try {
      await api(path, { following: !page.following })
      setPage((p) => p && { ...p, following: !page.following })
      void chat.sync()
    } catch (e) {
      notify((e as Error).message)
    }
  }
  return (
    <DropZone className="tc-thread" disabled={!page} drop={(files) => setDropped({ files, at: Date.now() })}>
      <header className="tc-head">
        <div>
          <h2>Thread</h2>
          <p>{title}</p>
        </div>
        {page && (
          <button className="btn small" aria-pressed={page.following} onClick={() => void follow()}>
            {page.following ? 'Following' : 'Follow'}
          </button>
        )}
        <button className="icon-btn" aria-label="Close thread" onClick={close}>
          <X size={18} />
        </button>
      </header>
      <div
        className="tc-scroll"
        ref={scroller}
        role="log"
        tabIndex={0}
        aria-label="Thread messages"
        onScroll={(e) => {
          const el = e.currentTarget
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
        }}
      >
        {error && (
          <p className="tc-empty" role="alert">
            {error}
          </p>
        )}
        {page && (
          <>
            <MessageList items={[page.root]} tools={tools} inThread />
            <div className="tc-day" role="separator">
              <span>
                {items.length
                  ? items.length + (items.length === 1 ? ' reply' : ' replies')
                  : 'No replies yet'}
              </span>
            </div>
            <div>
              <MessageList items={items} tools={tools} inThread />
            </div>
          </>
        )}
      </div>
      {page && (
        <Composer
          conversationId={page.root.conversationId}
          draftKey={'crm-chat-draft:' + me.id + ':thread:' + page.root.id}
          placeholder="Reply in thread"
          people={people}
          members={summary?.members ?? []}
          shareLabel={'Also send to ' + (title.startsWith('#') ? 'channel' : 'conversation')}
          send={(message) => {
            pinned.current = true
            sending.send(message)
          }}
          dropped={dropped}
          autoFocus
        />
      )}
      {planning && <TaskDialog message={planning} shared={shared} close={() => plan(undefined)} />}
    </DropZone>
  )
}
