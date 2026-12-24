import { readdirSync, readFileSync } from 'node:fs'
import ts from 'typescript'
import { expect, it } from 'vitest'
import { agentActions, recordFields, workspaceSettings } from './agent-actions'

// The rule is in AGENTS.md: whatever a person can do in the web interface, an agent can do through MCP.
// worker/oauth.test.mjs then calls every listed action through /mcp.

// Called by other servers, visitors or machines, or used to sign in, which OAuth replaces.
const outside = {
  routes: [
    '/api/health',
    '/api/inbound',
    '/api/login',
    '/api/logout',
    '/api/recovery',
    '/api/sign',
    '/api/stripe/webhook',
    '/api/studio-runner',
    '/api/support/cli',
    '/api/support/meta',
    '/api/twilio/inbound',
    '/api/unsubscribe',
    '/api/voice/',
    '/api/diagnostics/event',
    '/api/zoom/callback',
    '/api/providers/google/callback',
    '/api/calendar-feed/',
    '/api/website/releases',
    '/api/website/releases/',
  ],
  patterns: /^\/\^\\\/api\\\/(voice\\\/|calendar-feed|report-data)/,
  files: [
    'agent-actions.ts',
    'agent-tools.ts',
    'diagnostics-receiver.ts',
    'inbound.ts',
    'mcp.ts',
    'runtime.ts',
    'sign.ts',
    'site-releases.ts',
    'sms-inbound.ts',
    'voice-twilio.ts',
    'voice-vonage.ts',
  ],
  // Found in handlers that also serve people.
  actions: [
    'finance.ts none', // A role, not an action.
    'recovery.ts request', // Signing in.
    'recovery.ts use',
    'site-github.ts PUT', // Sent to GitHub.
    'studio-client.ts connect', // Sent by the paired CLI itself.
    'studio-client.ts next',
    'studio-client.ts reply',
    'support.ts next',
    'support.ts complete',
    'support-channels.ts POST', // Sent by Meta.
  ],
}
// Which routes each handler file serves.
const handlers = {
  'agent-permissions.ts': ['/api/assistant/apply'],
  'assistant.ts': ['/api/assistant'],
  'auth.ts': ['/api/password'],
  'calendar-links.ts': ['/api/calendar-links'],
  'campaigns.ts': ['/api/campaigns'],
  'contact-lists.ts': ['/api/contact-lists'],
  'credentials.ts': ['/api/providers/configure'],
  'crm.ts': ['/api/contacts', '/api/deals'],
  'diagnostics.ts': ['/api/diagnostics'],
  'drive.ts': ['/api/drive'],
  'file-adopt.ts': ['/api/files/adopt'],
  'file-recovery.ts': ['/api/drive'],
  'file-sharing.ts': ['/api/files/{id}/sharing'],
  'file-uploads.ts': ['/api/files/uploads'],
  'files.ts': ['/api/files'],
  'finance.ts': ['/api/finance'],
  'import-sources.ts': ['/api/import/source'],
  'import.ts': ['/api/import'],
  'index.ts': ['/api'],
  'integrations.ts': ['/api/checkout', '/api/automation'],
  'invoices.ts': ['/api/finance/invoices'],
  'ledger.ts': ['/api/finance/ledger'],
  'mail-drafts.ts': ['/api/mail/drafts'],
  'mail-import.ts': ['/api/mail/import'],
  'mail-push.ts': ['/api/mail/device'],
  'mail-routes.ts': ['/api/mail/routes'],
  'mail.ts': ['/api/mail/send'],
  'mailbox.ts': ['/api/mail'],
  'member-mcp.ts': ['/api/mcp-access'],
  'oauth.ts': ['/api/oauth'],
  'operations.ts': ['/api/reports/operations'],
  'paired.ts': ['/api/assistant/live', '/api/assistant/pair'],
  'recovery.ts': ['/api/mail/recovery'],
  'recurring.ts': ['/api/finance/invoices/recurring'],
  'report-feeds.ts': ['/api/reports/feeds'],
  'reports.ts': ['/api/reports'],
  'signatures.ts': ['/api/signatures'],
  'site-github.ts': ['/api/website/github'],
  'site.ts': ['/api/website'],
  'social-media.ts': ['/api/social/media'],
  'spending.ts': ['/api/finance/spending'],
  'studio-client.ts': ['/api/assistant/client'],
  'support.ts': ['/api/support'],
  'update-check.ts': ['/api/updates'],
  'voice.ts': ['/api/voice'],
  'zoom.ts': ['/api/zoom'],
}

