import { Cause, Effect, Exit } from 'effect'
import { FetchHttpClient, type HttpClient } from 'effect/http'
import type { Browser, Page } from 'playwright-core'
import {
  ListContactsSchema,
  ListTeamSchema,
  InitializeResultSchema,
  ProposalResultSchema,
  SnapshotSchema,
  ToolsListResultSchema,
  WorkspaceContextSchema,
  check,
  checkEqual,
  decode,
  type ContractError,
  type HttpStepError,
  type McpEnvelope,
} from './contracts.ts'
import {
  browserOp,
  browserResource,
  clickButton,
  clickText,
  envelopeOf,
  fillLabel,
  goto,
  mcpPost,
  navigateTo,
  newGuardState,
  pageResource,
  rpcCall,
  rpcErrorOf,
  rpcResult,
  runtimeErrorOf,
  serverResource,
  snapshotOf,
  toolError,
  toolSuccess,
  waitButton,
  waitText,
  type GuardState,
  type RunningServer,
} from './harness.ts'

type Endpoint = Pick<RunningServer, 'url' | 'env'>

const callTool = (
  server: Endpoint,
  token: string | null,
  tool: string,
  args: Record<string, unknown>,
  id = 1,
): Effect.Effect<McpEnvelope, ContractError | HttpStepError, HttpClient.HttpClient> =>
  rpcCall(server.url, token, 'tools/call', { name: tool, arguments: args }, id)

const adminSignIn = Effect.fn('journey.adminSignIn')(function* (server: Endpoint, page: Page) {
  yield* goto(page, server.url)
  yield* waitText(page, 'Welcome back')
  yield* clickButton(page, 'Admin sign in')
  yield* fillLabel(page, 'Admin token', server.env.ADMIN_TOKEN ?? '')
  yield* clickButton(page, 'Sign in')
  yield* waitText(page, 'Use my AI agent')
})

// Authentication, origin, protocol and scope failures for the shared MCP token.
const sharedMcpFailures = Effect.fn('journey.sharedMcpFailures')(function* (server: Endpoint, token: string) {
  const listPayload = { jsonrpc: '2.0', id: 1, method: 'tools/list' }

  const noAuth = yield* mcpPost(server.url, listPayload)
  yield* checkEqual('missing MCP auth status', noAuth.status, 401)
  yield* check(
    'missing MCP auth header',
    (noAuth.wwwAuthenticate ?? '').includes('Bearer'),
    'missing WWW-Authenticate Bearer',
  )
  yield* checkEqual(
    'missing MCP auth body',
    yield* runtimeErrorOf('missing auth', noAuth),
    'MCP authentication is required.',
  )

  const wrongToken = yield* mcpPost(server.url, listPayload, { token: 'x'.repeat(64) })
  yield* checkEqual('wrong MCP token status', wrongToken.status, 401)
  yield* checkEqual(
    'wrong MCP token body',
    yield* runtimeErrorOf('wrong token', wrongToken),
    'MCP authentication is required.',
  )

  const fakePersonal = yield* mcpPost(server.url, listPayload, {
    token: 'exa_mcp_' + 'a'.repeat(43),
  })
  yield* checkEqual('unknown personal token status', fakePersonal.status, 401)
  yield* checkEqual(
    'unknown personal token body',
    yield* runtimeErrorOf('fake personal', fakePersonal),
    'MCP authentication is required.',
  )

  const badOrigin = yield* mcpPost(server.url, listPayload, {
    token,
    origin: 'https://evil.example',
  })
  yield* checkEqual('bad MCP origin status', badOrigin.status, 403)
  const originError = yield* rpcErrorOf('bad origin', yield* envelopeOf('bad origin', badOrigin))
  yield* checkEqual('bad MCP origin code', originError.code, -32000)
  yield* checkEqual('bad MCP origin message', originError.message, 'Origin is unavailable.')

  const badVersion = yield* mcpPost(server.url, listPayload, {
    token,
    protocolVersion: '1999-01-01',
  })
  yield* checkEqual('bad MCP protocol status', badVersion.status, 400)
  const versionError = yield* rpcErrorOf('bad version', yield* envelopeOf('bad version', badVersion))
  yield* checkEqual('bad MCP protocol code', versionError.code, -32600)
  yield* checkEqual('bad MCP protocol message', versionError.message, 'Unsupported MCP protocol version.')

  const unknownMethod = yield* rpcCall(server.url, token, 'tools/frobnicate', {}, 7)
  const methodError = yield* rpcErrorOf('unknown method', unknownMethod)
  yield* checkEqual('unknown MCP method code', methodError.code, -32601)
  yield* checkEqual('unknown MCP method message', methodError.message, 'Method unavailable.')

  const ungrantedTool = yield* callTool(server, token, 'create_contact', { name: 'Blocked' }, 8)
  const scopeError = yield* rpcErrorOf('ungranted shared tool', ungrantedTool)
  yield* checkEqual('ungranted shared tool code', scopeError.code, -32602)
  yield* checkEqual('ungranted shared tool message', scopeError.message, 'Tool unavailable.')
})

