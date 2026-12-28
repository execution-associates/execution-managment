import { calendarRoute, serveCalendar } from './calendar-links'
import { teamViews } from './team-views'
import { dashboardDraftRoute } from './dashboard-tools'
import { calendarNativeSyncRoute, syncNativeCalendarAccounts } from './calendar-native-sync'
import { calendarNativeSyncCallback } from './calendar-native-sync-oauth'
import { mailSyncCallback, mailSyncRoute, syncMailAccounts } from './mail-sync'
import { playbooksRoute, dispatchPlaybooks } from './workflow-playbooks'
import { destinationsRoute } from './workflow-destinations'
import { collectionsRoute } from './collections'
import { contactCleanupRoute, pruneContactCleanup } from './contact-cleanup'
import { moduleRoute } from './modules'
import { recordAuditRoute } from './record-audit'
import { undoAssistantCustomization } from './assistant-undo'
import { mcpOAuthPublic, mcpOAuthRoute, pruneMcpOAuth, withMcpChallenge } from './mcp-oauth'
import { zoomCallback, zoomRoute } from './zoom'
import { drafts } from './mail-drafts'
import { recovery, recoveryAdmin } from './recovery'
import { archiveRoute } from './mail-import'
import { importEmail } from './files'
import { routeSettings } from './mail-routes'
import { deviceRoute } from './mail-push'
import { prepareMonthlyDrafts } from './recurring'
import { financeRoute } from './finance'
import { memberMcpRoute } from './member-mcp'
import { contactLists } from './contact-lists'
import { campaigns, dispatchCampaigns } from './campaigns'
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
import { accessLogin, accessLoginEnabled, accessLoginPath } from './access-login'
import { mergeScopedWorkspace, scopeWorkspace, validateWorkspace } from './access'
import {
  authenticate,
  changePassword,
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
import { fileSharing } from './file-sharing'
import { fileLinkPath, fileLinkRoute, serveFileLink } from './file-links'
import { uploadRoute } from './file-uploads'
import { adoptFiles } from './file-adopt'
import { driveRoute } from './drive'
import { HttpError, isWebsiteOrigin, json, readJsonObject, requireSameOrigin } from './http'
import { inboundRoute } from './inbound'
import { receivesSms, twilioInbound, twilioPath } from './sms-inbound'
import { dispatchSocialPosts, handleIntegrations, type IntegrationDependencies } from './integrations'
import { handleMcp } from './mcp'
import { sendMail } from './mail'
import { releaseApi, serveRelease } from './site-releases'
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
  fullSnapshot,
  writeWorkspace,
} from './platform'

