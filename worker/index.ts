import { Effect, Exit, Layer, Scope } from 'effect'
import { FindMyWay, HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { Bindings, Session, attempt, guard, query, run, type RequestError } from './effects'
import { workspaceRoute } from './workspace'
import { prepareMonthlyDraftsEffect } from './recurring'
import { financeEffect } from './finance'
import { memberMcpEffect } from './member-mcp'
import { crmRoute } from './crm'
import { updateRoute } from './update-check'
import { importRoute } from './import'
import { briefingRoute } from './briefing'
import { manageFeeds, serveFeed } from './report-feeds'
import { operationsRoute } from './operations'
import { reportsRoute } from './reports'
import { importSourceRoute } from './import-sources'
import { addRecords } from './records'
import { supportAdmin, supportCli, dispatchSupport, receiveSupport, publicSupport } from './support'
import { metaWebhook } from './support-channels'
import { incomingVoice, voiceAdmin, pruneVoice } from './voice'
import { mailboxRoute } from './mailbox'
import { scopeWorkspace } from './access'
import { AuthProviders } from '../src/protocol'
import { accessConfig } from './cloudflare-access'
import {
  authenticate,
  changePassword,
  cloudflareLogin,
  createInvite,
  listInvites,
  login,
  logout,
  pruneAuth,
  revokeInvite,
  revokeSessions,
} from './auth'
import { dispatchAutomation } from './automation'
import { credentialsRoute } from './credentials'
import { deleteFile, downloadFile, pruneFiles, receiveEmail, replaceFile, uploadFile } from './files'
import { listFiles } from './file-catalog'
import { uploadRoute } from './file-uploads'
import { adoptFiles } from './file-adopt'
import { driveRoute } from './drive'
import { HttpError, json, reply, requireSameOrigin } from './http'
import { inboundRoute } from './inbound'
import { receivesSms, twilioInbound, twilioPath } from './sms-inbound'
import { dispatchSocialPosts, handleIntegrations, type IntegrationDependencies } from './integrations'
import { handleMcpEffect } from './mcp'
import { sendMail } from './mail'
import { handleWebsite } from './site'
import { assistantRoute } from './assistant'
import { studioRunner } from './studio-client'
import { pruneStudio } from './paired'
import { diagnosticsRoute, pruneDiagnostics } from './diagnostics'
import { catalog, agentBrief } from '../src/module-catalog'
import { getProviderStatus } from './providers'
import { pruneSocialMedia, servePublicSocialMedia, socialMediaRoute, uploadSocialMedia } from './social-media'
import { hostedSocialMediaPath } from '../src/social'
import {
  type AuthContext,
  type Env,
  integrationAccess,
  mutateWorkspace,
  loadWorkspace,
  requireWorkspace,
} from './platform'

function integrationDependencies(env: Env, auth?: AuthContext): IntegrationDependencies {
  const read = async (contacts: string[] = [], deals: string[] = []) => {
    const ws = (await requireWorkspace(env)).workspace
    await run(addRecords(env, ws, contacts, deals))
    return ws
  }
  return {
    readWorkspace: read,
    readScopedWorkspace: auth
      ? async (contacts = [], deals = []) => {
          const ws = auth.state.workspace
          await run(addRecords(env, ws, contacts, deals))
          return scopeWorkspace(ws, auth.member)
        }
      : read,
    updateWorkspace: (update) => mutateWorkspace(env, update),
    canAccess: integrationAccess(auth?.member),
    isAdmin: auth?.member.role === 'admin',
    inboxSmsReceiving: Boolean(auth && receivesSms(env, auth.member)),
    inboxSending: Boolean(
      auth &&
      integrationAccess(auth.member)('Inbox') &&
      env.INBOX_SEND_DOMAIN &&
      auth.member.email.toLowerCase().endsWith('@' + env.INBOX_SEND_DOMAIN.toLowerCase()) &&
      getProviderStatus({ ...env, EMAIL_FROM: auth.member.email }).cloudflare,
    ),
  }
}

// Keep the Web response untouched: multipart bodies, byte ranges, cookies and SSE
// must not be parsed and re-encoded by the routing layer.
type Action = Effect.Effect<Response, RequestError, Bindings | Session>
type MemberRoute = (request: Request, env: Env, auth: AuthContext) => Action
const notFound = () => json({ error: 'Endpoint not found.' }, 404)
const signedIn = (route: MemberRoute) =>
  Effect.gen(function* () {
    const incoming = yield* HttpServerRequest.HttpServerRequest
    const request = yield* HttpServerRequest.toWeb(incoming)
    const env = yield* Bindings
    const auth = yield* authenticate(request, env)
    const result = yield* Effect.provideService(route(request, env, auth), Session, auth)
    return HttpServerResponse.raw(result)
  })

// Dynamic ids use the same restricted alphabet and length as stored records.
const byId: MemberRoute = (request, env, auth) =>
  Effect.gen(function* () {
    const { pathname } = new URL(request.url)
    const record = pathname.match(/^\/api\/(contacts|deals)(?:\/([\w.-]{1,100}))?$/)
    if (record)
      return yield* crmRoute(request, env, auth, record[1] === 'contacts' ? 'contacts' : 'deals', record[2])
    const media = pathname.match(/^\/api\/social\/media\/([A-Za-z0-9_-]{43})$/)
    if (media) return yield* socialMediaRoute(request, env, auth, media[1])
    const replace = pathname.match(/^\/api\/files\/([\w.-]{1,100})\/replace$/)
    if (replace && request.method === 'POST') return yield* replaceFile(request, env, auth, replace[1])
    const file = pathname.match(/^\/api\/files\/([\w.-]{1,100})$/)
    if (file) {
      if (request.method === 'GET' || request.method === 'HEAD')
        return yield* downloadFile(request, env, auth, file[1])
      if (request.method === 'DELETE') return yield* deleteFile(env, auth, file[1], request)
      return yield* new HttpError(405, 'Use GET, HEAD, or DELETE.')
    }
    const invite = pathname.match(/^\/api\/invites\/([\w.-]{1,100})$/)
    if (invite && request.method === 'DELETE') return yield* revokeInvite(invite[1], env, auth)
    const member = pathname.match(/^\/api\/members\/([\w.-]{1,100})\/sessions$/)
    if (member && request.method === 'DELETE') return yield* revokeSessions(member[1], env, auth)
    return (yield* handleIntegrations(request, env, integrationDependencies(env, auth))) ?? notFound()
  })
const post =
  (route: MemberRoute): MemberRoute =>
  (request, env, auth) =>
    request.method === 'POST' ? route(request, env, auth) : Effect.fail(new HttpError(405, 'Use POST.'))
const website: MemberRoute = (request, env, auth) =>
  handleWebsite(request, env, auth).pipe(Effect.map((r) => r ?? notFound()))
const member = (path: HttpRouter.PathInput, route: MemberRoute) => HttpRouter.add('*', path, signedIn(route))
const routes = Layer.mergeAll(
  member('/api/finance/*', financeEffect),
  member('/api/mcp-access', memberMcpEffect),
  member('/api/password', changePassword),
  member('/api/updates', updateRoute),
  member('/api/briefing', briefingRoute),
  member('/api/reports/feeds', manageFeeds),
  member('/api/reports/operations', operationsRoute),
  member('/api/reports', reportsRoute),
  member('/api/import', importRoute),
  member('/api/import/source', importSourceRoute),
  member('/api/voice', voiceAdmin),
  member('/api/support', supportAdmin),
  member('/api/diagnostics', diagnosticsRoute),
  member('/api/diagnostics/*', diagnosticsRoute),
  member('/api/website', website),
  member('/api/website/*', website),
  member('/api/assistant', assistantRoute),
  member('/api/assistant/*', assistantRoute),
  member('/api/mail', mailboxRoute),
  member('/api/mail/count', mailboxRoute),
  member('/api/mail/send', post(sendMail)),
  member('/api/workspace', workspaceRoute),
  member('/api/providers/*', credentialsRoute),
  member('/api/social/media', post(uploadSocialMedia)),
  member('/api/drive', driveRoute),
  member('/api/files/adopt', adoptFiles),
  member('/api/files/uploads', uploadRoute),
  member('/api/files/uploads/*', uploadRoute),
  member('/api/files', (request, env, auth) =>
    request.method === 'GET' ? listFiles(env, auth, request) : postOrRead(request, uploadFile, env, auth),
  ),
  member('/api/invites', (request, env, auth) =>
    request.method === 'GET' ? listInvites(env, auth) : postOrRead(request, createInvite, env, auth),
  ),
  member('*', byId),
)
function postOrRead(request: Request, route: MemberRoute, env: Env, auth: AuthContext) {
  return request.method === 'POST'
    ? route(request, env, auth)
    : Effect.fail(new HttpError(405, 'Use GET or POST.'))
}
// Only the immutable routing table is shared. Each invocation supplies fresh services.
const dispatch = Effect.runSync(
  HttpRouter.toHttpEffect(routes).pipe(
    Effect.provideService(HttpRouter.RouterConfig, FindMyWay.strictConfig),
    Effect.provideService(Scope.Scope, Effect.runSync(Scope.make())),
  ),
)

const api = Effect.fn('CRM.api')(function* (request: Request, env: Env, pathname: string) {
  const voice = pathname.match(/^\/api\/voice\/(twilio|vonage)\/(answer|turn)$/)
  if (voice)
    return yield* incomingVoice(
      request,
      env,
      voice[1] === 'twilio' ? 'twilio' : 'vonage',
      voice[2] === 'answer',
    )
  if (pathname === '/api/support/meta')
    return yield* metaWebhook(request, env, (event) => run(receiveSupport(env, event)))
  if (pathname === '/api/support/cli') return yield* supportCli(request, env)
  if (pathname === '/api/inbound') return yield* inboundRoute(request, env)
  if (pathname === twilioPath) return yield* twilioInbound(request, env)
  if (pathname === '/api/stripe/webhook' || pathname === '/api/unsubscribe')
    return (yield* handleIntegrations(request, env, integrationDependencies(env))) ?? notFound()
  yield* guard(() => requireSameOrigin(request))
  const feed = pathname.match(/^\/api\/report-data\/([a-f0-9-]{36})\.(csv|json)$/)
  if (feed) return yield* serveFeed(request, env, feed[1], feed[2])
  if (pathname === '/api/studio-runner') return yield* studioRunner(request, env)
  if (pathname === '/api/health') {
    if (request.method !== 'GET') return yield* new HttpError(405, 'Use GET.')
    if (!env.DB || !env.FILES) return json({ ok: false }, 503)
    yield* query(() => env.DB.prepare('SELECT id FROM workspace_state WHERE id = 1').first())
    return json({ ok: true })
  }
  if (pathname === '/api/auth/providers') {
    if (request.method !== 'GET') return yield* new HttpError(405, 'Use GET.')
    return yield* reply(AuthProviders, {
      cloudflare: !!env.sessions && accessConfig(env)?.origin === new URL(request.url).origin,
    })
  }
  if (pathname === '/api/auth/cloudflare') {
    if (request.method !== 'POST') return yield* new HttpError(405, 'Use POST.')
    return yield* cloudflareLogin(request, env)
  }
  if (pathname === '/api/auth/get-session') {
    if (request.method !== 'GET') return yield* new HttpError(405, 'Use GET.')
    const {
      member: { id, email, name, role },
    } = yield* authenticate(request, env)
    return json({ user: { id, email, name, role } })
  }
  if (pathname.startsWith('/api/auth/')) return notFound()
  if (pathname === '/api/login' || pathname === '/api/logout') {
    if (request.method !== 'POST') return yield* new HttpError(405, 'Use POST.')
    return yield* pathname === '/api/login' ? login(request, env) : logout(request, env)
  }
  const response = yield* dispatch.pipe(
    Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(request)),
  )
  if (response.body._tag === 'Raw' && response.body.body instanceof Response) return response.body.body
  return HttpServerResponse.toWeb(response)
})

