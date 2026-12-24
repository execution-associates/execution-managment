import worker from './index'
import { serveRelease } from './site-releases'
import { withCredentials, oauthCallback } from './credentials'
import type { Env } from './platform'
import type { GmailEnv } from './gmail'
import { json } from './http'
import { twilioPath } from './sms-inbound'

type Runtime = Env & GmailEnv & { CREDENTIALS_KEY?: string }
export default {
  async fetch(request: Request, env: Runtime, _ctx: ExecutionContext) {
    const { pathname: path, origin } = new URL(request.url)
    try {
      // Separate public requests before credentials, OAuth, static assets or MCP.
      if (env.WEBSITE_PREVIEW_ORIGIN) {
        const preview = new URL(env.WEBSITE_PREVIEW_ORIGIN)
        if (
          !env.WEBSITE_ORIGIN ||
          !env.PUBLIC_URL ||
          preview.protocol !== 'https:' ||
          preview.href !== preview.origin + '/' ||
          new URL(env.PUBLIC_URL).origin === preview.origin ||
          new URL(env.WEBSITE_ORIGIN).origin === preview.origin
        )
          return json({ error: 'Use a separate HTTPS preview hostname.' }, 503)
        if (origin === preview.origin) {
          const miss = new Response('Not found', {
            status: 404,
            headers: { 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store' },
          })
          return (await serveRelease(request, env, true)) ?? miss
        }
      }
      if (env.WEBSITE_ORIGIN) {
        const website = new URL(env.WEBSITE_ORIGIN)
        if (
          !env.PUBLIC_URL ||
          website.protocol !== 'https:' ||
          new URL(env.PUBLIC_URL).protocol !== 'https:' ||
          website.origin === new URL(env.PUBLIC_URL).origin
        )
          return json({ error: 'Use separate HTTPS website and CRM origins.' }, 503)
        if (origin === website.origin) return await worker.fetch(request, env)
        if (origin !== new URL(env.PUBLIC_URL).origin) return new Response('Unknown host', { status: 421 })
      }
      if (path === '/api/providers/google/callback' && request.method === 'GET')
        return await oauthCallback(request, await withCredentials(env))
      const needsProviders =
        path === '/mcp' ||
        /^\/api\/(?:providers|checkout|stripe|integrations|mail|assistant|support|voice|campaigns|signatures|sign|calendar-sync)(?:\/|$)/.test(
          path,
        ) ||
        (path === twilioPath && env.TWILIO_AUTH_TOKEN && env.TWILIO_INBOX_EMAIL)
      const runtime = needsProviders ? await withCredentials(env) : env
      return await worker.fetch(request, runtime)
    } catch {
      return json(
        { error: 'Cannot load the workspace. Check the deployment, migrations and credential key.' },
        500,
      )
    }
  },
  async scheduled(event: ScheduledController, env: Runtime, ctx: ExecutionContext) {
    return (worker as ExportedHandler<Env>).scheduled!(event, await withCredentials(env), ctx)
  },
  async email(message: ForwardableEmailMessage, env: Runtime, ctx: ExecutionContext) {
    return (worker as ExportedHandler<Env>).email!(message, env, ctx)
  },
}
