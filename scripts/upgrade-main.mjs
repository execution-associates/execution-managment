// Exercise the actual historical applications, not hand-authored lookalike rows.
// No branch checkout, remote, network provider or shared database is involved.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempDisposableSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const root = process.cwd()
// Historical test files extracted by git archive must stay outside Vitest discovery.
mkdirSync('test-results', { recursive: true })
const bundle = async (directory, output) => {
  await build({
    stdin: {
      resolveDir: directory,
      contents: `export { default as app } from './worker/runtime'; export { openDatabase,localFiles } from './vm/storage.mjs'`,
    },
    outfile: output,
    platform: 'node',
    format: 'esm',
    bundle: true,
    target: 'node24',
  })
  return import(pathToFileURL(output).href)
}
const origin = 'https://upgrade.example.org'
const temp = mkdtempDisposableSync(resolve('test-results/upgrade-'))
try {
  const current = await bundle(root, join(temp.path, 'current.mjs'))
  for (const revision of [
    'e40c32de82d001f81d4e4fdd49f3acc0a862317d',
    '248f704b919f468ea6faa72f87460c7d85542bbf',
    '0281dca9efe857a8fe761b30c4560658660a99e1',
    '5ce30928361093270c25fde89cbc8eed68d7affe',
    'ed236318677ea00e690eae09456b3a7a95dc73b7',
    '1f16fd6446b72fc7a5389fdf0d8de6cfe46b25b4',
  ]) {
    const folder = join(temp.path, revision)
    const data = join(folder, 'synthetic')
    mkdirSync(folder)
    const tree = execFileSync(
      'git',
      [
        '-c',
        `safe.directory=${root}`,
        'archive',
        revision,
        'worker',
        'src',
        'vm',
        'migrations',
        'package.json',
      ],
      { maxBuffer: 16 * 1024 * 1024 },
    )
    execFileSync('tar', ['-x', '-C', folder], { input: tree })
    const previous = await bundle(folder, join(folder, 'previous.mjs'))
    const secrets = {
      ADMIN_TOKEN: crypto.randomUUID(),
      CREDENTIALS_KEY: crypto.randomUUID(),
      MCP_TOKEN: crypto.randomUUID(),
      MCP_SCOPES: 'contacts:read',
      PUBLIC_URL: origin,
    }
    let cookie = ''
    const open = ({ app, openDatabase, localFiles }) => {
      const env = { ...secrets, DB: openDatabase(data), FILES: localFiles(data) }
      return {
        close: () => env.DB.close(),
        async call(path, body, method = body ? 'POST' : 'GET') {
          const headers = new Headers({ origin, cookie })
          if (path === '/mcp') headers.set('Authorization', `Bearer ${secrets.MCP_TOKEN}`)
          if (body && !(body instanceof FormData)) {
            headers.set('Content-Type', 'application/json')
            body = JSON.stringify(body)
          }
          const response = await app.fetch(new Request(origin + path, { method, body, headers }), env, {})
          assert.ok(response.ok, `${path} failed with status ${response.status}`)
          return response
        },
      }
    }
    process.chdir(folder)
    const old = open(previous)
    const checkOverride = revision.startsWith('1f16fd64')
    let file
    try {
      const login = await old.call('/api/login', { token: secrets.ADMIN_TOKEN })
      cookie = login.headers.get('Set-Cookie').split(';')[0]
      const { revision, workspace } = await login.json()
      workspace.company = 'Synthetic Upgrade'
      workspace.setupComplete = true
      workspace.contacts.push({
        id: 'contact',
        name: 'Example',
        company: 'Test',
        email: 'test@example.org',
        phone: '',
        notes: 'legacy',
        smsConsent: false,
        emailConsent: false,
      })
      workspace.pipelines.push({ id: 'sales', name: 'Sales' })
      workspace.stages.push({
        id: 'lead',
        name: 'Lead',
        pipelineId: 'sales',
        color: '#2563eb',
        outcome: 'open',
      })
      workspace.deals.push({
        id: 'deal',
        title: 'Example deal',
        stageId: 'lead',
        ownerId: 'administrator',
        value: 5,
        contactId: 'contact',
        updatedAt: new Date().toISOString(),
        notes: '',
      })
      await old.call('/api/workspace', { revision, workspace }, 'PUT')
      if (checkOverride) {
        const info = await (await old.call('/api/mcp-access')).json()
        await old.call('/api/mcp-access', { action: 'grant', version: info.version, grants: ['list_tasks'] })
      }
      await old.call('/api/providers/configure', {
        provider: 'google',
        GOOGLE_CLIENT_ID: 'fixture',
        GOOGLE_CLIENT_SECRET: crypto.randomUUID(),
      })
      const form = new FormData()
      form.append('file', new File(['original bytes'], 'fixture.txt', { type: 'text/plain' }))
      file = (await (await old.call('/api/files', form)).json()).file
    } finally {
      old.close()
      process.chdir(root)
    }
    const upgraded = open(current)
    try {
      const policy = await (await upgraded.call('/api/mcp-access')).json()
      assert.equal(policy.inherited, !checkOverride)
      if (checkOverride) assert.deepEqual(policy.grants, ['list_tasks'])
      else assert.ok(policy.grants.includes('list_contacts'))
      const { workspace, revision: version } = await (await upgraded.call('/api/workspace')).json()
      assert.equal(workspace.company, 'Synthetic Upgrade')
      assert.equal(workspace.deals[0].contactId, workspace.contacts[0].id)
      assert.equal(workspace.files[0].id, file.id)
      assert.equal(await (await upgraded.call('/api/files/' + file.id)).text(), 'original bytes')
      assert.equal((await (await upgraded.call('/api/providers/status')).json()).client, true)
      const filters = {
        q: '',
        list: '',
        mode: 'all',
        rules: [{ field: 'notes', op: 'equals', value: 'legacy' }],
      }
      const { id } = await (
        await upgraded.call(
          '/api/contact-lists',
          {
            action: 'create',
            name: 'Imported contacts',
            kind: 'smart',
            filters,
          },
          'POST',
        )
      ).json()
      const page = await (
        await upgraded.call(
          '/api/contact-lists',
          {
            action: 'query',
            filters: { ...filters, rules: [], list: id },
          },
          'POST',
        )
      ).json()
      assert.equal(page.total, 1)
      assert.equal(page.contacts[0].id, 'contact')
      const links = await (await upgraded.call('/api/calendar-links?from=2026-01-01&to=2026-01-31')).json()
      assert.deepEqual(links, { published: false, sources: [], events: [] })
      const result = await (
        await upgraded.call('/mcp', {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'list_contacts', arguments: {} },
        })
      ).json()
      assert.equal(JSON.parse(result.result.content[0].text).items[0].notes, 'legacy')
      workspace.company = 'After upgrade'
      await upgraded.call('/api/workspace', { revision: version, workspace }, 'PUT')
      assert.equal((await (await upgraded.call('/api/workspace')).json()).workspace.company, 'After upgrade')
    } finally {
      upgraded.close()
    }
    console.log(
      'Upgrade passed from',
      revision.slice(0, 10),
      'including session, files, credentials, contacts, deals, MCP and writes.',
    )
  }
} finally {
  process.chdir(root)
  temp.remove()
}
