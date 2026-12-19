// Synthetic data only. Test the real migration, CSV mapper, HTTP handlers and both SQL engines.
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'
import { readFileSync, readdirSync, mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert/strict'
import { openDatabase, localFiles } from '../vm/storage.mjs'

const count = Number(process.argv[2] || 52000)
assert(Number.isSafeInteger(count) && count >= 201 && count <= 100000)
const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents:
      "export {default as runtime} from './worker/runtime';export {emptyWorkspace} from './src/model';export {defaultWebsite} from './src/website-template';export {streamCsv,buildRow} from './src/import-csv'",
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
})
const { runtime, emptyWorkspace, defaultWebsite, streamCsv, buildRow } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64')
)
const dir = mkdtempDisposableSync(join(tmpdir(), 'exa-import-'))
const origin = 'https://crm.example.org',
  site = 'https://www.example.org'
const migrations = readdirSync('migrations')
  .filter((name) => name.endsWith('.sql'))
  .sort()
const old = migrations.filter((name) => name < '0022'),
  current = migrations.slice(old.length)
const sql = (name) => readFileSync(join('migrations', name), 'utf8')
const member = {
  id: 'administrator',
  email: 'admin@example.org',
  name: 'Test',
  role: 'admin',
  access: [],
  active: true,
  quotaGB: 5,
}
const legacy = {
  ...emptyWorkspace(),
  company: 'Pilot',
  setupComplete: true,
  members: [member],
  contacts: [
    {
      id: 'legacy',
      name: 'Legacy',
      email: 'legacy@example.org',
      company: '',
      phone: '',
      smsConsent: false,
      emailConsent: true,
      notes: 'Before migration',
    },
  ],
  pipelines: [{ id: 'sales', name: 'Sales' }],
  stages: [{ id: 'new', name: 'New', pipelineId: 'sales', outcome: 'open', color: 'blue' }],
  deals: [
    {
      id: 'prior',
      title: 'Legacy deal',
      ownerId: member.id,
      value: 50,
      contactId: 'legacy',
      stageId: 'new',
      notes: '',
      updatedAt: new Date().toISOString(),
    },
  ],
  rules: ['deal.created', 'contact.created'].map((trigger, i) => ({
    id: 'enabled' + i,
    enabled: true,
    name: 'Alert',
    trigger,
    channel: 'chat',
    provider: 'slack',
    subject: '',
    stageId: '',
    body: 'New',
    delayMinutes: 0,
  })),
}
const create = 'INSERT INTO workspace_state(id,document,revision,last_write,updated_at) VALUES(1,?,1,?,?)'
const args = [JSON.stringify(legacy), crypto.randomUUID(), new Date().toISOString()]
let mf, vm
try {
  for (const target of ['VM', 'D1 emulation']) {
    let DB, FILES
    if (target === 'VM') {
      const file = new DatabaseSync(join(dir.path, 'workspace.sqlite'))
      file.exec('CREATE TABLE applied_migrations(name TEXT PRIMARY KEY)')
      for (const name of old) {
        file.exec(sql(name))
        file.prepare('INSERT INTO applied_migrations VALUES (?)').run(name)
      }
      file.prepare(create).run(...args)
      file.close()
      vm = openDatabase(dir.path)
      DB = vm
      FILES = localFiles(dir.path)
    } else {
      mf = new Miniflare({
        enableDevRegistry: false,
        telemetry: { enabled: false },
        workers: [
          {
            config: {
              name: 'scale',
              compatibilityDate: '2026-12-01',
              manifest: {
                mainModule: 'worker.js',
                modules: {
                  'worker.js': { type: 'esm', contents: 'export default {fetch(){return new Response()}}' },
                },
              },
              env: { DB: { type: 'd1', id: 'test' }, FILES: { type: 'r2', name: 'test' } },
            },
          },
        ],
      })
      DB = await mf.getD1Database('DB')
      FILES = await mf.getR2Bucket('FILES')
      const apply = async (names) => {
        for (const name of names)
          await DB.batch(
            sql(name)
              .split(';')
              .filter((s) => s.trim())
              .map((s) => DB.prepare(s)),
          )
      }
      await apply(old)
      await DB.prepare(create)
        .bind(...args)
        .run()
      await apply(current)
    }
    const env = {
      DB,
      FILES,
      PUBLIC_URL: origin,
      WEBSITE_ORIGIN: site,
      ADMIN_TOKEN: crypto.randomUUID(),
      ADMIN_EMAIL: member.email,
    }
    let cookie = ''
    const fetchLocal = (req) => runtime.fetch(req, env, {})
    async function request(path, body, status = 200, method = body ? 'POST' : 'GET') {
      const response = await fetchLocal(
        new Request(origin + '/api/' + path, {
          method,
          headers: { origin, cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
          body: body ? JSON.stringify(body) : undefined,
        }),
      )
      if (response.status !== status)
        throw Error(
          target +
            ' ' +
            path +
            ' expected ' +
            status +
            ' got ' +
            response.status +
            ' ' +
            (await response.text()).slice(0, 130),
        )
      if (path === 'login') cookie = response.headers.get('set-cookie').split(';')[0]
      return response.json()
    }
    const login = () => request('login', { token: env.ADMIN_TOKEN })
    const snapshot = await login()
    const analyze = () =>
      request('reports/operations', {
        action: 'analyze',
        query: { topic: 'both', days: 30, quiet: 14, rank: 'value' },
      })
    await request('reports/operations', { action: 'start' })
    assert.deepEqual(snapshot.workspace.contacts, legacy.contacts)
    assert.deepEqual(snapshot.workspace.deals, legacy.deals)
    const start = performance.now()
    const runId = crypto.randomUUID(),
      source = 'other:private-tool'
    const batch = (rows, n, entity = 'contacts', extra = {}) => ({
      action: 'batch',
      entity,
      source,
      runId,
      batch: n,
      rows,
      ...extra,
    })
    const lines = ['PersonRef,Customer,Mailbox,Category,Zone\r\n']
    for (let i = 0; i < count; i++)
      lines.push(i + ',"Name, ' + i + '",person' + i + '@example.org,Gold,West\r\n')
    const csv = new Blob(lines)
    let rows = [],
      n = 0,
      total = 0
    const flush = async () => {
      const payload = batch(rows, n++)
      const result = await request('import', payload)
      assert.equal(result.imported, rows.length)
      total += result.imported
      if (n === 2) {
        assert.equal((await request('import', payload)).replayed, true)
        await request('import', { ...payload, rows: [] }, 409)
      }
      rows = []
    }
    for await (const record of streamCsv(csv)) {
      rows.push(
        buildRow(
          record.values,
          { PersonRef: 'externalId', Customer: 'name', Mailbox: 'email', Category: 'tags', Zone: 'custom' },
          'contacts',
        ),
      )
      if (rows.length === 200) await flush()
    }
    if (rows.length) await flush()
    assert.equal(total, count)
    const duplicate = await request(
      'import',
      batch(
        [
          { externalId: 'alias', email: 'PERSON0@example.org' },
          { externalId: '1', email: 'person0@example.org' },
          { name: 'No ID' },
          { externalId: '0', email: 'person0@example.org' },
        ],
        n++,
      ),
    )
    assert.deepEqual([duplicate.imported, duplicate.skipped, duplicate.invalid], [0, 2, 2])
    const dealRows = Array.from({ length: 200 }, (_, i) => ({
      externalId: 'sale' + i,
      contactExternalId: String(i),
      title: 'Order ' + i,
      pipeline: 'Renewals',
      stage: 'Review',
      value: '55.50',
    }))
    const pipeline = { id: '1', name: 'Renewals', stages: [{ id: '2', name: 'Review' }] }
    assert.equal(
      (await request('import', batch(dealRows, 0, 'deals', { pipelines: [pipeline] }))).imported,
      200,
    )
    const other = await request(
      'import',
      batch(
        [
          dealRows[1],
          { title: 'Extra', contactExternalId: 'alias', pipeline: 'Unapproved', stage: 'Unapproved' },
          { title: 'Bad', contactExternalId: 'unknown' },
        ],
        1,
        'deals',
      ),
    )
    assert.deepEqual([other.imported, other.skipped, other.invalid], [1, 1, 1])
    const currentState = await login()
    const { receipt } = await request('updates')
    assert.equal(receipt.counts.contacts, count + 1)
    assert.equal(
      receipt.counts.deals,
      Object.values(currentState.dealTotals).reduce((n, d) => n + d.count, 0),
    )
    assert.equal(JSON.stringify(receipt).includes('@'), false)
    const size = Buffer.byteLength(JSON.stringify(currentState))
    assert.equal(currentState.contactCount, count + 1)
    assert.equal(currentState.workspace.contacts.length, 100)
    const reportTotal = await request('reports', { source: 'contacts', group: 'total' })
    assert.equal(reportTotal[0].values.contacts, count + 1)
    const board = await request('reports', { source: 'deals', group: 'stage' })
    assert.equal(board.find((row) => row.label.endsWith(' / Review')).values.value, 11100)
    const recent = await request('reports', { source: 'deals', group: 'stage', period: 'last30' })
    assert.equal(recent.find((row) => row.label.endsWith(' / Review')).values.deals, 200)
    assert((await request('briefing?days=7')).every((row) => !('notes' in row)))
    const created = await request('reports/feeds', {
      action: 'create',
      days: 7,
      card: {
        title: 'People',
        source: 'contacts',
        group: 'total',
        formula: 'contacts',
        format: 'number',
        kind: 'bars',
      },
    })
    const url = origin + '/api/report-data/' + created.feed.id + '.json'
    const external = () =>
      fetchLocal(new Request(url, { headers: { authorization: 'Bearer ' + created.token } }))
    assert.deepEqual(await (await external()).json(), [{ Group: 'Total', Result: count + 1 }])
    await request('reports/feeds', { action: 'revoke', id: created.feed.id })
    assert.equal((await external()).status, 401)
    assert(size < 150000)
    assert(!currentState.workspace.pipelines.some((p) => p.name === 'Unapproved'))
    const stage = currentState.workspace.stages.find((s) => s.name === 'Review')
    const summary = await analyze()
    assert(summary.started)
    const measured = summary.stages.find((s) => s.stageId === stage.id)
    assert.equal(measured.total, 200)
    assert.equal(measured.tracked, 0)
    const health = await request('reports/feeds', {
      action: 'create',
      days: 7,
      card: {
        title: 'Open deals',
        source: 'aging',
        period: 'last14',
        group: 'stage',
        formula: 'open',
        format: 'number',
        kind: 'table',
      },
    })
    const feed = await fetchLocal(
      new Request(origin + '/api/report-data/' + health.feed.id + '.json', {
        headers: { authorization: 'Bearer ' + health.token },
      }),
    )
    const aging = await feed.json()
    assert.equal(aging.find((row) => row.Group.endsWith(' / Review')).Result, 200)
    await request('reports/feeds', { action: 'revoke', id: health.feed.id })
    assert.deepEqual(currentState.dealTotals[stage.id], { count: 200, value: 11100 })
    assert.equal((await DB.prepare('SELECT count(*) AS n FROM automation_outbox').first()).n, 0)
    const first = (await request('contacts?q=person0%40example.org')).contacts[0]
    assert.equal(first.name, 'Name, 0')
    assert.deepEqual(first.customFields, { Zone: 'West' })
    assert(!first.emailConsent && !first.smsConsent)
    const detail = await request('contacts/' + first.id)
    assert.equal(detail.deals.length, 2)
    assert.equal((await request('contacts?offset=' + count)).contacts[0].id, 'legacy')
    const edited = { ...first, notes: 'Updated after import' }
    await request('contacts', { original: first, contact: edited })
    await request('contacts', { original: first, contact: first }, 409)
    assert.equal((await request('contacts/' + first.id)).contact.notes, edited.notes)
    const deal = detail.deals.find((d) => d.title === 'Order 0')
    await request('deals', { original: deal, deal: { ...deal, stageId: 'new' } })
    assert.equal((await analyze()).stages.find((s) => s.stageId === 'new').tracked, 1)
    // Use an out-of-page record to exercise the handoff from aggregate to task.
    assert(!currentState.workspace.deals.some((d) => d.id === deal.id))
    await DB.prepare('UPDATE crm_stage_visits SET entered_at=? WHERE deal_id=?')
      .bind(Date.now() - 15 * 86400000, deal.id)
      .run()
    const review = { stageId: 'new', query: { topic: 'pipeline', days: 30, quiet: 14, rank: 'value' } }
    const sample = await request('reports/operations', { ...review, action: 'sample' })
    const selected = sample.filter((d) => d.id === deal.id && d.measured === 1)
    assert.equal(selected.length, 1)
    const plan = { ...review, action: 'review', selected, confirm: true, due: '2030-01-05' }
    assert.equal((await request('reports/operations', plan)).created, 1)
    assert.equal((await request('reports/operations', plan)).existing, 1)
    const afterReview = await request('workspace')
    assert(afterReview.workspace.deals.some((d) => d.id === deal.id))
    assert.equal(afterReview.workspace.tasks.length, 1)
    assert.equal(afterReview.workspace.tasks[0].projectId, afterReview.workspace.projects[0].id)
    await request('reports/operations', { action: 'erase', confirm: true })
    const next = await request('workspace')
    next.workspace.company = 'Pilot company'
    next.workspace.projects.push({
      id: 'project',
      dealId: deal.id,
      name: 'Pilot project',
      ownerId: member.id,
      due: '',
      description: '',
    })
    await request('workspace', next, 200, 'PUT')
    assert.equal(
      (await request('workspace')).workspace.projects.find((p) => p.id === 'project').dealId,
      deal.id,
    )
    const draft = {
      ...defaultWebsite('Pilot company', member.id),
      headline: 'Get a quote',
      services: [{ name: 'Design', description: 'Get a quote' }],
      dealStageId: 'new',
    }
    await request('website', { action: 'save', revision: 0, draft })
    await request('website', { action: 'publish', revision: 1, draft })
    for (const email of [first.email, 'newlead@example.org']) {
      const page = await fetchLocal(new Request(site + '/'))
      const token = (await page.text()).match(/name="token" value="([^"]+)"/)?.[1]
      assert(token)
      const reply = await fetchLocal(
        new Request(site + '/site/submit', {
          method: 'POST',
          headers: { origin: site },
          body: new URLSearchParams({ token, name: 'Test Visitor', email, message: 'Website submission' }),
        }),
      )
      assert.equal(reply.status, 303)
    }
    assert.equal((await request('workspace')).contactCount, count + 2)
    const core = JSON.parse((await DB.prepare('SELECT document FROM workspace_state').first()).document)
    assert.equal(core.contacts.length + core.deals.length, 0)
    console.log(target, {
      contacts: total,
      importedDeals: 201,
      batches: n,
      seconds: Math.round((performance.now() - start) / 100) / 10,
      snapshotBytes: size,
      coreBytes: Buffer.byteLength(JSON.stringify(core)),
    })
  }
} catch (error) {
  console.error(
    String(error).slice(0, 500),
    error.stack
      ?.split('\n')
      .filter((line) => line.includes('pilot-import-scale.mjs'))
      .join('\n'),
  )
  process.exitCode = 1
} finally {
  vm?.close()
  await mf?.dispose()
  dir.remove()
}
