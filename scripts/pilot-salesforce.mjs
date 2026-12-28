import { launch } from './salesforce-import.mjs'
import assert from 'node:assert/strict'
import { startPilot } from './pilot-lib.mjs'

const { admin, page, stop, url } = await startPilot()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const button = (name) => page.getByRole('button', { name, exact: true })
try {
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.topbar').waitFor()
  const credentials = crypto.randomUUID()
  const connectionId = crypto.randomUUID()
  const calls = []
  await page.route('**/api/import/source', (route) => {
    const b = route.request().postDataJSON()
    calls.push(b)
    const result = {
      status: { connected: false },
      connect: { connected: true, connectionId, salesforceOrigin: 'https://example.my.salesforce.com' },
      fields: { fields: [{ object: 'Contact', columns: ['Email', 'Level__c'], omitted: 1 }] },
      reports: { reports: ['Sample forecast'] },
      pipelines: {
        pipelines: [{ id: 'one', name: 'Salesforce Opportunities', stages: [{ id: '1', name: 'Review' }] }],
      },
      page: {
        rows:
          b.entity === 'contacts'
            ? [{ externalId: '1', name: 'Sample', email: 'sample@example.org', Level__c: 'A' }]
            : [
                {
                  externalId: '2',
                  title: 'Fixture',
                  value: '42',
                  contactExternalId: '1',
                  pipeline: 'Salesforce Opportunities',
                  stage: 'Review',
                  Level__c: 'B',
                },
              ],
      },
    }[b.action]
    return route.fulfill({ json: result })
  })
  await page.goto(url + '/#salesforce-import')
  await page.setViewportSize({ width: 390, height: 844 })
  const dialog = page.getByRole('dialog').last()
  const fits = async () =>
    assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 2), 'Dialog overflow')
  await dialog.getByLabel('Salesforce My Domain URL').fill('https://example.my.salesforce.com')
  await dialog.getByLabel('Consumer key').fill(credentials)
  await dialog.getByLabel('Consumer secret').fill(credentials)
  await fits()
  await button('Connect').click()
  await dialog.getByLabel(/Include up to 50 report names/).check()
  assert(await page.locator('.imp-step').filter({ hasText: 'Review' }).isDisabled())
  await button('Preview records').click()
  await dialog
    .getByText(/Sample forecast/)
    .first()
    .waitFor()
  await fits()
  assert(calls.every((c) => c.source === 'salesforce'))
  assert(
    calls.slice(2).every((c) => c.connectionId === connectionId && !JSON.stringify(c).includes(credentials)),
  )
  await dialog.getByLabel(/Create these pipelines/).check()
  await dialog.getByRole('tab', { name: 'Deals' }).click()
  await button('Review').click()
  await dialog.getByLabel(/reviewed the mapping/).check()
  await button('Start import').click()
  await button('Done').click()
  const ws = await (await page.request.get(url + '/api/workspace')).json()
  assert.equal(ws.contactCount, 1)
  assert.equal(ws.workspace.contacts[0].customFields.Level__c, 'A')
  assert.equal(ws.workspace.deals[0].contactId, ws.workspace.contacts[0].id)
  assert.match(ws.workspace.deals[0].notes, /Level__c: B/)
  assert.deepEqual(errors, [])
  console.log('Passed Salesforce secure form, phone preview, approved CRM batch and linked opportunity.')
  const saved = globalThis.fetch
  const local = await launch('https://crm.example.org', {
    SALESFORCE_ORIGIN: 'https://example.my.salesforce.com',
    SALESFORCE_ACCESS_TOKEN: credentials,
  })
  try {
    const calls = []
    globalThis.fetch = async (url, init) => {
      const u = new URL(url)
      calls.push(u.pathname)
      if (u.host === 'example.my.salesforce.com' && init.method === 'GET') {
        if (u.pathname.endsWith('/describe'))
          return Response.json({ fields: [{ name: 'Id' }, { name: 'Name' }] })
        return Response.json({ done: true, records: [{ Id: '003000000000001AAA', Name: 'Fixture' }] })
      }
      if (u.host !== 'crm.example.org' || init.body.includes(credentials)) throw Error('Unexpected request')
      if (u.pathname === '/api/login')
        return Response.json({}, { headers: { 'set-cookie': 'execution_session=fixture; Secure' } })
      return Response.json({ imported: 1, skipped: 0, invalid: 0 })
    }
    await page.goto(local.link)
    await page.getByLabel('Opportunities').uncheck()
    await page.getByLabel('Work email').fill('admin@example.org')
    await page.getByLabel('CRM password').fill('local-fixture')
    await button('Preview transfer').click()
    await page.getByText('Review before importing').waitFor()
    assert(!calls.includes('/api/login'))
    await button('Approve and import').click()
    await page.getByText('Import complete').waitFor()
    assert.deepEqual(calls.slice(-3), ['/api/login', '/api/import', '/api/logout'])
    console.log('Passed local desktop preview, approval and close.')
  } finally {
    globalThis.fetch = saved
    local.server.close()
  }
} finally {
  await stop()
}
