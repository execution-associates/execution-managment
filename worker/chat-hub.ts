import { nudge, socketLifetime } from './chat-live'

// One Durable Object per workspace holds the browser connections. It stores no messages and hibernates
// while idle. A plain class keeps this file free of Cloudflare-only imports.
export class ChatHub {
  constructor(private ctx: DurableObjectState) {
    // Answer keepalives without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
  }
  async fetch(request: Request) {
    if (request.method === 'POST') {
      this.signal(await request.json<string[] | null>())
      return new Response(null, { status: 204 })
    }
    const member = request.headers.get('X-Chat-Member')
    if (!member) return new Response(null, { status: 400 })
    const [client, server] = Object.values(new WebSocketPair())
    this.ctx.acceptWebSocket(server, [member])
    server.serializeAttachment(Date.now())
    return new Response(null, { status: 101, webSocket: client })
  }
  private signal(members: string[] | null) {
    const sockets = members
      ? new Set(members.flatMap((id) => this.ctx.getWebSockets(id)))
      : this.ctx.getWebSockets()
    for (const socket of sockets) {
      try {
        socket.send(nudge)
        if (Date.now() - Number(socket.deserializeAttachment()) > socketLifetime)
          socket.close(1000, 'Reconnect')
      } catch {}
    }
  }
  webSocketMessage() {}
  webSocketClose(socket: WebSocket) {
    try {
      socket.close()
    } catch {}
  }
}
// Installations without the binding keep working. Their browsers check for changes on a timer.
export function hubEnv(hub: DurableObjectNamespace | undefined) {
  if (!hub) return {}
  const stub = () => hub.get(hub.idFromName('workspace'))
  return {
    chatSignal: async (members: string[] | null) => {
      await stub().fetch('https://chat-hub/', { method: 'POST', body: JSON.stringify(members) })
    },
    chatConnect: (_request: Request, member: string) =>
      // Forward the verified member only, never the session cookie.
      stub().fetch('https://chat-hub/', { headers: { Upgrade: 'websocket', 'X-Chat-Member': member } }),
  }
}
