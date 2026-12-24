import { WebSocketServer } from 'ws'
import { nudge, socketLifetime } from '../worker/chat-live.ts'

// The VM runs one process per data directory, so its connections live in memory.
export function liveHub() {
  const server = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false })
  const sockets = new Map()
  const sweep = setInterval(() => {
    for (const [socket, state] of sockets) {
      if (Date.now() - state.since > socketLifetime) socket.close(1000, 'Reconnect')
      else if (Date.now() - state.seen > 150_000) socket.terminate()
    }
  }, 30_000)
  sweep.unref()
  return {
    async signal(members) {
      const wanted = members && new Set(members)
      for (const [socket, { member }] of sockets)
        if (socket.readyState === socket.OPEN && (!wanted || wanted.has(member))) socket.send(nudge)
    },
    // authorize runs the normal sign-in checks and resolves to a member ID or an HTTP status.
    async upgrade(req, socket, head, authorize) {
      const fail = () => socket.destroy()
      socket.on('error', fail)
      const result = await authorize().catch(() => ({ status: 500 }))
      if (socket.destroyed) return
      if (!result.member) {
        socket.end(
          'HTTP/1.1 ' + result.status + ' Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n',
        )
        return
      }
      socket.off('error', fail)
      server.handleUpgrade(req, socket, head, (ws) => {
        const state = { member: result.member, since: Date.now(), seen: Date.now() }
        sockets.set(ws, state)
        ws.on('message', (data) => {
          state.seen = Date.now()
          if (String(data) === 'ping') ws.send('pong')
        })
        ws.on('close', () => sockets.delete(ws))
        ws.on('error', () => ws.terminate())
      })
    },
    close() {
      clearInterval(sweep)
      for (const socket of sockets.keys()) socket.terminate()
    },
  }
}
