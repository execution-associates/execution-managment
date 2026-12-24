import { connect } from 'cloudflare:sockets'
import runtime from './runtime'
import type { Env } from './platform'
import { ChatHub, hubEnv } from './chat-hub'
export { ChatHub }

type CloudEnv = Env & { CHAT_HUB?: DurableObjectNamespace }

function openMailSocket() {
  return connect({ hostname: 'smtp.gmail.com', port: 465 }, { secureTransport: 'on', allowHalfOpen: false })
}
export default {
  fetch(request: Request, env: CloudEnv, ctx: ExecutionContext) {
    const url = new URL(request.url)
    if (url.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
      if (!['GET', 'HEAD'].includes(request.method)) return new Response('HTTPS required.', { status: 400 })
      url.protocol = 'https:'
      url.port = ''
      return Response.redirect(url.toString(), 308)
    }
    // Deployed Workers reject private-network fetches. Keep local workerd
    // out of the URL reader, including when running local previews.
    const readPublicPage =
      request.cf?.colo &&
      url.protocol === 'https:' &&
      env.ENVIRONMENT !== 'development' &&
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
        ? (source: URL, signal: AbortSignal) =>
            fetch(source.href, { redirect: 'manual', signal, headers: { Accept: 'text/html' } })
        : undefined
    return runtime.fetch(request, { ...env, RUNTIME_HOST: 'Cloudflare', openMailSocket, readPublicPage, ...hubEnv(env.CHAT_HUB) }, ctx)
  },
  scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext) {
    return runtime.scheduled(event, { ...env, openMailSocket }, ctx)
  },
  email: runtime.email,
}
