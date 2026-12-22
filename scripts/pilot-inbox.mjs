// In-memory browser pilot. All requests are intercepted and all messages are fictional.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'

const mail = {
  id: 'mail-1',
  memberId: 'alex',
  from: 'pat@example.org',
  to: 'alex@example.org',
  subject: 'Invoice',
  body: 'Preview body',
  fileIds: ['mail-1'],
  createdAt: new Date().toISOString(),
}
const eml = [
  'Subject: Invoice',
  'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary=main',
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
].join('\r\n')
const { outputFiles } = await build({
  stdin: {
    loader: 'tsx',
    resolveDir: process.cwd(),
    contents: `
    import { createRoot } from 'react-dom/client'
    import './src/app.css'
    import Inbox from './src/modules/Inbox'
    const data = { files: [], contacts: [{id: '1', name: 'Pat', email: 'pat@example.org'}] }
    const me = { id: 'alex', email: 'alex@example.org', role: 'member', access: ['Files','Inbox','Contacts'] }
    createRoot(document.body).render(<Inbox data={data} me={me} refresh={async () => {}} notify={() => {}}/>)
  `,
  },
  bundle: true,
  jsx: 'automatic',
  outdir: 'build',
  write: false,
  define: { 'process.env.NODE_ENV': '"production"' },
  external: ['/coast.webp', '/mark.png'],
})
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH })
try {
  const errors = [],
    requests = [],
    uploads = []
  const page = await browser.newPage()
  page.setDefaultTimeout(6000)
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', async (route) => {
    const request = route.request()
    const { origin, pathname } = new URL(request.url())
    if (origin !== 'https://crm.example') {
      errors.push(origin)
      return route.abort()
    }
    if (pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><link rel="stylesheet" href="/style.css"><body><script src="/index.js"></script>',
      })
    if (pathname === '/style.css')
      return route.fulfill({
        contentType: 'text/css',
        body: outputFiles.find((file) => file.path.endsWith('.css')).text,
      })
    if (pathname === '/index.js')
      return route.fulfill({
        contentType: 'text/javascript',
        body: outputFiles.find((file) => file.path.endsWith('.js')).text,
      })
    if (pathname === '/api/integrations') return route.fulfill({ json: { inboxSending: true } })
    if (pathname === '/api/mail') return route.fulfill({ json: { messages: [mail], unread: 1, next: null } })
    if (pathname === '/api/files/mail-1')
      return route.fulfill({ contentType: 'application/octet-stream', body: eml })
    if (pathname === '/api/files') {
      const form = await new Response(request.postDataBuffer(), { headers: request.headers() }).formData()
      const file = form.get('file')
      uploads.push([file.name, await file.text(), form.get('shared')])
      return route.fulfill({ json: { file: { id: 'file-' + uploads.length } } })
    }
    if (pathname === '/api/mail/send') {
      requests.push(request.postDataJSON())
      if (requests.length === 1) return route.fulfill({ status: 503, json: { error: 'Try again' } })
      return route.fulfill({ json: { ok: true } })
    }
    return route.abort()
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.goto('https://crm.example/')
  await page.locator('.work-inbox-row').first().click()
  await button('Show plain text').waitFor()
  const body = page.locator('.mail-formatted')
  assert.equal(await body.locator('strong').innerText(), 'Invoice details')
  assert.equal(await body.locator('style,[class],[style],button,form,img,iframe').count(), 0)
  assert.equal(await body.locator('a').getAttribute('rel'), 'noopener noreferrer')
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: /invoice.pdf/ }).click()
  assert.equal((await download).suggestedFilename(), 'invoice.pdf')
  await button('Show plain text').click()
  assert.equal(await page.locator('.work-inbox-message-body').innerText(), 'Invoice details')
  await button('Forward').click()
  assert.equal(await page.locator('[name=to]').inputValue(), '')
  assert.equal(await page.locator('[name=subject]').inputValue(), 'Fwd: Invoice')
  assert.match(await page.locator('[name=body]').inputValue(), /Invoice details/)
  await page.getByLabel('Attach an existing file').selectOption('0')
  await page
    .getByLabel('Attach from device')
    .setInputFiles({ name: 'hello.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') })
  await page.locator('[name=to]').fill('taylor@example.org')
  await button('Pop out').click()
  await button('Return to Inbox pane').click()
  await button('Minimize draft').click()
  await button('Resume draft').click()
  assert.equal(await page.locator('[name=to]').inputValue(), 'taylor@example.org')
  await page.setViewportSize({ width: 375, height: 812 })
  assert.ok(await page.locator('dialog').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await button('Send email').click()
  await page.getByText('Try again').waitFor()
  await button('Send email').click()
  await page.locator('dialog').waitFor({ state: 'hidden' })
  assert.deepEqual(uploads, [
    ['invoice.pdf', 'abc', 'false'],
    ['hello.txt', 'hello', 'false'],
  ])
  assert.deepEqual(requests[0].fileIds, ['file-1', 'file-2'])
  assert.deepEqual(requests[0], requests[1])
  await button('Mail folders').click()
  await page.getByRole('button', { name: /^Inbox folder/ }).click()
  await page.locator('.work-inbox-row').first().click()
  await button('Reply').click()
  await page.locator('[name=body]').fill('Thanks for the invoice.')
  await button('Send email').click()
  await page.locator('.mail-editor').waitFor({ state: 'detached' })
  assert.equal(requests[2].replyToId, mail.id)
  assert.equal(requests[2].to, mail.from)
  await page.getByRole('heading', { name: 'Invoice', exact: true }).waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'Inbox pilot passed. HTML, attachment download, forwarding, private uploads, mobile layout and retry.',
  )
} finally {
  await browser.close()
}
