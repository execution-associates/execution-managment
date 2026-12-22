import { startPilot, navigateTo } from './pilot-lib.mjs'
import assert from 'node:assert/strict'
const { url, page, admin, stop, browser } = await startPilot({
  ADMIN_EMAIL: 'owner@example.org',
  INBOX_SEND_DOMAIN: 'example.org',
})
try {
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.welcome').waitFor()
  const snapshot = await (await page.request.get(url + '/api/workspace')).json()
  const id = crypto.randomUUID()
  snapshot.workspace.members.push({
    id,
    name: 'Sam',
    email: 'sam@example.org',
    role: 'member',
    access: ['Inbox'],
    quotaGB: 1,
    active: true,
  })
  assert.ok((await page.request.put(url + '/api/workspace', { data: snapshot })).ok())
  await page.reload()
  await navigateTo(page, 'Settings')
  const click = (p, name) => p.getByRole('button', { name, exact: true }).click()
  await click(page, 'Mail')
  await click(page, 'Add alias or group')
  await page.getByLabel('Alias or group address').fill('info@example.org')
  await page.getByLabel('Receive', { exact: true }).last().check()
  await page.getByLabel('Send as', { exact: true }).last().check()
  await page.getByLabel('Catch-all for unknown recipients').selectOption('info@example.org')
  await click(page, 'Save mail routing')
  await page.getByText('Mail routing saved').waitFor()
  await page.getByRole('combobox', { name: 'Team member' }).selectOption(id)
  await page.getByLabel('Personal recovery email').fill('sam@outside.test')
  await click(page, 'Save recovery address')
  await page.getByText('Recovery address updated').waitFor()
  await click(page, 'Issue starter password')
  const code = await page.locator('[role=status] strong').innerText()
  const result = await page.request.post(url + '/api/mail/import', {
    headers: { 'Content-Type': 'message/rfc822', 'X-Mail-Member': id, 'X-Mail-Direction': 'received' },
    data: 'From: test@outside.test\r\nTo: info@example.org\r\nSubject: Booking\r\nDate: Mon, 2 Jan 2023 10:00:00 +0000\r\n\r\nHi',
  })
  assert.equal(result.status(), 200)
  const metadata = {
    memberId: id,
    sourceId: 'fixture-77',
    role: 'other',
    folder: 'Clients/Clients très importants/件名',
    flagged: true,
    read: true,
    date: '2008-04-05T12:30:00Z',
    direction: 'sent',
  }
  const archived = await page.request.post(url + '/api/mail/import/archive', {
    headers: {
      'Content-Type': 'message/rfc822',
      'X-Mail-Metadata': encodeURIComponent(JSON.stringify(metadata)),
    },
    data: 'From: sam@example.org\r\nTo: client@outside.test\r\nSubject: Original contract\r\nMessage-ID: <receipt@example.org>\r\n\r\nHello',
  })
  assert.equal(archived.status(), 200)
  const phone = await browser.newPage({ viewport: { width: 375, height: 812 } })
  phone.setDefaultTimeout(7000)
  phone.on('pageerror', (e) => errors.push(e.message))
  await phone.goto(url + '/#Inbox')
  await phone.getByRole('button', { name: /Email sign-in/ }).click()
  await click(phone, 'Use a starter password')
  await phone.getByLabel('Work email').fill('sam@example.org')
  await phone.getByLabel('Starter password', { exact: true }).fill(code)
  await phone.getByLabel(/Choose a password/).fill('fictional password testing only')
  await phone.getByLabel('Confirm password').fill('fictional password testing only')
  await click(phone, 'Save password and sign in')
  await phone.locator('.work-inbox-row').first().waitFor()
  assert.equal((await (await phone.request.get(url + '/mail.webmanifest')).json()).start_url, '/#Inbox')
  assert.equal(await phone.evaluate(async () => !!(await navigator.serviceWorker.ready).active), true)
  const fits = async () =>
    assert(
      await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      'Overflow on phone',
    )
  await fits()
  await click(phone, 'Mail folders')
  await click(phone, 'Mail app')
  await phone.getByText(/New mail alerts hide/).waitFor()
  await phone.keyboard.press('Escape')
  await phone.keyboard.press('Escape')
  await phone.locator('.work-inbox-row').first().click()
  await fits()
  await click(phone, 'Archive message')
  await click(phone, 'Mail folders')
  await click(phone, 'Archive')
  await phone.locator('.work-inbox-row').first().click()
  await click(phone, 'Restore')
  await click(phone, 'Compose')
  await phone.getByRole('combobox', { name: 'From' }).selectOption('info@example.org')
  await phone.locator('[name=to]').fill('a@outside.test')
  await phone.locator('[name=subject]').fill('Hello')
  await phone.locator('[name=body]').fill('**Hi**')
  await phone.getByLabel('Format as HTML').check()
  await click(phone, 'Preview HTML')
  assert.equal(await phone.locator('.mail-formatted strong').innerText(), 'Hi')
  await fits()
  await click(phone, 'Save draft')
  await phone.getByText('Draft saved').waitFor()
  await phone.reload()
  await click(phone, 'Mail folders')
  await click(phone, 'Drafts')
  await phone.getByRole('button', { name: /Hello.*a@outside/ }).click()
  assert.equal(await phone.locator('[name=body]').inputValue(), '**Hi**')
  await phone.reload()
  await click(phone, 'Mail folders')
  await phone.getByRole('combobox', { name: 'Imported mail' }).selectOption('path:' + metadata.folder)
  await phone.locator('.work-inbox-row').filter({ hasText: 'Original contract' }).click()
  await phone.getByText('Imported · ' + metadata.folder, { exact: true }).waitFor()
  await fits()
  await click(phone, 'Remove star')
  await phone.getByRole('button', { name: 'Star message', exact: true }).waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'Mail pilot passed. Routing, recovery, starter password, Inbox launch, worker registration, archive, HTML and drafts.',
  )
} finally {
  await stop()
}
