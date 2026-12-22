import { startPilot, navigateTo } from './pilot-lib.mjs'
import assert from 'node:assert/strict'
const { page, url, admin, stop } = await startPilot({ ADMIN_EMAIL: 'alex@example.org' })
const click = (name) => page.getByRole('button', { name, exact: true }).click()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
try {
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.welcome').waitFor()
  const snapshot = await (await page.request.get(url + '/api/workspace')).json()
  const titles = [
    'Confirming the rehearsal time',
    'Dinner menu updates',
    'Travel details for Friday',
    'September planning',
    'Can we meet tomorrow?',
    'Updated deck',
    'Venue walk-through',
    'Product photos',
    'Vendor invoice',
    'Hotel room block',
    'Invite list',
    'October kickoff',
    'Final seating plan',
    'Budget review',
  ]
  const names = ['Tessa Lane', 'Oliver Wright', 'Maya Patel', 'Marcus Chen', 'Ana Rivera', 'Sam Bell']
  for (let i = 0; i < 20; i++) {
    const topic = i >= 14 ? 'Final details for Thursday' : titles[i]
    const name = i >= 14 ? 'Alexis Harper' : names[i % names.length]
    const result = await page.request.post(url + '/api/mail/import', {
      headers: {
        'Content-Type': 'message/rfc822',
        'X-Mail-Member': snapshot.memberId,
        'X-Mail-Direction': 'received',
        'X-Mail-Read': i === 19 ? '0' : '1',
      },
      data: [
        'From: ' + name + ' <' + name.split(' ')[0].toLowerCase() + '@example.org>',
        'To: alex@example.org',
        'Subject: ' + topic,
        'Date: ' + new Date(Date.now() - (20 - i) * 3600000).toUTCString(),
        'Message-ID: <msg' + i + '@example.org>',
        '',
        'Hi Alex,',
        '',
        i === 19
          ? 'The terrace is confirmed for Thursday. Can we meet at 4 to walk through the space before guests arrive?'
          : 'Following up on ' + topic.toLowerCase() + '.',
        '',
        'Thanks,',
        name,
      ].join('\r\n'),
    })
    assert.equal(result.status(), 200)
  }
  await navigateTo(page, 'Inbox')
  const rows = page.locator('.work-inbox-row')
  const reader = page.locator('.work-inbox-message')
  const body = reader.locator('.work-inbox-message-body')
  await rows.first().waitFor()
  assert.equal(await rows.count(), 15)
  assert.equal(await page.locator('.mail-sidebar .mail-unread').innerText(), '1')
  await rows.first().click()
  await reader
    .getByText(/The terrace is confirmed/)
    .first()
    .waitFor()
  await reader.locator('.mail-thread').waitFor()
  await page.getByRole('button', { name: 'Mark unread', exact: true }).waitFor()
  await page.locator('.mail-sidebar .mail-unread').waitFor({ state: 'detached' })
  assert.equal(await reader.locator('.mail-thread').evaluate((d) => d.open), false)
  const check = async (label) => {
    await body.waitFor()
    const box = await body.boundingBox()
    assert.ok(box.y < 315, label + ' message too low ' + box.y)
    assert(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth + 1 &&
          document.documentElement.scrollHeight <= innerHeight + 1,
      ),
      label + ' overflow',
    )
    assert.equal(await reader.evaluate((el) => el.scrollTop), 0)
    if (process.env.CRM_PILOT_SCREENSHOTS)
      await page.screenshot({ path: 'test-results/mail-' + label + '.png' })
  }
  await check('desktop')
  await reader.locator('.mail-thread summary').click()
  await reader.locator('.mail-thread-item').first().click()
  await reader
    .getByText(/Following up on/)
    .first()
    .waitFor()
  await check('earlier')
  await page.setViewportSize({ width: 390, height: 740 })
  await click('Back to messages')
  await rows.last().click()
  await check('phone')
  await click('Back to messages')
  await rows.last().waitFor()
  assert.ok(await page.locator('.work-inbox-list').evaluate((el) => el.scrollTop > 0), 'lost place in list')
  await rows.first().click()
  await reader
    .getByText(/The terrace is confirmed/)
    .first()
    .waitFor()
  await check('phone-thread')
  await page.setViewportSize({ width: 820, height: 700 })
  await check('tablet')
  await click('Reply')
  const draft = page.locator('#mail-compose-body')
  assert.equal(await reader.locator('.mail-docked[open]').count(), 1)
  assert.equal(await page.locator('dialog:modal').count(), 0)
  assert.ok((await draft.boundingBox()).y < 590)
  await draft.fill('See you Thursday.')
  if (process.env.CRM_PILOT_SCREENSHOTS) await page.screenshot({ path: 'test-results/mail-inline.png' })
  await click('Pop out')
  await page.locator('dialog.mail-editor:modal').waitFor()
  await click('Return to Inbox pane')
  await click('Minimize draft')
  await click('Resume draft')
  assert.equal(await draft.inputValue(), 'See you Thursday.')
  const signature = page.locator('textarea[name="signature"]')
  await click('Add signature')
  await signature.fill('Alex Rivera')
  await click('Save signature')
  await signature.waitFor({ state: 'detached' })
  assert.equal(await draft.inputValue(), 'See you Thursday.\n\n-- \nAlex Rivera')
  await click('Edit signature')
  await signature.fill('Alex Rivera\nEvents')
  await click('Save signature')
  await signature.waitFor({ state: 'detached' })
  assert.equal(await draft.inputValue(), 'See you Thursday.\n\n-- \nAlex Rivera\nEvents')
  await click('Cancel')
  await click('Forward')
  assert.match(await draft.inputValue(), /^\n\n-- \nAlex Rivera\nEvents\n\n---------- Forwarded/)
  await click('Cancel')
  await click('Back to messages')
  await click('Mail folders')
  await click('Email signature')
  assert.equal(await signature.inputValue(), 'Alex Rivera\nEvents')
  await signature.fill('')
  await click('Save signature')
  await signature.waitFor({ state: 'detached' })
  await click('Compose')
  assert.equal(await draft.inputValue(), '')
  assert.equal(await reader.locator('.mail-docked[open]').count(), 1)
  await draft.fill('Unsent note')
  await click('Minimize draft')
  await rows.last().click()
  await click('Resume draft')
  assert.equal(await draft.inputValue(), 'Unsent note')
  assert.deepEqual(errors, [])
  console.log(
    'Independent list and reader, unread count, six-message thread, mobile return, tablet layout and signatures passed.',
  )
} finally {
  await stop()
}