const sharedTools = Effect.fn('journey.sharedTools')(function* (server: Endpoint, token: string) {
  const initialize = yield* rpcCall(
    server.url,
    token,
    'initialize',
    {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'e2e-journey', version: '1.0.0' },
    },
    10,
  )
  const settings = yield* rpcResult('initialize', InitializeResultSchema, initialize)
  yield* checkEqual('MCP server name', settings.serverInfo.name, 'execution-managment')

  const listed = yield* rpcResult(
    'tools/list',
    ToolsListResultSchema,
    yield* rpcCall(server.url, token, 'tools/list', {}, 11),
  )
  const names = listed.tools.map((tool) => tool.name)
  for (const expected of ['workspace_context', 'propose_onboarding', 'workspace_schema', 'list_contacts'])
    yield* check(
      `shared tool ${expected} is listed`,
      names.includes(expected),
      `${expected} missing from ${JSON.stringify(names)}`,
    )
  yield* check(
    'shared write tool is scoped out',
    !names.includes('create_contact'),
    'create_contact should require contacts:write',
  )
})

const browserOnboarding = Effect.fn('journey.browserOnboarding')(function* (
  server: Endpoint,
  page: Page,
  token: string,
) {
  yield* clickText(page, 'Use my AI agent')
  yield* waitButton(page, 'Check for proposal')

  const proposed = yield* callTool(
    server,
    token,
    'propose_onboarding',
    { company: 'Test Collective', pipeline: 'Consulting', stages: ['Lead', 'Offer', 'Won'] },
    20,
  )
  const proposal = yield* toolSuccess('propose_onboarding', ProposalResultSchema, proposed)
  yield* checkEqual('proposal status', proposal.status, 'pending_review')
  yield* checkEqual('proposal company', proposal.proposal.company, 'Test Collective')
  yield* checkEqual('proposal stages', proposal.proposal.stages, ['Lead', 'Offer', 'Won'])

  const duplicate = yield* callTool(
    server,
    token,
    'propose_onboarding',
    { company: 'Second Collective', pipeline: 'Other', stages: ['A', 'B'] },
    21,
  )
  yield* checkEqual(
    'duplicate proposal refusal',
    yield* toolError('propose_onboarding duplicate', duplicate),
    'An onboarding proposal is already awaiting review.',
  )

  const invalid = yield* callTool(
    server,
    token,
    'propose_onboarding',
    { company: 'Test Collective', pipeline: 'Consulting', stages: [] },
    22,
  )
  yield* checkEqual(
    'empty stages refusal',
    yield* toolError('propose_onboarding invalid', invalid),
    'Include at least one stage.',
  )

  yield* clickButton(page, 'Check for proposal')
  yield* waitButton(page, 'Review proposal')
  yield* clickButton(page, 'Review proposal')
  yield* fillLabel(page, 'Your name', 'Alex Rivera')
  yield* fillLabel(page, 'Your work email', 'alex@example.org')
  yield* clickButton(page, 'Create workspace')
  yield* browserOp('wait for workspace shell', () =>
    page
      .locator('.welcome')
      .waitFor()
      .then(() => undefined),
  )

  const contextEnvelope = yield* callTool(server, token, 'workspace_context', {}, 23)
  const context = yield* toolSuccess('workspace_context', WorkspaceContextSchema, contextEnvelope)
  yield* checkEqual('setup complete after browser review', context.setupComplete, true)
  yield* checkEqual('company from browser review', context.company, 'Test Collective')
  yield* checkEqual('proposal pending cleared', context.proposalPending, false)
  const consulting = context.pipelines.find((pipeline) => pipeline.name === 'Consulting')
  yield* check(
    'browser onboarding persisted in MCP context',
    consulting !== undefined,
    'Consulting pipeline missing',
  )
  if (consulting)
    yield* checkEqual('pipeline stages from browser review', consulting.stages, ['Lead', 'Offer', 'Won'])
  yield* checkEqual('initial contact total', context.totals.contacts, 0)
  yield* checkEqual('initial deal total', context.totals.deals, 0)
})

