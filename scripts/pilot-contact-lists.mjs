import { startPilot, navigateTo } from './pilot-lib.mjs'
import assert from 'node:assert/strict'
const { page, url, admin, stop, browser } = await startPilot({
  ADMIN_EMAIL: 'pilot@example.org',
  AUTOMATION_SEND_ENABLED: 'true',
  AUTOMATION_PUBLIC_URL: 'https://crm.example.org',
  AUTOMATION_UNSUBSCRIBE_SECRET: crypto.randomUUID(),
  RESEND_API_KEY: 'synthetic-no-delivery',
  RESEND_FROM: 'test@example.org',
})
const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
const label = (name) => page.getByLabel(name, { exact: true })

const expectCount = async (n) => {
  await page.waitForFunction(
    (n) =>
      document.querySelector('.cf-status strong')?.textContent === n + (n === 1 ? ' contact' : ' contacts'),
    n,
  )
}
const dialog = page.getByRole('dialog')
const endpoint = url + '/api/contact-lists'
const post = async (data) => {
  const res = await page.request.post(endpoint, { data })
  const body = await res.json()
  assert(res.ok(), JSON.stringify(body).slice(0, 140))
  return body
}
const empty = { q: '', mode: 'all', rules: [], list: '' }
const rule = (field, op, value = '') => ({ field, op, value })
const query = (...rules) => post({ action: 'query', filters: { ...empty, rules } })
const create = async (name, kind) => {
  await button('New list').click()
  await label('List name').fill(name)
  await dialog.getByRole('combobox', { name: 'List membership' }).selectOption(kind)
  await button('Create list', dialog).click()
  await dialog.waitFor({ state: 'hidden' })
}
try {
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.welcome').waitFor()
  const snapshot = await (await page.request.get(url + '/api/workspace')).json()
  const user = crypto.randomUUID()
  snapshot.workspace.members.push({
    id: user,
    name: 'Test member',
    email: 'other@example.org',
    role: 'member',
    access: ['Inbox'],
    active: true,
    quotaGB: 1,
  })
  snapshot.workspace.contacts = Array.from({ length: 165 }, (_, i) => ({
    id: 'filter' + i,
    name: 'Person ' + i,
    company: i < 10 ? 'Atlas' : 'Harbor',
    email: i + '@example.org',
    phone: i < 65 ? (i % 2 ? '+1 (949) 555-0123' : '949.555.0167') : i < 75 ? '(212) 555 0123' : '',
    tags: i < 20 ? 'VIP, list:west' : i < 55 ? 'VIP Gold' : i === 160 ? 'VIP; Regional' : '',
    notes: '',
    smsConsent: false,
    emailConsent: i < 3,
  }))
  const saved = await page.request.put(url + '/api/workspace', { data: snapshot })
  if (!saved.ok()) throw Error('Fixture setup ' + (await saved.text()).slice(0, 155))
  const inv = await (await page.request.post(url + '/api/invites', { data: { memberId: user, manual: true } })).json()
  const other = await browser.newPage()
  assert(
    (
      await other.request.post(url + '/api/login', {
        data: { token: inv.token, passphrase: crypto.randomUUID() },
      })
    ).ok(),
  )
  assert.equal((await other.request.get(endpoint)).status(), 403)
  assert.equal((await other.request.get(url + '/api/campaigns')).status(), 403)
  assert.equal(
    (
      await other.request.post(endpoint, {
        data: { action: 'create', name: 'Nope', kind: 'empty', filters: empty },
      })
    ).status(),
    403,
  )
  await other.close()
  assert.equal((await query(rule('phone', 'blank'))).total, 90)
  assert.equal((await query(rule('emailConsent', 'yes'))).total, 3)
  assert.equal((await query(rule('phone', 'starts', '+1 (949)'))).total, 32)
  assert.equal((await query(rule('tag', 'equals', 'vip'))).total, 21)
  assert.equal((await query(rule('tag', 'not', 'VIP'))).total, 144)
  assert.equal((await query(rule('company', 'contains', '%'))).total, 0)
  const invalid = await page.request.post(endpoint, {
    data: { action: 'query', filters: { ...empty, rules: [rule('unavailable', 'blank')] } },
  })
  assert.equal(invalid.status(), 400)
  await page.reload()
  await navigateTo(page, 'Contacts')
  await expectCount(165)
  await label('Filter by list').selectOption('list:west')
  await expectCount(20)
  await button('Start campaign').click()
  await label('Campaign name').fill('West welcome')
  assert.equal(await dialog.getByRole('combobox', { name: 'Audience list' }).inputValue(), 'list:west')
  const future = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 16)
  await dialog.locator('input[type=datetime-local]').fill(future)
  await label('Subject').fill('Welcome {{firstName}}')
  await label('Message').fill('Welcome to the list.')
  await button('Add drip email').click()
  await label('Subject').fill('Follow-up')
  await label('Message').fill('How did it go?')
  await page.setViewportSize({ width: 320, height: 760 })
  assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await button('Save & review').click()
  await dialog.getByText('Welcome Alex', { exact: true }).waitFor()
  assert.deepEqual(await dialog.locator('.cp-metrics strong').allTextContents(), ['3', '2', '6'])
  assert(await button('Schedule campaign').isDisabled())
  assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await button('Close', dialog).click()
  await page.setViewportSize({ width: 1440, height: 920 })
  await button('Open navigation').waitFor({ state: 'hidden' })
  for (const section of ['Inbox', 'Workflows']) {
    await navigateTo(page, section)
    await button('Email campaigns').click()
    await dialog.getByText('West welcome').waitFor()
    await button('Review draft').click()
    await button('Edit draft').click()
    assert.equal(await label('Subject').inputValue(), 'Welcome {{firstName}}')
    if (section === 'Workflows') {
      await button('Save & review').click()
      await dialog.getByRole('checkbox').check()
      await button('Schedule campaign').click()
      await dialog.getByText('scheduled', { exact: true }).waitFor()
      await button('Pause').click()
      await button('Resume').click()
      await button('Pause').waitFor()
      page.once('dialog', (d) => d.accept())
      await button('Cancel campaign').click()
      await dialog.getByText('cancelled', { exact: true }).waitFor()
    }
    await button('Close', dialog).click()
  }
  await navigateTo(page, 'Contacts')
  await label('Filter by list').selectOption('list:west')
  await expectCount(20)
  await button('Clear filters').click()
  await button('Add condition').click()
  await expectCount(75)
  await label('Operator 1').selectOption('starts')
  await label('Value 1').fill('949')
  await expectCount(65)
  assert.equal(await page.locator('tbody tr').count(), 50)
  await button('Load more').click()
  await page.waitForFunction(() => document.querySelectorAll('tbody tr').length === 65)
  await label('Filter by tag').selectOption('VIP')
  await expectCount(20)
  await label('Combine conditions').selectOption('any')
  await expectCount(66)
  await label('Search contacts').fill('Atlas')
  await expectCount(10)
  await label('Search contacts').fill('')
  await expectCount(66)
  if (process.env.CONTACT_TEST_IMAGES)
    await page.screenshot({ path: 'test-results/contacts.jpg', quality: 80 })
  await create('West prospects', 'smart')
  await expectCount(66)
  await page.reload()
  await navigateTo(page, 'Contacts')
  await label('Filter by list').selectOption({ label: 'West prospects' })
  await expectCount(66)
  const old = (await query(rule('name', 'equals', 'Person 160'))).contacts[0]
  assert(
    (
      await page.request.post(url + '/api/contacts', {
        data: { original: old, contact: { ...old, tags: 'Regional' } },
      })
    ).ok(),
  )
  const id = await label('Filter by list').inputValue()
  assert.equal((await post({ action: 'query', filters: { ...empty, list: id } })).total, 65)
  await button('Clear filters').click()
  await button('Add condition').click()
  await expectCount(75)
  await create('Snapshot', 'snapshot')
  await expectCount(75)
  await label('Select loaded contacts').check()
  await create('Shortlist', 'selected')
  await expectCount(50)
  await label('Select loaded contacts').check()
  await button('Remove from list').click()
  await expectCount(0)
  await button('Clear filters').click()
  await page.locator('tbody input[type=checkbox]').first().check()
  await label('Destination list').selectOption({ label: 'Shortlist' })
  await button('Add to list').click()
  await page.locator('.cf-selected').waitFor({ state: 'detached' })
  await label('Filter by list').selectOption({ label: 'Shortlist' })
  await expectCount(1)
  await button('Delete list').click()
  await button('Delete list', dialog).click()
  await expectCount(165)
  await create('New group', 'empty')
  await expectCount(0)
  await button('Clear filters').click()
  await page.setViewportSize({ width: 390, height: 844 })
  await button('Add condition').click()
  await label('Operator 1').selectOption('starts')
  await label('Value 1').fill('949')
  await label('Filter by tag').selectOption('VIP')
  await expectCount(20)
  if (process.env.CONTACT_TEST_IMAGES)
    await page.screenshot({ path: 'test-results/contacts-phone.jpg', quality: 80 })
  for (const width of [390, 320, 1000, 1440]) {
    await page.setViewportSize({ width, height: 860 })
    assert(
      await page
        .locator('.contact-filters')
        .evaluate(
          (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth + 1,
        ),
      'Filter width ' + width,
    )
  }
  assert.deepEqual(errors, [])
  console.log(
    'Full address book, scoped access, tags, list filters, phone formatting, boolean logic, consent, search, pagination, smart updates, snapshots, membership changes, deletion and responsive UI passed.',
  )
} finally {
  await stop()
}
