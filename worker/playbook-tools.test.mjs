import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { roleTools } from '../src/mcp-policy'
import { testDatabase } from './mail-fixture'
import { runPersonalTool } from './personal-tools'

const tools = ['playbook_schema', 'preview_playbook', 'draft_playbook']
const playbook = {
  name: 'Fixture playbook',
  trigger: 'deal.created',
  stageId: 'fixture-stage',
  dailyLimit: 5,
  steps: [
    { id: 'wait', kind: 'wait', minutes: 10 },
    {
      id: 'review',
      kind: 'ai',
      provider: 'openrouter',
      question: 'Is this ready?',
      labels: ['Ready', 'Later'],
      fields: ['contact.email', 'deal.title', 'deal.stage'],
      confirm: true,
    },
    { id: 'hook', kind: 'webhook', destinationId: 'fixture-destination', fields: ['contact.id'], confirm: true },
  ],
}
let db
let env
beforeEach(() => {
  db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE member_mcp (member_id TEXT, version TEXT, token_hash TEXT);
    INSERT INTO member_mcp VALUES ('fixture-admin', 'v1', 'fixture-hash');
    CREATE TABLE workspace_state (id INTEGER PRIMARY KEY, revision INTEGER);
    INSERT INTO workspace_state VALUES (1, 12);
  `)
  db.exec(readFileSync(new URL('../migrations/0047_workflow_playbooks.sql', import.meta.url), 'utf8'))
  env = { DB: testDatabase(db) }
})
afterEach(() => db.close())

const identity = () => ({
  member: { id: 'fixture-admin', role: 'admin', active: true, email: 'admin@example.invalid' },
  hash: 'fixture-hash',
  version: 'v1',
  grants: tools,
  state: {
    revision: 12,
    workspace: {
      stages: [{ id: 'fixture-stage', name: 'Private stage name', outcome: 'open' }],
      members: [],
      projects: [],
      get contacts() { throw new Error('Preview must not read contacts') },
      get deals() { throw new Error('Preview must not read deals') },
    },
  },
})
const run = (name, args = {}, grant = identity()) => runPersonalTool(env, grant, name, args)
const rows = (table) => db.prepare('SELECT * FROM ' + table).all()

it('requires an explicit grant and an active administrator for each tool', async () => {
  for (const name of tools) {
    const grant = identity()
    expect(roleTools(grant.member)).not.toContain(name)
    await expect(run(name, {}, { ...grant, grants: [] })).rejects.toMatchObject({ status: 404 })
    for (const member of [{ ...grant.member, role: 'manager' }, { ...grant.member, active: false }])
      await expect(run(name, {}, { ...grant, member })).rejects.toMatchObject({ status: 403 })
  }
  expect(await run('playbook_schema')).toMatchObject({
    triggers: { 'deal.created': expect.any(String) },
    example: { steps: [{ kind: 'wait' }] },
  })
})

it('simulates waits, AI reviews and webhooks with fixture data and no provider or record access', async () => {
  const result = await run('preview_playbook', { playbook })
  expect(result).toMatchObject({
    synthetic: true,
    problems: [],
    trace: [
      { kind: 'wait', at: 10 },
      {
        kind: 'ai',
        status: 'held',
        payload: {
          'contact.email': 'contact@example.invalid',
          'deal.title': 'Sample Deal',
          'deal.stage': 'Example stage',
        },
      },
      { kind: 'webhook', status: 'held', payload: { 'contact.id': 'sample-contact' } },
    ],
  })
  expect(rows('workflow_playbooks')).toEqual([])
  expect(rows('workflow_runs')).toEqual([])
  await expect(run('preview_playbook', { playbook, contactId: 'live-id' })).rejects.toMatchObject({ status: 400 })
})

it('saves only a new inactive draft and never creates runs', async () => {
  await expect(run('draft_playbook', { playbook, action: 'activate' })).rejects.toMatchObject({ status: 400 })
  await expect(run('draft_playbook', { playbook: { ...playbook, dailyLimit: 0 } })).rejects.toMatchObject({
    status: 400,
  })
  const { id, revision, status } = await run('draft_playbook', { playbook })
  expect(status).toBe('draft')
  expect(rows('workflow_playbooks')).toMatchObject([{ id, revision, status, owner_id: 'fixture-admin' }])
  expect(JSON.parse(rows('workflow_playbooks')[0].definition)).toEqual(playbook)
  expect(rows('workflow_runs')).toEqual([])
})

it.each([
  "UPDATE member_mcp SET version='v2'",
  "UPDATE member_mcp SET token_hash='rotated'",
  'UPDATE workspace_state SET revision=13',
])('rejects a stale insert after %s', async (sql) => {
  const grant = identity()
  db.exec(sql)
  await expect(run('draft_playbook', { playbook }, grant)).rejects.toMatchObject({ status: 409 })
  expect(rows('workflow_playbooks')).toEqual([])
})
