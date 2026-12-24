import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PDFDocument } from 'pdf-lib'
import { navigateTo, startPilot } from './pilot-lib.mjs'
import { sampleContract } from './sample-contract.mjs'

const { page, browser, url, dataDir, admin, stop } = await startPilot({
  ADMIN_EMAIL: 'alex@harborlight.example',
  INBOX_SEND_DOMAIN: 'harborlight.example',
  EMAIL_FROM: 'crm@harborlight.example',
  CLOUDFLARE_ACCOUNT_ID: 'local-pilot',
  CLOUDFLARE_EMAIL_API_TOKEN: 'local-pilot',
  WEBSITE_PROXY_ADDRESS: '127.0.0.1',
  PILOT_OUTBOX: 'on',
  NODE_OPTIONS: '--import ' + pathToFileURL('scripts/fake-mail.mjs').href,
})
const outbox = () =>
  readdirSync(join(dataDir, 'outbox'))
    .sort()
    .map((name) => JSON.parse(readFileSync(join(dataDir, 'outbox', name), 'utf8')))
const linkFor = (address) =>
  outbox()
    .findLast((m) => m.to === address && m.text.includes('/sign.html#'))
    .text.match(/http\S+sign\.html#\S+/)[0]
const button = (tab, name) => tab.getByRole('button', { name, exact: true })
const shots = process.env.CRM_PILOT_SCREENSHOTS
async function shot(tab, name) {
  if (!shots) return
  mkdirSync('test-results/signatures', { recursive: true })
  await tab.evaluate(() => document.fonts.ready)
  await tab.screenshot({ path: `test-results/signatures/${name}.png`, animations: 'disabled' })
}
const errors = []
const watch = (tab) => {
  tab.on('pageerror', (e) => errors.push(e.message))
  tab.on('console', (m) => /Content Security Policy|Refused to/.test(m.text()) && errors.push(m.text()))
  tab.setDefaultTimeout(8000)
}
watch(page)
const fits = async (tab) =>
  assert.ok(
    await tab.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
    ),
  )
