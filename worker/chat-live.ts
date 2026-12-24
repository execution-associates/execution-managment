import type { AuthContext, Env } from './platform'
import { HttpError } from './http'

// Sockets carry no chat content, only a nudge to ask again. They close after an hour so that
// every connection regularly passes sign-in checks again.
export const socketLifetime = 3600_000
export const nudge = '{"changed":true}'

export async function liveRoute(request: Request, env: Env, auth: AuthContext) {
  if (!env.chatConnect) throw new HttpError(404, 'Live updates are not configured.')
  if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket')
    throw new HttpError(426, 'Use a WebSocket connection.')
  // Browsers always send Origin with a WebSocket handshake. Requiring it blocks other sites.
  if (request.headers.get('Origin') !== new URL(request.url).origin)
    throw new HttpError(403, 'Cross-origin requests are unavailable.')
  return env.chatConnect(request, auth.member.id)
}