export const scheduled = Effect.gen(function* () {
  const env = yield* Bindings
  const state = yield* loadWorkspace()
  const jobs: Effect.Effect<unknown, RequestError, Bindings>[] = [
    pruneAuth(env),
    pruneFiles(env),
    pruneStudio(env),
    pruneDiagnostics(env),
  ]
  if (state)
    jobs.push(
      prepareMonthlyDraftsEffect(),
      pruneVoice(env),
      dispatchSupport(env),
      dispatchAutomation(env, state.workspace, {
        readWorkspace: async (contactId, dealId) => {
          const ws = (await requireWorkspace(env)).workspace
          await run(addRecords(env, ws, [contactId], dealId ? [dealId] : []))
          return ws
        },
      }),
      dispatchSocialPosts(env, state.workspace, (update) => mutateWorkspace(env, update)),
      pruneSocialMedia(env, state.workspace),
    )
  // A failed provider must not interrupt cleanup or leave a sibling's send claim stranded.
  const results = yield* Effect.forEach(jobs, (job) => Effect.exit(job), { concurrency: 'unbounded' })
  for (const result of results) if (Exit.isFailure(result)) return yield* Effect.failCause(result.cause)
})

export const serve = Effect.fn('CRM.serve')(
  function* (request: Request) {
    const env = yield* Bindings
    const { pathname, origin } = new URL(request.url)
    const publicHost = Boolean(env.WEBSITE_ORIGIN && new URL(env.WEBSITE_ORIGIN).origin === origin)
    if (pathname === '/support' || pathname === '/support/chat') return yield* publicSupport(request, env)
    // Public, session-free media for scheduled posts (CRM or website origin).
    const socialMedia = pathname.match(hostedSocialMediaPath)
    if (socialMedia) return yield* servePublicSocialMedia(request, env, socialMedia[1], socialMedia[2])
    if (
      publicHost ||
      pathname === '/site' ||
      pathname.startsWith('/site/') ||
      pathname.startsWith('/landing/')
    ) {
      const clean = new Request(request)
      clean.headers.delete('cookie')
      clean.headers.delete('authorization')
      return (
        (yield* handleWebsite(clean, env, null, publicHost)) ?? new Response('Not found', { status: 404 })
      )
    }
    if (pathname.startsWith('/agent/modules/')) {
      const entry = catalog.find((item) => pathname === '/agent/modules/' + item.id)
      if (!entry || !['GET', 'HEAD'].includes(request.method))
        return new Response('Not found', { status: 404 })
      return new Response(request.method === 'HEAD' ? null : agentBrief(entry), {
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
        },
      })
    }
    if (pathname === '/mcp') return yield* handleMcpEffect(request)
    if (pathname === '/api' || pathname.startsWith('/api/')) return yield* api(request, env, pathname)
    return env.ASSETS
      ? yield* attempt(() => env.ASSETS!.fetch(request))
      : new Response('Not found', { status: 404 })
  },
  Effect.scoped,
  Effect.catchTag('HttpError', (error) => Effect.succeed(json({ error: error.message }, error.status))),
  Effect.catchTag('DatabaseError', () =>
    Effect.sync(() => {
      console.error('CRM database unavailable.')
      return json({ error: 'Database temporarily unavailable.' }, 503, { 'Retry-After': '1' })
    }),
  ),
  Effect.catchCause(() =>
    Effect.sync(() => {
      console.error('Worker request failed.')
      return json({ error: 'The request could not be completed.' }, 500)
    }),
  ),
)

export default {
  fetch(request: Request, env: Env, _context?: ExecutionContext) {
    return run(Effect.provideService(serve(request), Bindings, env))
  },
  email(message: ForwardableEmailMessage, env: Env) {
    return run(receiveEmail(message, env))
  },
  scheduled(_event: ScheduledController, env: Env) {
    return run(Effect.provideService(scheduled, Bindings, env))
  },
} satisfies ExportedHandler<Env>