const createRecords = Effect.fn('journey.createRecords')(function* (
  server: Endpoint,
  page: Page,
  token: string,
) {
  yield* navigateTo(page, 'Contacts')
  yield* waitButton(page, 'New contact')
  yield* clickButton(page, 'New contact')
  yield* fillLabel(page, 'Full name', 'Jamie Cruz')
  yield* fillLabel(page, 'Company', 'Harbor Studio')
  yield* fillLabel(page, 'Email', 'jamie@example.org')
  yield* fillLabel(page, 'Notes', 'Synthetic journey contact')
  yield* clickButton(page, 'Create contact')
  yield* browserOp('contact row visible', () =>
    page.getByRole('row').filter({ hasText: 'Jamie Cruz' }).waitFor(),
  )

  const listedEnvelope = yield* callTool(server, token, 'list_contacts', { query: 'Jamie' }, 30)
  const listed = yield* toolSuccess('list_contacts', ListContactsSchema, listedEnvelope)
  yield* checkEqual('browser contact visible to MCP', listed.total, 1)
  const jamie = listed.items.find((contact) => contact.name === 'Jamie Cruz')
  yield* check('browser contact fields', jamie !== undefined, 'Jamie Cruz missing from MCP list_contacts')
  if (jamie) {
    yield* checkEqual('contact company', jamie.company, 'Harbor Studio')
    yield* checkEqual('contact email', jamie.email, 'jamie@example.org')
    yield* checkEqual('contact consent off', jamie.emailConsent, false)
  }

  yield* navigateTo(page, 'Pipeline')
  yield* waitButton(page, 'New deal')
  yield* clickButton(page, 'New deal')
  yield* fillLabel(page, 'Deal name', 'Web project')
  yield* fillLabel(page, 'Value (USD)', '16600')
  yield* browserOp('select Jamie Cruz on deal', () =>
    page.getByRole('dialog').locator('select').first().selectOption({ label: 'Jamie Cruz' }),
  )
  yield* clickButton(page, 'Create deal')
  yield* browserOp('deal card visible', () =>
    page.locator('button.deal').filter({ hasText: 'Web project' }).waitFor(),
  )

  const afterEnvelope = yield* callTool(server, token, 'workspace_context', {}, 31)
  const after = yield* toolSuccess('workspace_context after records', WorkspaceContextSchema, afterEnvelope)
  yield* checkEqual('MCP sees browser contact total', after.totals.contacts, 1)
  yield* checkEqual('MCP sees browser deal total', after.totals.deals, 1)
})

