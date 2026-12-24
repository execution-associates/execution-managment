import { readdirSync, readFileSync } from 'node:fs'
import ts from 'typescript'
import { expect, it } from 'vitest'
import { personalTools } from '../src/mcp-policy'
import gaps from './mcp-gaps.json'

// The rule is in AGENTS.md: whatever a person can do in the web interface, an agent can do through MCP.
// Lower this as gaps close. It must never rise.
const knownGaps = 229

// List an action here only when its tools cover everything a person can do with it.
const covered = {
  '/api/signatures': ['list_signature_requests', 'prepare_signature_request'],
  '/api/signatures/': ['get_signature_request', 'read_signature_document'],
  'signatures.ts POST': ['prepare_signature_request', 'save_signature_draft'],
  'signatures.ts save': ['save_signature_draft'],
  'signatures.ts send': ['send_signature_request'],
  'signatures.ts remind': ['remind_signer'],
  'signatures.ts cancel': ['cancel_signature_request'],
  'signatures.ts discard': ['discard_signature_draft'],
  'signatures.ts verify': ['check_signature_copies'],
  '/api/finance/summary': ['finance_summary'],
}
// Called by other servers, visitors or machines, or used to sign in, which a personal key replaces.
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
    '/api/diagnostics/event',
    '/api/zoom/callback',
    '/api/providers/google/callback',
    '/api/calendar-feed/',
    '/api/website/releases',
    '/api/website/releases/',
  ],
  patterns: /^\/\^\\\/api\\\/(voice\\\/|calendar-feed|report-data)/,
  files: [
    'diagnostics-receiver.ts',
    'inbound.ts',
    'mcp.ts',
    'recovery.ts',
    'runtime.ts',
    'sign.ts',
    'site-releases.ts',
    'sms-inbound.ts',
    'voice-twilio.ts',
    'voice-vonage.ts',
  ],
}

function parse(file) {
  return ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
}
function webActions() {
  const found = new Set()
  for (const file of readdirSync('worker').filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
    if (outside.files.includes(file)) continue
    const visit = (node) => {
      if (ts.isStringLiteralLike(node) && /^\/api\/./.test(node.text)) {
        if (!outside.routes.includes(node.text)) found.add(node.text)
      } else if (ts.isRegularExpressionLiteral(node) && node.text.startsWith('/^\\/api')) {
        if (!outside.patterns.test(node.text)) found.add(node.text)
      } else if (
        ts.isBinaryExpression(node) &&
        /^[!=]==$/.test(node.operatorToken.getText()) &&
        ts.isStringLiteral(node.right)
      ) {
        const name = ts.isTypeOfExpression(node.left) ? '' : node.left.getText()
        if (/(^|\.)action$/.test(name)) found.add(`${file} ${node.right.text}`)
        if (/(^|\.)method$/.test(name) && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(node.right.text))
          found.add(`${file} ${node.right.text}`)
      } else if (
        ts.isCaseClause(node) &&
        ts.isStringLiteral(node.expression) &&
        /(^|\.)action$/.test(node.parent.parent.expression.getText())
      )
        found.add(`${file} ${node.expression.text}`)
      ts.forEachChild(node, visit)
    }
    visit(parse('worker/' + file))
  }
  // Most screens save whole collections through /api/workspace.
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText() === 'collections')
      for (const item of node.initializer.properties) found.add('workspace ' + item.name.getText())
    ts.forEachChild(node, visit)
  }
  visit(parse('worker/access.ts'))
  return found
}

it('gives agents a tool for every action in the web interface', () => {
  const actions = webActions()
  expect(actions.size).toBeGreaterThan(100)
  const missing = [...actions].filter((a) => !Object.hasOwn(covered, a) && !gaps.includes(a))
  expect(missing, 'Add an MCP tool for these. See AGENTS.md').toEqual([])
  const listed = [...Object.keys(covered), ...gaps]
  expect(
    listed.filter((a) => !actions.has(a)),
    'These no longer exist. Remove them',
  ).toEqual([])
  expect(
    listed.filter((a, i) => listed.indexOf(a) !== i),
    'Covered actions are not gaps',
  ).toEqual([])
})
it('names only real tools and never adds a gap', () => {
  for (const tools of Object.values(covered)) {
    expect(tools.length).toBeGreaterThan(0)
    for (const tool of tools) expect(personalTools).toContain(tool)
  }
  expect(gaps.length, 'Close gaps with tools. Never add one').toBe(knownGaps)
})
