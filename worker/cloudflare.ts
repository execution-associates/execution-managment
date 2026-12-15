import { connect } from 'cloudflare:sockets'
import runtime from './runtime'
import type { Env } from './platform'

function openMailSocket() {
  return connect({ hostname: 'smtp.gmail.com', port: 465 }, { secureTransport: 'on', allowHalfOpen: false })
}
export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url)
    if (url.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
      if (!['GET', 'HEAD'].includes(request.method)) return new Response('HTTPS required.', { status: 400 })
      url.protocol = 'https:'
      url.port = ''
      return Response.redirect(url.toString(), 308)
    }
    return runtime.fetch(request, { ...env, openMailSocket }, ctx)
  },
  scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext) {
    return runtime.scheduled(event, { ...env, openMailSocket }, ctx)
  },
  email: runtime.email,
}