const parse = (file) => ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)

function webInterface() {
  const routes = new Set()
  const actions = new Set()
  for (const file of readdirSync('worker').filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
    if (outside.files.includes(file)) continue
    const visit = (node) => {
      if (ts.isStringLiteralLike(node) && /^\/api\/./.test(node.text)) {
        if (!outside.routes.includes(node.text)) routes.add(node.text)
      } else if (ts.isRegularExpressionLiteral(node) && node.text.startsWith('/^\\/api')) {
        if (!outside.patterns.test(node.text)) routes.add(node.text)
      } else if (
        ts.isBinaryExpression(node) &&
        /^[!=]==$/.test(node.operatorToken.getText()) &&
        ts.isStringLiteral(node.right)
      ) {
        const name = ts.isTypeOfExpression(node.left) ? '' : node.left.getText()
        if (/(^|\.)action$/.test(name)) actions.add(`${file} ${node.right.text}`)
        if (/(^|\.)method$/.test(name) && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(node.right.text))
          actions.add(`${file} ${node.right.text}`)
      } else if (
        ts.isCaseClause(node) &&
        ts.isStringLiteral(node.expression) &&
        /(^|\.)action$/.test(node.parent.parent.expression.getText())
      )
        actions.add(`${file} ${node.expression.text}`)
      else if (
        // ['a', 'b'].includes(input.action)
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'includes' &&
        ts.isArrayLiteralExpression(node.expression.expression) &&
        /(^|\.)action\)?$/.test(node.arguments[0]?.getText() ?? '')
      )
        for (const item of node.expression.expression.elements)
          if (ts.isStringLiteral(item)) actions.add(`${file} ${item.text}`)
      ts.forEachChild(node, visit)
    }
    visit(parse('worker/' + file))
  }
  return { routes, actions }
}
const samples = (path) =>
  [crypto.randomUUID(), 'x'.repeat(43)].map((id) => path.replace('{id}', id).replace('{part}', '1'))

it('gives agents every route and action in the web interface', () => {
  const { routes, actions } = webInterface()
  expect(routes.size).toBeGreaterThan(60)
  expect(actions.size).toBeGreaterThan(100)
  const missingRoutes = [...routes].filter((route) => {
    const pattern = route.startsWith('/^') && new RegExp(route.slice(1, -1))
    return !agentActions.some(({ path }) =>
      pattern
        ? samples(path).some((p) => pattern.test(p))
        : path === route || (route.endsWith('/') && path.startsWith(route)),
    )
  })
  expect(missingRoutes, 'Add these routes to worker/agent-actions.ts. See AGENTS.md').toEqual([])

  const missing = [...actions].filter((key) => {
    if (outside.actions.includes(key)) return false
    const [file, value] = key.split(' ')
    const mine = agentActions.filter(({ path }) =>
      handlers[file]?.some((base) => path === base || path.startsWith(base + '/')),
    )
    return !mine.some((a) => (/^[A-Z]+$/.test(value) ? a.method === value : a.actions?.includes(value)))
  })
  expect(missing, 'Add these actions to worker/agent-actions.ts. See AGENTS.md').toEqual([])
  expect(
    outside.actions.filter((key) => !actions.has(key)),
    'These exceptions no longer exist. Remove them',
  ).toEqual([])
})

it('describes every record field and workspace setting', () => {
  const shapes = {}
  const settings = []
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText() === 'collections')
      for (const item of node.initializer.properties)
        shapes[item.name.getText()] = item.initializer.arguments[0].properties.map((p) => p.name.getText())
    if (ts.isVariableDeclaration(node) && node.name.getText() === 'workspaceShape')
      for (const item of node.initializer.arguments[0].properties)
        if (ts.isPropertyAssignment(item)) settings.push(item.name.getText())
    ts.forEachChild(node, visit)
  }
  visit(parse('worker/access.ts'))
  const sorted = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, [...v].sort()]))
  expect(sorted(shapes)).toEqual(
    sorted(Object.fromEntries(Object.entries(recordFields).map(([k, v]) => [k, Object.keys(v)]))),
  )
  expect(settings.sort()).toEqual(Object.keys(workspaceSettings).sort())
})

it('names each action once', () => {
  const names = agentActions.map((a) => a.name)
  expect(new Set(names).size).toBe(names.length)
})