const verifyRestart = Effect.fn('journey.verifyRestart')(function* (
  server: Endpoint,
  page: Page,
  token: string,
) {
  yield* goto(page, server.url, 'reload after restart')
  yield* browserOp('wait for shell after restart', () =>
    page
      .locator('.topbar')
      .waitFor()
      .then(() => undefined),
  )
  yield* navigateTo(page, 'Contacts')
  yield* browserOp('contact row visible', () =>
    page.getByRole('row').filter({ hasText: 'Jamie Cruz' }).waitFor(),
  )
  yield* navigateTo(page, 'Pipeline')
  yield* browserOp('deal card visible', () =>
    page.locator('button.deal').filter({ hasText: 'Web project' }).waitFor(),
  )

  const snapshotRaw = yield* snapshotOf(page, server.url)
  const snapshot = yield* decode(SnapshotSchema, 'workspace snapshot after restart', snapshotRaw)
  const contacts = snapshot.workspace.contacts.filter((contact) => contact.name === 'Jamie Cruz')
  yield* checkEqual('persisted contacts after restart', contacts.length, 1)
  const deals = snapshot.workspace.deals.filter((deal) => deal.title === 'Web project')
  yield* checkEqual('persisted deals after restart', deals.length, 1)
  if (deals[0]) {
    yield* checkEqual('persisted deal value after restart', deals[0].value, 16600)
    yield* checkEqual('deal linked to contact', deals[0].contactId, contacts[0]?.id ?? '')
  }
  yield* check(
    'persisted pipeline after restart',
    snapshot.workspace.pipelines.some((pipeline) => pipeline.name === 'Consulting'),
    'Consulting pipeline missing from browser snapshot after restart',
  )

  const contextEnvelope = yield* callTool(server, token, 'workspace_context', {}, 40)
  const context = yield* toolSuccess(
    'workspace_context after restart',
    WorkspaceContextSchema,
    contextEnvelope,
  )
  yield* checkEqual('MCP contact total after restart', context.totals.contacts, 1)
  yield* checkEqual('MCP deal total after restart', context.totals.deals, 1)

  const listedEnvelope = yield* callTool(server, token, 'list_contacts', { query: 'Jamie' }, 41)
  const listed = yield* toolSuccess('list_contacts after restart', ListContactsSchema, listedEnvelope)
  yield* checkEqual('MCP contact persisted after restart', listed.items[0]?.name, 'Jamie Cruz')
})

