import { Effect } from 'effect'
import { scheduled, serve } from './index'
import { sessions } from './better-auth'
import { Bindings, run } from './effects'
import { receiveEmail } from './files'
import { withCredentials, oauthCallback } from './credentials'
import type { Env } from './platform'
import type { GmailEnv } from './gmail'
import { json } from './http'
import { twilioPath } from './sms-inbound'

type Runtime = Env & GmailEnv & { CREDENTIALS_KEY?: string }

const fetchRequest = Effect.fn('CRM.fetch')(
  function* (request: Request, env: Runtime) {
    const { pathname: path, origin } = new URL(request.url)
    // Separate public requests before credentials, OAuth, static assets or MCP.
    if (env.WEBSITE_ORIGIN) {
      const website = new URL(env.WEBSITE_ORIGIN)
      if (
        !env.PUBLIC_URL ||
        website.protocol !== 'https:' ||
        new URL(env.PUBLIC_URL).protocol !== 'https:' ||
        website.origin === new URL(env.PUBLIC_URL).origin
      )
        return json({ error: 'Use separate HTTPS website and CRM origins.' }, 503)
      if (origin === website.origin) return yield* Effect.provideService(serve(request), Bindings, env)
      if (origin !== new URL(env.PUBLIC_URL).origin) return new Response('Unknown host', { status: 421 })
    }
    if (path === '/api/providers/google/callback' && request.method === 'GET')
      return yield* oauthCallback(request, yield* withCredentials(env))
    const needsProviders =
      path === '/mcp' ||
      /^\/api\/(?:providers|checkout|stripe|integrations|mail|assistant|support|voice)(?:\/|$)/.test(path) ||
      (path === twilioPath && env.TWILIO_AUTH_TOKEN && env.TWILIO_INBOX_EMAIL)
    const runtime = needsProviders ? yield* withCredentials(env) : env
    const signIn =
      runtime.BETTER_AUTH_SECRET && path.startsWith('/api/') ? sessions(runtime, request) : undefined
    return yield* Effect.provideService(
      serve(request),
      Bindings,
      signIn ? { ...runtime, sessions: signIn } : runtime,
    )
  },
  Effect.catchCause(() =>
    Effect.succeed(
      json({ error: 'Cannot load the workspace. Check the deployment, migrations and credential key.' }, 500),
    ),
  ),
)

export default {
  fetch(request: Request, env: Runtime, _ctx: ExecutionContext) {
    return run(fetchRequest(request, env))
  },
  scheduled(_event: ScheduledController, env: Runtime, _ctx: ExecutionContext) {
    return run(
      Effect.flatMap(withCredentials(env), (runtime) => Effect.provideService(scheduled, Bindings, runtime)),
    )
  },
  email(message: ForwardableEmailMessage, env: Runtime, _ctx: ExecutionContext) {
    return run(receiveEmail(message, env))
  },
} satisfies ExportedHandler<Runtime>
