import worker from './index'
import { withCredentials, oauthCallback } from './credentials'
import type { Env } from './platform'
import type { GmailEnv } from './gmail'
import { json } from './http'
import { twilioPath } from './sms-inbound'

type Runtime = Env & GmailEnv & { CREDENTIALS_KEY?: string }
export default {
  async fetch(request: Request, env: Runtime, _ctx: ExecutionContext) {
    const path = new URL(request.url).pathname
    try {
      if (path === '/api/providers/google/callback' && request.method === 'GET')
        return await oauthCallback(request, await withCredentials(env))
      const needsProviders =
        /^\/api\/(?:providers|checkout|stripe|integrations|mail)(?:\/|$)/.test(path) ||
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
