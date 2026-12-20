import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { navigateTo, startPilot } from './pilot-lib.mjs'

const mailbox = 'alex@example.org'
const contentType = 'multipart/mixed; boundary=main'
const eml = Buffer.from(
  [
    'From: Pat <pat@example.org>',
    'Reply-To: billing@example.org',
    `To: ${mailbox}`,
    'Message-ID: <invoice@example.org>',
    'References: <order@example.org>',
    'Subject: Invoice',
    'MIME-Version: 1.0',
    `Content-Type: ${contentType}`,
    '',
    '--main',
    'Content-Type: multipart/alternative; boundary=part',
    '',
    '--part',
    'Content-Type: text/plain',
    '',
    'Invoice details',
    '--part',
    'Content-Type: text/html',
    '',
    '<style>body {display:none}</style><strong class="no" style="display:none">Invoice details</strong>',
    '<a href="https://company.example/invoice">Invoice</a><img src="https://tracker.example/" alt="Logo">',
    '<form><button>Fake</button></form><iframe src="https://tracker.example/"></iframe>',
    '--part--',
    '--main',
    'Content-Type: application/pdf',
    'Content-Disposition: attachment; filename="invoice.pdf"',
    'Content-Transfer-Encoding: base64',
    '',
    'YWJj',
    '--main--',
    '',
  ].join('\r\n'),
)

const credentials = {
  EMAIL_FROM: mailbox,
  CLOUDFLARE_ACCOUNT_ID: 'inbox-pilot',
  CLOUDFLARE_EMAIL_API_TOKEN: 'synthetic-email-token',
}
const deliveries = []
const { page, url, env, admin, stop } = await startPilot(
  { ADMIN_EMAIL: mailbox, INBOX_SEND_DOMAIN: 'example.org' },
  {
    async fetch(target, init) {
      assert.equal(target, 'https://api.cloudflare.com/client/v4/accounts/inbox-pilot/email/sending/send')
      assert.equal(init.method, 'POST')
      assert.equal(
        new Headers(init.headers).get('authorization'),
        'Bearer ' + credentials.CLOUDFLARE_EMAIL_API_TOKEN,
      )
      deliveries.push(JSON.parse(init.body))
      return Response.json({ success: true, result: { message_id: `sent-${deliveries.length}` } })
    },
  },
)

async function deliver() {
  const timestamp = String(Date.now())
  const metadata = Buffer.from(
    JSON.stringify({
      sender: 'bounce@example.org',
      recipient: mailbox,
      subject: 'Invoice',
      contentType,
      transferEncoding: '',
    }),
  ).toString('base64url')
  const hash = createHash('sha256').update(eml).digest('hex')
  const signature = createHmac('sha256', env.INBOUND_EMAIL_SECRET)
    .update(['execution-mail-v1', timestamp, metadata, hash].join('\n'))
    .digest('hex')
  const response = await page.request.post(url + '/api/inbound', {
    data: eml,
    headers: {
      'X-Execution-Email-Metadata': metadata,
      'X-Execution-Email-Timestamp': timestamp,
      'X-Execution-Email-Digest': hash,
      'X-Execution-Email-Signature': signature,
    },
  })
  assert.equal(response.status(), 204, await response.text())
}

async function configure(settings) {
  const response = await page.request.post(url + '/api/providers/configure', {
    data: { provider: 'cloudflare', ...settings },
  })
  assert.equal(response.status(), 200, await response.text())
}

async function get(path) {
  const response = await page.request.get(url + '/api/' + path)
  assert.equal(response.status(), 200, `GET /api/${path}`)
  return response.json()
}

const button = (name) => page.getByRole('button', { name, exact: true })
const heading = (name) => page.getByRole('heading', { name, exact: true }).waitFor()
const dialog = page.getByRole('dialog')
const field = (name) => dialog.locator(`[name=${name}]`)

async function send(status = 200) {
  const [response] = await Promise.all([
    page.waitForResponse(url + '/api/mail/send'),
    button('Send email').click(),
  ])
  assert.equal(response.status(), status, await response.text())
  if (status === 200) await dialog.waitFor({ state: 'hidden' })
  return response.request().postDataJSON()
}

async function download(control, filename, bytes) {
  const [file] = await Promise.all([page.waitForEvent('download'), control.click()])
  assert.equal(file.suggestedFilename(), filename)
  assert.deepEqual(await readFile(await file.path()), bytes)
}

