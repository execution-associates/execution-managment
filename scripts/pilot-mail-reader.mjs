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
  const external = []
  await page.route('https://tracker.invalid/**', (route) => {
    external.push(route.request().url())
    return route.abort()
  })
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
        ...(i === 13
          ? [
              'MIME-Version: 1.0',
              'Content-Type: multipart/related; boundary=inline',
              '',
              '--inline',
              'Content-Type: text/html',
              '',
              '<div style="background:white!important;color:black"><h2>Budget review</h2>',
              '<p>Hi Alex,</p><p>The updated figures are ready. <a href="https://example.org/report">View the report</a></p>',
              '<img src="cid:mark" alt="Team mark"><img src="https://tracker.invalid/open">',
              '<div class="gmail_quote">Last Thursday, Alex wrote:<blockquote>Please check the numbers.</blockquote></div></div>',
              '--inline',
              'Content-Type: image/png; name="mark.png"',
              'Content-ID: <mark>',
              'Content-Disposition: inline; filename="mark.png"',
              'Content-Transfer-Encoding: base64',
              '',
              'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=',
              '--inline--',
              '',
            ]
          : [
              '',
              'Hi Alex,',
              '',
              i === 19
                ? 'The terrace is confirmed for Thursday. Can we meet at 4 to walk through the space before guests arrive?'
                : 'Following up on ' + topic.toLowerCase() + '.',
              '',
              'Thanks,',
              name,
            ]),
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
  await rows
    .nth(1)
    .getByText(/updated figures/)
    .waitFor()
  await rows.nth(1).click()
  const inline = body.getByAltText('Team mark')
  await inline.waitFor()
  await inline.evaluate((img) => img.decode())
  assert.match(await inline.getAttribute('src'), /^blob:/)
  assert.equal(await body.locator('img').count(), 1)
  await reader.locator('.mail-sender').getByText('Oliver Wright', { exact: true }).waitFor()
  await click('Show plain text')
  await body.getByRole('link', { name: 'https://example.org/report', exact: true }).waitFor()
  await reader.getByText('Preview mark.png').click()
  await reader.locator('.mail-file details img').evaluate((img) => img.decode())
  await click('Show HTML')
  assert.deepEqual(external, [])
  assert.equal(await body.locator('details').evaluate((el) => el.open), false)
  await body.getByText('Earlier messages').click()
  await body.getByText('Please check the numbers.').waitFor()
  const card = reader.locator('.mail-reading-card')
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await reader.locator('[data-background="dark"]').waitFor()
  assert.equal(await body.evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(27, 21, 36)')
  await click('Expand message')
  assert.equal(await page.locator('.mail-index').isVisible(), false)
  await click('Show message list')
  assert.equal(await page.locator('.mail-index').isVisible(), true)
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a instanceof CSSTransition)
        .map((a) => a.finished.catch(() => {})),
    ),
  )
  await check('rich')
  await page.setViewportSize({ width: 390, height: 740 })
  await check('rich-phone')
  await click('Use light email background')
  assert.equal(await body.evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(255, 252, 248)')
  await click('Use dark email background')
  await page.setViewportSize({ width: 1440, height: 920 })
  await rows.first().click()
  await reader.locator('.mail-thread').waitFor()
  assert.equal(await card.getAttribute('data-background'), 'dark')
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
