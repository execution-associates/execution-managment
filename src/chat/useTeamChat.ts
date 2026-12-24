import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../ui'
import type { ChatSync } from '../team-chat'
import { renewAlerts } from './Alerts'
import { forgetCards } from './context'

type Listener = (changed: ChatSync['changed'], reset: boolean) => void
const empty: Pick<ChatSync, 'conversations' | 'threadUnread' | 'revision' | 'bots'> = {
  bots: [],
  conversations: [],
  threadUnread: 0,
  revision: 0,
}

// Lives in the app shell so the unread badge works on every page.
// The socket only says "something changed". Content always comes from the permission-checked sync route.
export function useTeamChat(memberId: string | undefined, onPage: boolean) {
  const [loaded, setLoaded] = useState<{ id: string; enabled: boolean }>()
  const [state, setState] = useState(empty)
  const [online, setOnline] = useState(true)
  const listeners = useRef(new Set<Listener>())
  const cursor = useRef<number | null>(null)
  const run = useRef<{ busy: boolean; again: boolean }>({ busy: false, again: false })
  const live = useRef(false)
  const enabled = !!memberId && loaded?.id === memberId && loaded.enabled

  useEffect(() => {
    if (!memberId) return
    let current = true
    void api<{ enabled: boolean }>('chat/settings')
      .then((r) => current && setLoaded({ id: memberId, enabled: r.enabled }))
      .catch(() => current && setLoaded({ id: memberId, enabled: false }))
    return () => {
      current = false
    }
  }, [memberId])

  const sync = useCallback(async () => {
    const lock = run.current
    if (lock.busy) {
      lock.again = true
      return
    }
    lock.busy = true
    try {
      do {
        lock.again = false
        const since = cursor.current
        const next = await api<ChatSync>('chat/sync' + (since === null ? '' : '?since=' + since))
        cursor.current = next.cursor
        setState((old) => {
          const { conversations, threadUnread, revision, bots } = next
          const value = { conversations, threadUnread, revision, bots }
          return JSON.stringify(old) === JSON.stringify(value) ? old : value
        })
        setOnline(true)
        if (next.reset || next.changed.length)
          for (const listener of listeners.current) listener(next.changed, next.reset)
      } while (lock.again)
    } catch {
      setOnline(false)
    } finally {
      lock.busy = false
    }
  }, [])

  useEffect(() => {
    cursor.current = null
    setState(empty)
    forgetCards()
    if (!enabled || !memberId) return
    renewAlerts(memberId)
    let closed = false
    let socket: WebSocket | undefined
    let retry: ReturnType<typeof setTimeout>
    let failures = 0
    let answered = true
    function connect() {
      if (closed) return
      const ws = new WebSocket(location.origin.replace(/^http/, 'ws') + '/api/chat/live')
      socket = ws
      ws.onopen = () => {
        live.current = true
        answered = true
        failures = 0
        void sync()
      }
      ws.onmessage = (event) => {
        if (event.data === 'pong') answered = true
        else void sync()
      }
      ws.onclose = () => {
        if (socket !== ws) return
        live.current = false
        retry = setTimeout(connect, Math.min(60_000, 1000 * 2 ** failures++) * (0.7 + Math.random() * 0.6))
      }
    }
    const beat = setInterval(() => {
      if (socket?.readyState !== WebSocket.OPEN) return
      // A sleeping laptop or lost network can leave a dead socket that still looks open.
      if (!answered) {
        socket.close()
        socket.onclose?.(new CloseEvent('close'))
        return
      }
      answered = false
      socket.send('ping')
    }, 45_000)
    const wake = () => {
      if (document.visibilityState !== 'visible') return
      void sync()
      if (!live.current && socket?.readyState !== WebSocket.CONNECTING) {
        clearTimeout(retry)
        failures = 0
        connect()
      }
    }
    void sync()
    connect()
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('online', wake)
    return () => {
      closed = true
      live.current = false
      clearTimeout(retry)
      clearInterval(beat)
      const old = socket
      socket = undefined
      old?.close()
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('online', wake)
    }
  }, [enabled, memberId, sync])

  useEffect(() => {
    if (!enabled) return
    let ticks = 0
    const step = onPage ? 5000 : 30_000
    const timer = setInterval(() => {
      ticks++
      // With a live connection this is only a safety net, once a minute.
      if (!live.current || (ticks * step) % 60_000 === 0) void sync()
    }, step)
    return () => clearInterval(timer)
  }, [enabled, onPage, sync])

  const subscribe = useCallback((listener: Listener) => {
    listeners.current.add(listener)
    return () => void listeners.current.delete(listener)
  }, [])
  const setEnabled = useCallback(
    async (value: boolean) => {
      const result = await api<{ enabled: boolean }>('chat/settings', { enabled: value })
      if (memberId) setLoaded({ id: memberId, enabled: result.enabled })
    },
    [memberId],
  )
  // Muted channels never count. Direct messages always do, unless muted.
  const badge = useMemo(
    () =>
      state.threadUnread +
      state.conversations.reduce(
        (sum, c) =>
          sum + (c.notify === 'none' ? 0 : c.kind === 'dm' || c.notify === 'all' ? c.unread : c.mentions),
        0,
      ),
    [state],
  )
  useEffect(() => {
    const title = document.title.replace(/^\(\d+\) /, '')
    document.title = badge ? '(' + badge + ') ' + title : title
  }, [badge])
  return { ready: loaded?.id === memberId, enabled, online, badge, sync, subscribe, setEnabled, ...state }
}
export type TeamChat = ReturnType<typeof useTeamChat>