try {
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (request) => {
    const { protocol, origin } = new URL(request.url())
    if ((protocol === 'http:' || protocol === 'https:') && origin !== url) errors.push(request.url())
  })
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.welcome').waitFor()
  await configure(credentials)
  await deliver()
  await navigateTo(page, 'Inbox')
  await heading('Invoice')
  await button('Unread (1)').waitFor()
  await button('Mark read').click()
  await button('Mark unread').waitFor()
  await download(page.getByRole('link', { name: 'Original email' }), 'original-message.eml', eml)
  await button('Read full email & attachments').click()
  await button('Show plain text').waitFor()
  const body = page.locator('.mail-formatted')
  assert.equal(await body.locator('strong').innerText(), 'Invoice details')
  assert.equal(await body.locator('style,[class],[style],button,form,img,iframe').count(), 0)
  assert.equal(await body.locator('a').getAttribute('rel'), 'noopener noreferrer')
  await download(page.getByRole('button', { name: /invoice\.pdf/ }), 'invoice.pdf', Buffer.from('abc'))
  await button('Show plain text').click()
  assert.equal(await page.locator('.work-inbox-message-body').innerText(), 'Invoice details')

  await button('Forward').click()
  assert.equal(await field('to').inputValue(), '')
  assert.equal(await field('subject').inputValue(), 'Fwd: Invoice')
  const quote = await field('body').inputValue()
  assert.match(quote, /From: pat@example\.org/)
  assert.match(quote, /Invoice details/)
  await dialog.getByLabel('Attach an existing file').selectOption({ label: 'Original · invoice.pdf' })
  await dialog
    .getByLabel('Attach from device')
    .setInputFiles({ name: 'hello.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') })
  await field('to').fill('taylor@example.org')
  await page.setViewportSize({ width: 375, height: 812 })
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))

  // Disconnect while the draft is open. A pre-delivery failure can be retried unchanged;
  // rejections after the server claims a send ID are deliberately remembered.
  await button('Send email').click({ trial: true })
  await configure({ remove: true })
  const first = await send(503)
  await dialog.getByText('Configure Cloudflare Email Sending to send from the inbox.').waitFor()
  assert.deepEqual(deliveries, [])
  assert.deepEqual((await get('mail?folder=sent')).messages, [])
  await configure(credentials)
  assert.deepEqual(await send(), first)
  await heading('Fwd: Invoice')
  assert.deepEqual(deliveries, [
    {
      from: mailbox,
      to: 'taylor@example.org',
      subject: 'Fwd: Invoice',
      text: quote,
      attachments: [
        {
          filename: 'invoice.pdf',
          type: 'application/octet-stream',
          content: 'YWJj',
          disposition: 'attachment',
        },
        { filename: 'hello.txt', type: 'text/plain', content: 'aGVsbG8=', disposition: 'attachment' },
      ],
    },
  ])

  await page.setViewportSize({ width: 1440, height: 920 })
  await button('Incoming').click()
  await heading('Invoice')
  await button('Reply').click()
  assert.equal(await field('to').inputValue(), 'billing@example.org')
  assert.equal(await field('subject').inputValue(), 'Re: Invoice')
  await field('body').fill('Invoice received.')
  await send()
  await heading('Re: Invoice')
  await page.getByText('Conversation · 2 messages').waitFor()
  assert.deepEqual(deliveries[1], {
    from: mailbox,
    to: 'billing@example.org',
    subject: 'Re: Invoice',
    text: 'Invoice received.',
    headers: {
      'In-Reply-To': '<invoice@example.org>',
      References: '<order@example.org> <invoice@example.org>',
    },
  })

  await button('Compose').click()
  await field('to').fill('casey@example.org')
  await button('Add Cc or Bcc').click()
  await field('cc').fill('finance@example.org')
  await field('bcc').fill('archive@example.org')
  await field('subject').fill('Next steps')
  await field('body').fill('Please schedule a review.')
  await send()
  await heading('Next steps')
  assert.deepEqual(deliveries[2], {
    from: mailbox,
    to: 'casey@example.org',
    cc: ['finance@example.org'],
    bcc: ['archive@example.org'],
    subject: 'Next steps',
    text: 'Please schedule a review.',
  })
  assert.equal(deliveries.length, 3)

  await page.reload()
  await heading('Next steps')
  await button('billing@example.org, 2 messages').click()
  await heading('Re: Invoice')
  await page.getByRole('list', { name: 'Messages in this conversation' }).getByText('pat@example.org').click()
  await heading('Invoice')
  await button('Mark unread').waitFor()
  const { messages, unread } = await get('mail?folder=messages&channel=email')
  assert.equal(unread, 0)
  assert.equal(messages.length, 4)
  const [composed, reply, forward, original] = messages
  assert.equal(original.read, true)
  assert.deepEqual(original.fileIds, [original.id])
  assert.equal(reply.replyToId, original.id)
  assert.deepEqual(forward.fileIds, first.fileIds)
  assert.deepEqual(composed.cc, deliveries[2].cc)
  assert.deepEqual(composed.bcc, deliveries[2].bcc)
  assert.deepEqual(
    [forward, reply, composed].map(({ direction, from, to, subject, body }) => [
      direction,
      from,
      to,
      subject,
      body,
    ]),
    deliveries.map(({ from, to, subject, text }) => ['sent', from, to, subject, text]),
  )
  const { files } = await get('files')
  assert.equal(files.length, 2)
  assert.deepEqual(
    forward.fileIds.map((id) => {
      const file = files.find((entry) => entry.id === id)
      return [file.name, file.size, file.shared]
    }),
    [
      ['invoice.pdf', 3, false],
      ['hello.txt', 5, false],
    ],
  )
  assert.deepEqual(errors, [])
  console.log(
    'Inbox pilot passed. Signed mail, safe HTML, downloads, mobile retry, private files, replies and Sent.',
  )
} finally {
  await stop()
}