function integrationDependencies(env: Env, auth?: AuthContext): IntegrationDependencies {
  const read = async (contacts: string[] = [], deals: string[] = []) => {
    const ws = (await requireWorkspace(env)).workspace
    await addRecords(env, ws, contacts, deals)
    return ws
  }
  return {
    readWorkspace: read,
    readScopedWorkspace: auth
      ? async (contacts = [], deals = []) => {
          const ws = auth.state.workspace
          await addRecords(env, ws, contacts, deals)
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

async function workspaceRoute(request: Request, env: Env, auth: AuthContext) {
  if (request.method === 'GET') return json(await fullSnapshot(env, auth.state, auth.member))
  if (request.method !== 'PUT') throw new HttpError(405, 'Use GET or PUT.')
  const body = await readJsonObject(request, 4_000_000)
  if (typeof body.revision !== 'number' || !Number.isSafeInteger(body.revision) || body.revision < 0) {
    throw new HttpError(400, 'A workspace revision is required.')
  }
  if (body.revision !== auth.state.revision)
    throw new HttpError(409, 'The workspace changed. Refresh and try again.')
  const incoming = validateWorkspace(body.workspace)
  const base = auth.state.workspace
  const linkIds = [
    ...new Set(
      incoming.projects
        .filter(
          (p) =>
            p.dealId &&
            !base.deals.some((d) => d.id === p.dealId) &&
            !base.projects.some((old) => old.id === p.id && old.dealId === p.dealId),
        )
        .map((p) => p.dealId),
    ),
  ]
  if (linkIds.length) {
    const original = scopeWorkspace(
      { ...base, contacts: [...base.contacts], deals: [...base.deals] },
      auth.member,
    )
    await addRecords(env, base, [], linkIds)
    const expanded = scopeWorkspace(base, auth.member)
    if (
      linkIds.some(
        (id) => !expanded.deals.some((d) => d.id === id) && !incoming.deals.some((d) => d.id === id),
      )
    )
      throw new HttpError(400, 'Choose an accessible deal for this project.')
    incoming.deals.push(
      ...expanded.deals.filter(
        (d) =>
          !original.deals.some((old) => old.id === d.id) && !incoming.deals.some((row) => row.id === d.id),
      ),
    )
    incoming.contacts.push(
      ...expanded.contacts.filter(
        (c) =>
          !original.contacts.some((old) => old.id === c.id) &&
          !incoming.contacts.some((row) => row.id === c.id),
      ),
    )
  }
  const merged = mergeScopedWorkspace(auth.state.workspace, incoming, auth.member)
  const { workspace, contactCount = 0, dealCount = 0 } = auth.state
  if (
    (contactCount > workspace.contacts.length || dealCount > workspace.deals.length) &&
    (['contacts', 'deals'] as const).some((k) => {
      const old = new Set<unknown>(workspace[k])
      return merged[k].length !== old.size || merged[k].some((r) => !old.has(r))
    })
  )
    throw new HttpError(409, 'Use the contact or deal editor to change paged records. Refresh to continue.')
  const kept = new Set(merged.events.map((event) => event.id))
  const removed = base.events.filter((event) => !kept.has(event.id)).map((event) => event.id)
  const condition = removed.length
    ? {
        sql: 'NOT EXISTS (SELECT 1 FROM zoom_meetings WHERE event_id IN (SELECT value FROM json_each(?)))',
        params: [JSON.stringify(removed)],
      }
    : undefined
  const next = await writeWorkspace(env, auth.state, merged, {
    condition,
    sessionHash: auth.sessionHash,
    retainSessionFor: auth.member.id,
  })
  if (
    !next &&
    condition &&
    (await env.DB.prepare('SELECT 1 FROM zoom_meetings WHERE event_id IN (SELECT value FROM json_each(?))')
      .bind(...condition.params)
      .first())
  )
    throw new HttpError(409, 'Cancel or unlink the Zoom meeting before removing this event.')
  if (!next) throw new HttpError(409, 'The workspace changed. Refresh and try again.')
  const member = merged.members.find((item) => item.id === auth.member.id && item.active)
  return json(await fullSnapshot(env, next, member ?? auth.member))
}

async function api(request: Request, env: Env, pathname: string, ctx?: ExecutionContext) {
  if (pathname === '/api/mail-sync/callback') return mailSyncCallback(request, env)
  if (/^\/api\/calendar-native-sync\/(google|microsoft)\/callback$/.test(pathname))
    return calendarNativeSyncCallback(request, env)
  if (pathname === '/api/zoom/callback') return zoomCallback(request, env)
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
  const agenda = pathname.match(/^\/api\/calendar-feed\/([a-f0-9]{64})\/([\w-]{43})\.ics$/)
  if (agenda) return serveCalendar(request, env, agenda[1], agenda[2])
  requireSameOrigin(request)
  if (pathname === '/api/website/releases' || pathname.startsWith('/api/website/releases/'))
    return releaseApi(request, env)
  const feed = pathname.match(/^\/api\/report-data\/([a-f0-9-]{36})\.(csv|json)$/)
  if (feed) return serveFeed(request, env, feed[1], feed[2])
  if (pathname === '/api/studio-runner') return studioRunner(request, env)
  if (pathname === '/api/health') {
    if (request.method !== 'GET') throw new HttpError(405, 'Use GET.')
    if (!env.DB || !env.FILES) return json({ ok: false }, 503)
    await env.DB.prepare('SELECT id FROM workspace_state WHERE id = 1').first()
    return json({ ok: true })
  }
  if (pathname === '/api/recovery') return recovery(request, env, ctx)
  if (pathname === '/api/login') {
    if (request.method !== 'POST') throw new HttpError(405, 'Use POST.')
    return login(request, env)
  }
  if (pathname === '/api/login-options') {
    if (request.method !== 'GET') throw new HttpError(405, 'Use GET.')
    return json({ cloudflare: accessLoginEnabled(env) })
  }
  if (pathname === '/api/logout') {
    if (request.method !== 'POST') throw new HttpError(405, 'Use POST.')
    return logout(request, env)
  }

  const auth = await authenticate(request, env)
  if (pathname === '/api/reports/dashboard-draft') return dashboardDraftRoute(request, env, auth)
  if (pathname === '/api/mail-sync') return mailSyncRoute(request, env, auth)
  if (pathname === '/api/calendar-native-sync') return calendarNativeSyncRoute(request, env, auth)
  if (pathname === '/api/workflow-playbooks') return playbooksRoute(request, env, auth)
  if (pathname === '/api/workflow-destinations') return destinationsRoute(request, env, auth)
  if (pathname === '/api/team-views') return teamViews(request, env, auth)
  if (pathname === '/api/collections' || pathname.startsWith('/api/collections/'))
    return collectionsRoute(request, env, auth)
  if (pathname === '/api/contact-cleanup' || pathname.startsWith('/api/contact-cleanup/'))
    return contactCleanupRoute(request, env, auth)
  if (pathname === '/api/modules') return moduleRoute(request, env, auth)
  if (pathname === '/api/record-audit') return recordAuditRoute(request, env, auth)
  if (pathname === '/api/assistant/undo') return undoAssistantCustomization(request, env, auth)
  if (pathname === '/api/mcp-oauth') return mcpOAuthRoute(request, env, auth)
  if (pathname === '/api/calendar-links') return calendarRoute(request, env, auth)
  if (pathname === '/api/zoom') return zoomRoute(request, env, auth)
  if (pathname === '/api/mail/drafts') return drafts(request, env, auth)
  if (pathname === '/api/mail/recovery') return recoveryAdmin(request, env, auth)
  if (pathname.startsWith('/api/finance/')) return financeRoute(request, env, auth)
  if (pathname === '/api/mcp-access') return memberMcpRoute(request, env, auth)
  if (pathname === '/api/password') return changePassword(request, env, auth)
  if (pathname === '/api/updates') return updateRoute(request, env, auth)
  if (pathname === '/api/briefing') return briefingRoute(request, env, auth)
  if (pathname === '/api/reports/feeds') return manageFeeds(request, env, auth)
  if (pathname === '/api/reports/operations') return operationsRoute(request, env, auth)
  if (pathname === '/api/reports') return reportsRoute(request, env, auth)
  if (pathname === '/api/import') return importRoute(request, env, auth)
  if (pathname === '/api/import/source') return importSourceRoute(request, env, auth)
  if (pathname === '/api/contact-lists') return contactLists(request, env, auth)
  if (pathname === '/api/campaigns') return campaigns(request, env, auth)
  const record = pathname.match(/^\/api\/(contacts|deals)(?:\/([\w.-]{1,100}))?$/)
  if (record) return crmRoute(request, env, auth, record[1] === 'contacts' ? 'contacts' : 'deals', record[2])
  if (pathname === '/api/voice') return voiceAdmin(request, env, auth)
  if (pathname === '/api/support') return supportAdmin(request, env, auth)
  if (pathname === '/api/diagnostics' || pathname.startsWith('/api/diagnostics/'))
    return diagnosticsRoute(request, env, auth)
  if (pathname === '/api/website' || pathname.startsWith('/api/website/'))
    return (await handleWebsite(request, env, auth)) ?? json({ error: 'Endpoint not found.' }, 404)
  if (pathname === '/api/assistant' || pathname.startsWith('/api/assistant/'))
    return assistantRoute(request, env, auth)
  if (pathname === '/api/mail/routes' || pathname === '/api/mail/identities')
    return routeSettings(request, env, auth)
  if (pathname === '/api/mail/import/archive' || pathname === '/api/mail/import/archive/check')
    return archiveRoute(request, env, auth)
  if (pathname === '/api/mail/import') return importEmail(request, env, auth)
  if (pathname === '/api/mail/device') return deviceRoute(request, env, auth)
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
  if (pathname === '/api/files/adopt') return adoptFiles(request, env, auth)
  if (pathname === '/api/files/uploads' || pathname.startsWith('/api/files/uploads/'))
    return uploadRoute(request, env, auth)
  if (pathname === '/api/drive') return driveRoute(request, env, auth)
  const sharing = pathname.match(/^\/api\/files\/([\w.-]{1,100})\/sharing$/)
  if (sharing) return fileSharing(request, env, auth, sharing[1])
  const link = pathname.match(/^\/api\/files\/([\w.-]{1,100})\/link$/)
  if (link) return fileLinkRoute(request, env, auth, link[1])
  const replace = pathname.match(/^\/api\/files\/([\w.-]{1,100})\/replace$/)
  if (replace && request.method === 'POST') return replaceFile(request, env, auth, replace[1])
  if (pathname === '/api/files') {
    if (request.method === 'GET') return listFiles(env, auth, request)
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
      pruneMcpOAuth(env),
      pruneContactCleanup(env),
      dispatchPlaybooks(env),
      syncNativeCalendarAccounts(env),
      syncMailAccounts(env),
      prepareMonthlyDrafts(env),
      dispatchCampaigns(env),
      pruneVoice(env),
      dispatchSupport(env),
      dispatchAutomation(env, state.workspace, {
        readWorkspace: async (contactId, dealId) => {
          const ws = (await requireWorkspace(env)).workspace
          await addRecords(env, ws, [contactId], dealId ? [dealId] : [])
          return ws
        },
      }).then(() => undefined),
      dispatchSocialPosts(env, state.workspace, (update) => mutateWorkspace(env, update)),
      pruneSocialMedia(env, state.workspace),
    )
  // Let unrelated jobs finish before reporting the failed tick to the scheduler.
  const completed = await Promise.allSettled(jobs)
  const failures = completed.filter((job) => job.status === 'rejected')
  if (failures.length)
    throw new Error(failures.length + ' scheduled workspace jobs failed. Check migrations and configuration.')
}

export default {
  async fetch(request: Request, env: Env, _context?: ExecutionContext) {
    const { pathname, origin } = new URL(request.url)
    try {
      const publicHost = isWebsiteOrigin(env, origin)
      if (publicHost) {
        const asset = await serveRelease(request, env)
        if (asset) return asset
      }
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
      // Session-free file links on the CRM origin only. Cookies are never read here.
      const fileLink = pathname.match(fileLinkPath)
      if (fileLink) return await serveFileLink(request, env, fileLink[1], !!fileLink[2])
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
      if (pathname === accessLoginPath) return await accessLogin(request, env)
      const oauth = await mcpOAuthPublic(request, env)
      if (oauth) return oauth
      if (pathname === '/mcp') return withMcpChallenge(request, await handleMcp(request, env))
      if (pathname === '/api' || pathname.startsWith('/api/'))
        return await api(request, env, pathname, _context)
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
