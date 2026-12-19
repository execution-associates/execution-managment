import { supportAdmin, supportCli, dispatchSupport, receiveSupport, publicSupport } from './support'
import { metaWebhook } from './support-channels'
import { incomingVoice, voiceAdmin, pruneVoice } from './voice'
import { mailboxRoute } from './mailbox'
import { mergeScopedWorkspace, scopeWorkspace, validateWorkspace } from './access'
import {
  authenticate,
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
import {
  deleteFile,
  downloadFile,
  listFiles,
  pruneFiles,
  receiveEmail,
  replaceFile,
  uploadFile,
} from './files'
import { driveRoute } from './drive'
import { HttpError, json, readJsonObject, requireSameOrigin } from './http'
import { inboundRoute } from './inbound'
import { receivesSms, twilioInbound, twilioPath } from './sms-inbound'
import { dispatchSocialPosts, handleIntegrations, type IntegrationDependencies } from './integrations'
import { handleMcp } from './mcp'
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
  readWorkspace,
  requireWorkspace,
  snapshot,
  writeWorkspace,
} from './platform'

function integrationDependencies(env: Env, auth?: AuthContext): IntegrationDependencies {
  const read = async () => (await requireWorkspace(env)).workspace
  return {
    readWorkspace: read,
    readScopedWorkspace: auth ? async () => scopeWorkspace(auth.state.workspace, auth.member) : read,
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

async function workspaceRoute(request: Request, env: Env, auth: AuthContext) {
  if (request.method === 'GET') return json(snapshot(auth.state, auth.member))
  if (request.method !== 'PUT') throw new HttpError(405, 'Use GET or PUT.')
  const body = await readJsonObject(request, 1_600_000)
  if (typeof body.revision !== 'number' || !Number.isSafeInteger(body.revision) || body.revision < 0) {
    throw new HttpError(400, 'A workspace revision is required.')
  }
  if (body.revision !== auth.state.revision)
    throw new HttpError(409, 'The workspace changed. Refresh and try again.')
  const incoming = validateWorkspace(body.workspace)
  const merged = mergeScopedWorkspace(auth.state.workspace, incoming, auth.member)
  const next = await writeWorkspace(env, auth.state, merged, {
    sessionHash: auth.sessionHash,
    retainSessionFor: auth.member.id,
  })
  if (!next) throw new HttpError(409, 'The workspace changed. Refresh and try again.')
  const member = merged.members.find((item) => item.id === auth.member.id && item.active)
  return json(snapshot(next, member ?? auth.member))
}

async function api(request: Request, env: Env, pathname: string) {
  const voice = pathname.match(/^\/api\/voice\/(twilio|vonage)\/(answer|turn)$/)
  if (voice)
    return incomingVoice(request, env, voice[1] === 'twilio' ? 'twilio' : 'vonage', voice[2] === 'answer')
  if (pathname === '/api/support/meta')
    return metaWebhook(request, env, (event) => receiveSupport(env, event))
  if (pathname === '/api/support/cli') return supportCli(request, env)
  if (pathname === '/api/inbound') return inboundRoute(request, env)
  if (pathname === twilioPath) return twilioInbound(request, env)
  if (pathname === '/api/stripe/webhook' || pathname === '/api/unsubscribe') {
    return (
      (await handleIntegrations(request, env, integrationDependencies(env))) ??
      json({ error: 'Endpoint not found.' }, 404)
    )
  }
  requireSameOrigin(request)
  if (pathname === '/api/studio-runner') return studioRunner(request, env)
  if (pathname === '/api/health') {
    if (request.method !== 'GET') throw new HttpError(405, 'Use GET.')
    if (!env.DB || !env.FILES) return json({ ok: false }, 503)
    await env.DB.prepare('SELECT id FROM workspace_state WHERE id = 1').first()
    return json({ ok: true })
  }
  if (pathname === '/api/login') {
    if (request.method !== 'POST') throw new HttpError(405, 'Use POST.')
    return login(request, env)
  }
  if (pathname === '/api/logout') {
    if (request.method !== 'POST') throw new HttpError(405, 'Use POST.')
    return logout(request, env)
  }

  const auth = await authenticate(request, env)
  if (pathname === '/api/voice') return voiceAdmin(request, env, auth)
  if (pathname === '/api/support') return supportAdmin(request, env, auth)
  if (pathname === '/api/diagnostics' || pathname.startsWith('/api/diagnostics/'))
    return diagnosticsRoute(request, env, auth)
  if (pathname === '/api/website' || pathname.startsWith('/api/website/'))
    return (await handleWebsite(request, env, auth)) ?? json({ error: 'Endpoint not found.' }, 404)
  if (pathname === '/api/assistant' || pathname.startsWith('/api/assistant/'))
    return assistantRoute(request, env, auth)
  if (pathname === '/api/mail' || pathname === '/api/mail/count') return mailboxRoute(request, env, auth)
  if (pathname === '/api/mail/send') {
    if (request.method !== 'POST') throw new HttpError(405, 'Use POST.')
    return sendMail(request, env, auth)
  }
  if (pathname === '/api/workspace') return workspaceRoute(request, env, auth)
  if (pathname.startsWith('/api/providers/')) return credentialsRoute(request, env, auth)
  if (pathname === '/api/social/media') {
    if (request.method !== 'POST') throw new HttpError(405, 'Use POST.')
    return uploadSocialMedia(request, env, auth)
  }
  const socialMedia = pathname.match(/^\/api\/social\/media\/([A-Za-z0-9_-]{43})$/)
  if (socialMedia) return socialMediaRoute(request, env, auth, socialMedia[1])
  if (pathname === '/api/drive') return driveRoute(request, env, auth)
  const replace = pathname.match(/^\/api\/files\/([\w.-]{1,100})\/replace$/)
  if (replace && request.method === 'POST') return replaceFile(request, env, auth, replace[1])
  if (pathname === '/api/files') {
    if (request.method === 'GET') return listFiles(env, auth)
    if (request.method === 'POST') return uploadFile(request, env, auth)
    throw new HttpError(405, 'Use GET or POST.')
  }
  const file = pathname.match(/^\/api\/files\/([\w.-]{1,100})$/)
  if (file) {
    if (request.method === 'GET' || request.method === 'HEAD')
      return downloadFile(request, env, auth, file[1])
    if (request.method === 'DELETE') return deleteFile(env, auth, file[1], request)
    throw new HttpError(405, 'Use GET, HEAD, or DELETE.')
  }
  if (pathname === '/api/invites') {
    if (request.method === 'GET') return listInvites(env, auth)
    if (request.method === 'POST') return createInvite(request, env, auth)
    throw new HttpError(405, 'Use GET or POST.')
  }
  const invite = pathname.match(/^\/api\/invites\/([\w.-]{1,100})$/)
  if (invite && request.method === 'DELETE') return revokeInvite(invite[1], env, auth)
  const member = pathname.match(/^\/api\/members\/([\w.-]{1,100})\/sessions$/)
  if (member && request.method === 'DELETE') return revokeSessions(member[1], env, auth)
  return (
    (await handleIntegrations(request, env, integrationDependencies(env, auth))) ??
    json({ error: 'Endpoint not found.' }, 404)
  )
}

export async function runScheduled(env: Env) {
  const state = await readWorkspace(env)
  const jobs: Promise<unknown>[] = [pruneAuth(env), pruneFiles(env), pruneStudio(env), pruneDiagnostics(env)]
  if (state)
    jobs.push(
      pruneVoice(env),
      dispatchSupport(env),
      dispatchAutomation(env, state.workspace, {
        readWorkspace: async () => (await requireWorkspace(env)).workspace,
      }).then(() => undefined),
      dispatchSocialPosts(env, state.workspace, (update) => mutateWorkspace(env, update)),
      pruneSocialMedia(env, state.workspace),
    )
  await Promise.all(jobs)
}

export default {
  async fetch(request: Request, env: Env, _context?: ExecutionContext) {
    const { pathname, origin } = new URL(request.url)
    try {
      const publicHost = Boolean(env.WEBSITE_ORIGIN && new URL(env.WEBSITE_ORIGIN).origin === origin)
      if (pathname === '/support' || pathname === '/support/chat') return await publicSupport(request, env)
      // Public, session-free media for scheduled posts (CRM or website origin).
      const socialMedia = pathname.match(hostedSocialMediaPath)
      if (socialMedia) return await servePublicSocialMedia(request, env, socialMedia[1], socialMedia[2])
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
          (await handleWebsite(clean, env, null, publicHost)) ?? new Response('Not found', { status: 404 })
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
      if (pathname === '/mcp') return await handleMcp(request, env)
      if (pathname === '/api' || pathname.startsWith('/api/')) return await api(request, env, pathname)
      return env.ASSETS ? await env.ASSETS.fetch(request) : new Response('Not found', { status: 404 })
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message }, error.status)
      console.error('Worker request failed.', error instanceof Error ? error.name : 'Unknown error')
      return json({ error: 'The request could not be completed.' }, 500)
    }
  },
  email: receiveEmail,
  async scheduled(_event, env) {
    await runScheduled(env)
  },
} satisfies ExportedHandler<Env>