const personalMcp = Effect.fn('journey.personalMcp')(function* (
  server: Endpoint,
  browser: Browser,
  adminPage: Page,
  guard: GuardState,
) {
  const passphrase = 'synthetic-access-check'
  yield* navigateTo(adminPage, 'Team')
  yield* waitButton(adminPage, 'Add member')
  yield* clickButton(adminPage, 'Add member')
  const addDialog = adminPage.getByRole('dialog', { name: 'Add team member' })
  yield* browserOp('wait add member dialog', () => addDialog.waitFor())
  yield* browserOp('fill member name', () => addDialog.getByLabel('Full name').fill('Demo trainer'))
  yield* browserOp('fill member email', () =>
    addDialog.getByLabel('Email', { exact: true }).fill('trainer@example.org'),
  )
  yield* browserOp('create invite', () =>
    addDialog.getByRole('button', { name: 'Add member and create invite', exact: true }).click(),
  )
  const inviteDialog = adminPage.getByRole('dialog', { name: 'Invitation created' })
  yield* browserOp('wait invite dialog', () => inviteDialog.waitFor())
  const inviteLink = yield* browserOp('read invite link', () =>
    inviteDialog.getByLabel('Invite link').inputValue(),
  )
  yield* check(
    'invite link is local and carries a token',
    inviteLink.startsWith(server.url + '/#invite=') && /[A-Za-z0-9_-]{43}$/.test(inviteLink),
    'Invitation link must stay on the isolated server.',
  )
  yield* browserOp('close invite dialog', () =>
    inviteDialog.getByRole('button', { name: 'Done', exact: true }).click(),
  )

  const memberPage = yield* pageResource(browser, server.url, guard)
  yield* goto(memberPage, inviteLink, 'open member invitation')
  yield* browserOp('wait invite passphrase', () => memberPage.getByLabel('Passphrase').waitFor())
  yield* fillLabel(memberPage, 'Passphrase', passphrase)
  yield* clickButton(memberPage, 'Accept invitation')
  yield* browserOp('wait member workspace', () =>
    memberPage
      .locator('.welcome')
      .waitFor()
      .then(() => undefined),
  )

  const crossMemberStatus = yield* browserOp('member denied other MCP access', async () =>
    (await memberPage.request.get(server.url + '/api/mcp-access?member=administrator')).status(),
  )
  yield* checkEqual('member cannot manage another member MCP', crossMemberStatus, 403)
  const providersStatus = yield* browserOp('member denied provider status', async () =>
    (await memberPage.request.get(server.url + '/api/providers/status')).status(),
  )
  yield* checkEqual('member cannot read provider status', providersStatus, 403)

  yield* clickButton(adminPage, 'MCP access')
  const accessDialog = adminPage.getByRole('dialog', { name: 'MCP access' })
  yield* browserOp('wait MCP access dialog', () => accessDialog.waitFor())
  const memberOption = accessDialog.locator('option').filter({ hasText: 'Demo trainer' })
  yield* browserOp('wait member option', () => memberOption.waitFor({ state: 'attached' }))
  const memberId = yield* browserOp('read member option', () => memberOption.getAttribute('value'))
  yield* check('member option id', memberId !== null && memberId.length > 0, 'member option missing id')
  yield* browserOp('select team member', () =>
    accessDialog
      .locator('select')
      .first()
      .selectOption(memberId ?? ''),
  )
  const teamRead = accessDialog.getByRole('checkbox', { name: /Active teammate names/ })
  yield* browserOp('wait permission checkbox', () => teamRead.waitFor())
  yield* browserOp('grant team read', () => teamRead.check())
  yield* browserOp('save permissions', () =>
    accessDialog.getByRole('button', { name: 'Save permissions', exact: true }).click(),
  )
  yield* browserOp('wait granted permission', () => accessDialog.getByText(/1 permissions/).waitFor())

  yield* browserOp('open member profile', () =>
    memberPage.getByRole('button', { name: /Profile and appearance/ }).click(),
  )
  yield* clickButton(memberPage, 'Personal MCP')
  const personalDialog = memberPage.getByRole('dialog', { name: 'Personal MCP' })
  yield* browserOp('wait personal MCP dialog', () => personalDialog.waitFor())
  const createKey = personalDialog.getByRole('button', { name: 'Create personal key', exact: true })
  yield* browserOp('wait create key', () => createKey.waitFor())
  yield* browserOp('create personal key', () => createKey.click())
  const tokenInput = personalDialog.getByLabel('Personal bearer token')
  yield* browserOp('wait personal key', () => tokenInput.waitFor())
  const personalToken = yield* browserOp('read personal key', () => tokenInput.inputValue())
  yield* check(
    'personal key shape',
    /^exa_mcp_[\w-]{43}$/.test(personalToken),
    `unexpected personal key shape (${personalToken.length} chars)`,
  )

  const personalTools = yield* rpcResult(
    'personal tools/list',
    ToolsListResultSchema,
    yield* rpcCall(server.url, personalToken, 'tools/list', {}, 50),
  )
  yield* checkEqual(
    'personal key lists only granted tools',
    personalTools.tools.map((tool) => tool.name),
    ['list_team'],
  )
  const teamEnvelope = yield* callTool(server, personalToken, 'list_team', {}, 51)
  const team = yield* toolSuccess('personal list_team', ListTeamSchema, teamEnvelope)
  yield* check(
    'personal list_team includes new member',
    team.some((member) => member.name === 'Demo trainer'),
    'Demo trainer missing from personal list_team',
  )

  const blockedEnvelope = yield* callTool(server, personalToken, 'create_contact', { name: 'Blocked' }, 52)
  const blockedError = yield* rpcErrorOf('personal ungranted tool', blockedEnvelope)
  yield* checkEqual('personal ungranted tool code', blockedError.code, -32602)
  yield* checkEqual('personal ungranted tool message', blockedError.message, 'Tool unavailable.')

  const extraEnvelope = yield* callTool(server, personalToken, 'list_team', { unexpected: true }, 53)
  const extraError = yield* rpcErrorOf('personal unexpected argument', extraEnvelope)
  yield* checkEqual('personal unexpected argument code', extraError.code, -32602)
  yield* checkEqual('personal unexpected argument message', extraError.message, 'Unexpected tool argument.')

  // Issuing the member key changes the access version, so reopen the admin dialog
  // before revoking, exactly as a person would after the member connects.
  yield* browserOp('close MCP access dialog', () =>
    accessDialog.getByRole('button', { name: 'Close', exact: true }).click(),
  )
  yield* clickButton(adminPage, 'MCP access')
  const freshAccessDialog = adminPage.getByRole('dialog', { name: 'MCP access' })
  yield* browserOp('wait fresh MCP access dialog', () => freshAccessDialog.waitFor())
  const freshOption = freshAccessDialog.locator('option').filter({ hasText: 'Demo trainer' })
  yield* browserOp('wait fresh member option', () => freshOption.waitFor({ state: 'attached' }))
  const freshMemberId = yield* browserOp('read fresh member option', () => freshOption.getAttribute('value'))
  yield* browserOp('select team member again', () =>
    freshAccessDialog
      .locator('select')
      .first()
      .selectOption(freshMemberId ?? ''),
  )
  yield* browserOp('wait active key status', () =>
    freshAccessDialog.getByText('Active key', { exact: true }).waitFor(),
  )
  yield* browserOp('clear permissions', () =>
    freshAccessDialog.getByRole('button', { name: 'Clear all', exact: true }).click(),
  )
  yield* browserOp('save cleared permissions', () =>
    freshAccessDialog.getByRole('button', { name: 'Save permissions', exact: true }).click(),
  )
  yield* browserOp('wait cleared permissions', () => freshAccessDialog.getByText(/0 permissions/).waitFor())

  const revoked = yield* mcpPost(
    server.url,
    { jsonrpc: '2.0', id: 54, method: 'tools/list' },
    { token: personalToken },
  )
  yield* checkEqual('revoked personal key status', revoked.status, 401)
  yield* check(
    'revoked personal key auth header',
    (revoked.wwwAuthenticate ?? '').includes('Bearer'),
    'missing WWW-Authenticate',
  )
  yield* checkEqual(
    'revoked personal key body',
    yield* runtimeErrorOf('revoked personal key', revoked),
    'MCP authentication is required.',
  )
})