try {
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.welcome').waitFor()
  const snapshot = await (await page.request.get(url + '/api/workspace')).json()
  snapshot.workspace.company = 'Harborlight Events Co.'
  snapshot.workspace.members[0].name = 'Alex Morgan'
  assert.ok((await page.request.put(url + '/api/workspace', { data: snapshot })).ok())
  await page.request.post(url + '/api/contacts', {
    data: {
      contact: {
        id: 'juniper',
        name: 'Juniper Mills',
        company: 'Juniper Mills',
        email: 'juniper@client.example',
        phone: '',
        smsConsent: false,
        emailConsent: false,
        notes: '',
      },
    },
  })
  await page.reload()
  await navigateTo(page, 'Files')
  await page.getByLabel('Choose files to upload').setInputFiles({
    name: 'Tidepool operating agreement.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: sampleContract(),
  })
  await button(page, 'More actions for Tidepool operating agreement.docx').click()
  await page.getByRole('menuitem', { name: 'Request signatures' }).click()
  await page.getByRole('heading', { name: 'Prepare for signature' }).waitFor()
  await page.getByText('Read this copy before you send it.').waitFor()
  const pages = page.locator('.pdf-page')
  await page.locator('.pdf-page[data-drawn]').first().waitFor()
  const last = (await pages.count()) - 1
  assert.ok(last >= 2, 'Expected a contract of several pages')

  // The sender signs too. The client comes from Contacts.
  await page.getByLabel('Add from contacts').selectOption('juniper')
  await button(page, 'Add me').click()
  assert.equal(await page.getByLabel('Email of signer 1').inputValue(), 'juniper@client.example')
  assert.equal(await page.getByLabel('Email of signer 2').inputValue(), 'alex@harborlight.example')
  const target = pages.nth(last)
  await target.scrollIntoViewIfNeeded()
  await page.locator(`.pdf-page[data-page="${last}"][data-drawn]`).waitFor()
  await target.evaluate((el) => el.scrollIntoView({ block: 'end' }))
  const place = async (kind, x, y) => {
    await page.locator('.sign-kinds').getByRole('button', { name: kind, exact: true }).click()
    const pressed = await page
      .locator('.sign-kinds')
      .getByRole('button', { name: kind, exact: true })
      .getAttribute('aria-pressed')
    if (pressed !== 'true')
      await page.locator('.sign-kinds').getByRole('button', { name: kind, exact: true }).click()
    const box = await target.boundingBox()
    await target.locator('.sign-layer').click({ position: { x: box.width * x, y: box.height * y } })
  }
  // The printed signature lines of the sample contract, as fractions of its last page.
  const words = await target.locator('.pdf-text').textContent()
  assert.ok(words.includes('Juniper Mills'))
  const rows = [0.302, 0.339, 0.375, 0.411]
  for (const [who, x] of [
    ['Alex Morgan', 0.2],
    ['Juniper Mills', 0.585],
  ]) {
    await page.getByLabel('Fields for').selectOption({ label: who })
    for (const [i, kind] of ['Signature', 'Name', 'Title', 'Date signed'].entries())
      await place(kind, x, rows[i])
  }
  assert.equal(await page.locator('.sign-place').count(), 8)
  const first = page.getByRole('button', { name: `Signature for Alex Morgan, page ${last + 1}` })
  const before = await first.boundingBox()
  await first.focus()
  await page.keyboard.press('Shift+ArrowRight')
  assert.ok((await first.boundingBox()).x > before.x)
  await page.keyboard.press('Shift+ArrowLeft')
  await page.getByLabel('Message to signers').fill('Here is the agreement we discussed.')
  await page.getByLabel('Sign in this order, one after another').check()
  await page.getByText('Draft saved').waitFor()
  await shot(page, 'prepare')
  await page.reload()
  await page.locator('.sign-place').first().waitFor()
  assert.equal(await page.locator('.sign-place').count(), 8)
  await button(page, 'Review and send').click()
  assert.equal(outbox().length, 0)
  await button(page, 'Send now').click()
  await page.getByRole('heading', { name: 'Tidepool operating agreement' }).waitFor()
  await page.getByText('Waiting for the previous signer').waitFor()
  assert.deepEqual(
    outbox().map((m) => m.to),
    ['juniper@client.example'],
  )
  assert.equal(outbox()[0].from, 'alex@harborlight.example')
  const link = linkFor('juniper@client.example')
  assert.ok(!(await page.content()).includes(link.split('#')[1]))

  // The client signs on a phone with no account, drawing with a finger-sized pointer.
  const phone = await browser.newContext({
    viewport: { width: 375, height: 720 },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
    extraHTTPHeaders: { 'X-Real-IP': '203.0.113.24' },
  })
  const client = await phone.newPage()
  watch(client)
  await client.goto(link)
  await client.getByText('asked you to sign').waitFor()
  await client.getByText('Here is the agreement we discussed.').waitFor()
  assert.ok(await button(client, 'Read the document').isDisabled())
  await fits(client)
  await shot(client, 'phone-consent')
  await client.getByRole('checkbox').check()
  await button(client, 'Read the document').click()
  await client.locator('.pdf-page[data-drawn]').first().waitFor()
  assert.equal(await client.locator('.pdf-page').count(), last + 1)
  await fits(client)
  await shot(client, 'phone-document')
  await button(client, 'Start').click()
  await button(client, 'Draw').click()
  const pad = await client.locator('.sign-pad').boundingBox()
  await client.mouse.move(pad.x + 30, pad.y + pad.height * 0.6)
  await client.mouse.down()
  for (let i = 1; i <= 24; i++)
    await client.mouse.move(
      pad.x + 30 + i * ((pad.width - 60) / 24),
      pad.y + pad.height * (0.5 + 0.28 * Math.sin(i * 1.1)),
    )
  await client.mouse.up()
  await shot(client, 'phone-draw')
  await button(client, 'Use this signature').click()
  await button(client, 'Next').click()
  await client.getByLabel('Title, such as Owner').fill('Owner')
  await button(client, 'Use this').click()
  await client.getByText('Ready to sign').waitFor()
  await shot(client, 'phone-filled')
  await button(client, 'Review and finish').click()
  await client.getByText('legally binding signature').waitFor()
  await button(client, 'Sign document').click()
  await client.getByRole('heading', { name: 'You signed this document' }).waitFor()
  await fits(client)

  // The sender's turn comes by email, on a computer, with a typed signature.
  assert.equal(outbox().at(-1).to, 'alex@harborlight.example')
  const second = await browser.newPage({ viewport: { width: 1280, height: 860 } })
  watch(second)
  await second.goto(linkFor('alex@harborlight.example'))
  await second.getByRole('checkbox').check()
  await button(second, 'Read the document').click()
  await second.locator('.pdf-page[data-drawn]').first().waitFor()
  await second.getByRole('img', { name: 'Drawn signature' }).waitFor({ state: 'attached' })
  await button(second, 'Start').click()
  await button(second, 'Use this signature').click()
  await button(second, 'Next').click()
  await second.getByLabel('Title, such as Owner').fill('Managing member')
  await button(second, 'Use this').click()
  await shot(second, 'desktop-filled')
  await button(second, 'Review and finish').click()
  await button(second, 'Sign document').click()
  await second.getByRole('heading', { name: 'Everyone has signed' }).waitFor()

  const finals = outbox().filter((m) => m.subject.startsWith('Completed'))
  assert.deepEqual(
    finals.map((m) => m.to),
    ['juniper@client.example', 'alex@harborlight.example', 'alex@harborlight.example'],
  )
  const signed = Buffer.from(finals[0].attachments[0].content, 'base64')
  const hash = createHash('sha256').update(signed).digest('hex')
  assert.ok((await PDFDocument.load(signed)).getPageCount() > last + 1, 'The record pages are missing')
  if (shots) writeFileSync('test-results/signatures/signed.pdf', signed)
  const [download] = await Promise.all([
    second.waitForEvent('download'),
    button(second, 'Download signed copy').click(),
  ])
  assert.equal(
    createHash('sha256')
      .update(readFileSync(await download.path()))
      .digest('hex'),
    hash,
  )
  await client.reload()
  await client.getByRole('heading', { name: 'Everyone has signed' }).waitFor()

  await page.reload()
  await page.getByText(hash).first().waitFor()
  await page.getByText('IP 203.0.113.24').first().waitFor()
  await button(page, 'Check stored copies').click()
  await page.getByText('The stored copies match this record.').waitFor()
  await shot(page, 'record')
  await page.setViewportSize({ width: 375, height: 812 })
  await fits(page)
  await page.setViewportSize({ width: 1440, height: 920 })
  await page.getByRole('link', { name: 'All signatures' }).click()
  await page.getByText('2 of 2 signed').waitFor()
  await button(page, 'Back to Files').click()
  await page.getByText('Tidepool operating agreement (signed).pdf').first().waitFor()

  // A second document is cancelled. Its link explains itself and shows nothing else.
  await button(page, 'More actions for Tidepool operating agreement (signed).pdf').click()
  await page.getByRole('menuitem', { name: 'Request signatures' }).click()
  await page.getByLabel('Name of signer 1').fill('Juniper Mills')
  await page.getByLabel('Email of signer 1').fill('juniper@client.example')
  await page.locator('.pdf-page[data-drawn]').first().waitFor()
  await page
    .locator('.sign-layer')
    .first()
    .click({ position: { x: 200, y: 200 } })
  await button(page, 'Review and send').click()
  await button(page, 'Send now').click()
  await button(page, 'Cancel request').click()
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel request' }).click()
  await page.getByText('Cancelled', { exact: true }).waitFor()
  await client.goto('about:blank')
  await client.goto(linkFor('juniper@client.example'))
  await client.getByRole('heading', { name: 'The sender cancelled this document' }).waitFor()
  assert.equal(await client.locator('.pdf-page').count(), 0)
  assert.deepEqual(errors, [])
  console.log(
    'Passed Word conversion, field placement, ordered sending, phone and desktop signing, the signed copy, its record and cancellation.',
  )
} catch (error) {
  await shot(page, 'failure')
  console.error('Page errors:', errors)
  throw error
} finally {
  await stop()
}