const assertClean = (guard: GuardState) =>
  Effect.gen(function* () {
    yield* check('browser page errors', guard.pageErrors.length === 0, guard.pageErrors.join(' | '))
    yield* check(
      'no outbound browser requests',
      guard.blocked.length === 0,
      `blocked external requests: ${guard.blocked.join(', ')}`,
    )
  })

interface CloudStage extends Endpoint {
  restart: () => Promise<void>
  verify: (request: Page['request']) => Promise<void>
}

const journey = (cloud?: CloudStage) =>
  Effect.gen(function* () {
    const server = cloud ?? (yield* serverResource({ env: { MCP_SCOPES: 'contacts:read' } }))
    const browser = yield* browserResource
    const guard = newGuardState()
    const page = yield* pageResource(
      browser,
      server.url,
      guard,
      cloud ? { width: 390, height: 844 } : undefined,
    )
    const token = server.env.MCP_TOKEN ?? ''

    yield* adminSignIn(server, page)
    if (cloud) yield* browserOp('switch to desktop', () => page.setViewportSize({ width: 1440, height: 920 }))
    yield* sharedMcpFailures(server, token)
    yield* sharedTools(server, token)
    yield* browserOnboarding(server, page, token)
    yield* createRecords(server, page, token)
    if ('verify' in server) yield* browserOp('restart local Alchemy stage', server.restart)
    else yield* server.restart()
    yield* verifyRestart(server, page, token)
    yield* personalMcp(server, browser, page, guard)
    if (cloud) yield* browserOp('verify cloud bindings and events', () => cloud.verify(page.request))
    yield* assertClean(guard)
  }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer))

export const runCloudJourney = (server: CloudStage) => Effect.runPromise(journey(server))

if (import.meta.main) {
  const exit = await Effect.runPromiseExit(journey())
  if (Exit.isFailure(exit)) {
    console.error(Cause.pretty(exit.cause))
    process.exitCode = 1
  } else {
    console.log(
      'Passed shared MCP onboarding and records, restart persistence, and personal MCP grant and revocation.',
    )
  }
}
