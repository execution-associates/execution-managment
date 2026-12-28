import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { navigateTo, startPilot } from './pilot-lib.mjs'

const { url, env, browser, page, admin, stop } = await startPilot()
const pilotDomain = 'example.org'
const passphrase = 'synthetic-only-team-passphrase'
const viewport = { width: 390, height: 844 }
const errors = []
const watch = (tab) => tab.on('pageerror', (error) => errors.push(error.message))
watch(page)

const button = (tab, name) => tab.getByRole('button', { name, exact: true })
const dialog = (tab, name) => tab.getByRole('dialog', { name, exact: true })
const member = (name) => page.getByRole('article', { name, exact: true })
const heading = (tab, name) => tab.getByRole('heading', { name, exact: true })
const email = (local) => `${local}@${pilotDomain}`
const token = (link) => new URL(link).hash.slice('#invite='.length)

async function status(tab, path, expected, options) {
  const response = await tab.request.fetch(url + '/api/' + path, options)
  const label = `${options?.method ?? 'GET'} /api/${path}`
  assert.equal(response.status(), expected, `${label} returned ${response.status()}`)
  return response
}

async function section(tab, name) {
  await tab.locator('.shell').waitFor()
  await navigateTo(tab, name)
  await heading(tab, name).waitFor()
}

async function noOverflow(tab, label) {
  assert.ok(
    await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    `${label} overflows`,
  )
}

async function inviteLink() {
  const invite = dialog(page, 'Invitation created')
  await invite.getByText(/Email was not sent/).waitFor()
  const link = await invite.getByLabel('Invite link').inputValue()
  assert.match(token(link), /^[\w-]{43}$/)
  assert.equal(new URL(link).origin, url)
  await button(invite, 'Done').click()
  return link
}

async function addMember(name, address, customize) {
  await button(page, 'Add member').click()
  const add = dialog(page, 'Add team member')
  await add.getByLabel('Full name').fill(name)
  await add.getByLabel('Email', { exact: true }).fill(address)
  if (customize) await customize(add)
  await button(add, 'Add member and send invite').click()
  return inviteLink()
}

async function editMember(name, customize) {
  await button(member(name), 'Edit ' + name).click()
  const edit = dialog(page, 'Edit member')
  await customize(edit)
  await button(edit, 'Save changes').click()
  await edit.waitFor({ state: 'hidden' })
}

async function teamAction(name, action, confirm = true) {
  const row = member(name)
  const menu = row.locator('details')
  if ((await menu.getAttribute('open')) === null) await row.getByLabel('More actions for ' + name).click()
  await button(row, action).click()
  if (confirm) {
    const confirmation = dialog(page, action)
    await button(confirmation, action).click()
    await confirmation.waitFor({ state: 'hidden' })
  }
}

async function newTab() {
  const tab = await browser.newPage({ viewport })
  tab.setDefaultTimeout(6000)
  watch(tab)
  return tab
}

async function accept(link) {
  const tab = await newTab()
  await tab.goto(link)
  await heading(tab, 'Join your team').waitFor()
  await noOverflow(tab, 'Mobile invitation')
  await tab.getByLabel('Passphrase').fill(passphrase)
  await button(tab, 'Accept invitation').click()
  await tab.locator('.welcome').waitFor()
  assert.equal(new URL(tab.url()).hash, '#Overview')
  return tab
}

async function signIn(tab, address) {
  await tab.goto(url)
  await heading(tab, 'Welcome back').waitFor()
  await tab.getByLabel('Email address').fill(address)
  await tab.getByLabel('Password').fill(passphrase)
  await button(tab, 'Sign in').click()
  await tab.locator('.welcome').waitFor()
}

const fileInput = (tab) => tab.locator('input[type=file]')
const payload = (name, text) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) })
const files = async (tab) => (await status(tab, 'files', 200)).json()
const readDownload = async (tab, name) => {
  const [download] = await Promise.all([
    tab.waitForEvent('download'),
    tab.getByRole('link', { name, exact: true }).click(),
  ])
  return { name: download.suggestedFilename(), buffer: await readFile(await download.path()) }
}

function signedMail(recipient, subject, text, timestamp = String(Date.now())) {
  const sender = email('synthetic-sender')
  const contentType = 'text/plain; charset=utf-8'
  const body = Buffer.from(
    `From: ${sender}\r\nTo: ${recipient}\r\nSubject: ${subject}\r\nContent-Type: ${contentType}\r\n\r\n${text}`,
  )
  const metadata = Buffer.from(
    JSON.stringify({ recipient, sender, subject, contentType, transferEncoding: '' }),
  ).toString('base64url')
  const hash = createHash('sha256').update(body).digest('hex')
  const signature = createHmac('sha256', env.INBOUND_EMAIL_SECRET)
    .update(['execution-mail-v1', timestamp, metadata, hash].join('\n'))
    .digest('hex')
  return {
    method: 'POST',
    headers: {
      'X-Execution-Email-Metadata': metadata,
      'X-Execution-Email-Timestamp': timestamp,
      'X-Execution-Email-Digest': hash,
      'X-Execution-Email-Signature': signature,
    },
    body,
  }
}

async function deliver(request, expected = 204) {
  const response = await fetch(url + '/api/inbound', request)
  assert.equal(response.status, expected, `POST /api/inbound returned ${response.status}`)
}

try {
  await admin()
  await page.getByText('Guide me through setup').click()
  await page.getByLabel('Company', { exact: true }).fill('Pilot Collective')
  await page.getByLabel('Your name').fill('Taylor Admin')
  await page.getByLabel('Your work email').fill(email('taylor'))
  await button(page, 'Create workspace').click()
  await page.locator('.welcome').waitFor()
  await section(page, 'Team')

  const rileyEmail = email('riley')
  const rileyInvite = await addMember('Riley Pilot', rileyEmail, async (form) => {
    await form.getByRole('checkbox', { name: 'Calendar', exact: true }).uncheck()
    await form.getByRole('checkbox', { name: 'Contacts', exact: true }).uncheck()
    await form.getByRole('checkbox', { name: 'Projects', exact: true }).uncheck()
  })
  await member('Riley Pilot').getByText('Invite pending').waitFor()
  const duplicate = dialog(page, 'Add team member')
  await button(page, 'Add member').click()
  await duplicate.getByLabel('Full name').fill('Duplicate')
  await duplicate.getByLabel('Email', { exact: true }).fill(rileyEmail.toUpperCase())
  await button(duplicate, 'Add member and send invite').click()
  await duplicate.getByText('A member already uses this email address.').waitFor()
  await button(duplicate, 'Cancel').click()

  const morganEmail = email('morgan')
  const morganFirst = await addMember('Morgan Pilot', morganEmail, async (form) => {
    await form.getByLabel(/Personal email for invitations/).fill('morgan@outside.test')
    await form.getByRole('combobox').selectOption('manager')
    await form.getByRole('checkbox', { name: 'Pipeline', exact: true }).waitFor()
    assert.ok(await form.getByRole('checkbox', { name: 'Pipeline', exact: true }).isChecked())
  })
  await member('Morgan Pilot').getByText('Invites go to morgan@outside.test').waitFor()
  await button(member('Morgan Pilot'), 'Resend invite').click()
  await dialog(page, 'Invitation created').getByText('morgan@outside.test', { exact: true }).waitFor()
  const morganSecond = await inviteLink()
  assert.notEqual(morganFirst, morganSecond)
  await status(page, 'login', 401, { method: 'POST', data: { token: token(morganFirst), passphrase } })
  await teamAction('Morgan Pilot', 'Revoke invite')
  await member('Morgan Pilot').getByText('Invite revoked').waitFor()
  await status(page, 'login', 401, { method: 'POST', data: { token: token(morganSecond), passphrase } })
  // Simulate provider acceptance for the UI only. The local server has no provider credentials.
  const handoff = async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    const data = route.request().postDataJSON()
    assert.equal(data.destination, 'morgan@outside.test')
    const response = await route.fetch()
    const { id, expiresAt, destination } = await response.json()
    await route.fulfill({ response, json: { id, expiresAt, destination, delivery: 'accepted' } })
  }
  await page.route('**/api/invites', handoff)
  await button(member('Morgan Pilot'), 'Resend invite').click()
  const submitted = dialog(page, 'Invitation submitted')
  await submitted.getByText(/Cloudflare accepted/).waitFor()
  assert.equal(await submitted.getByLabel('Invite link').count(), 0)
  await button(submitted, 'Done').click()
  await page.unroute('**/api/invites', handoff)
  await button(member('Morgan Pilot'), 'Resend invite').click()
  const morganInvite = await inviteLink()

  const riley = await accept(rileyInvite)
  const morgan = await accept(morganInvite)
  await status(page, 'login', 401, { method: 'POST', data: { token: token(rileyInvite), passphrase } })
  const rileySnapshot = await (await status(riley, 'workspace', 200)).json()
  assert.deepEqual(rileySnapshot.workspace.members.find(({ id }) => id === rileySnapshot.memberId).access, [
    'Overview',
    'Inbox',
    'Files',
  ])
  assert.equal(rileySnapshot.workspace.members.find(({ name }) => name === 'Morgan Pilot').email, '')
  await status(riley, 'invites', 403)
  await status(morgan, 'invites', 403)
  await status(morgan, 'providers/status', 403)
  const unauthenticated = await newTab()
  await status(unauthenticated, 'workspace', 401)
  await status(unauthenticated, 'files', 401)
  await unauthenticated.close()
  await button(page, 'Refresh workspace').click()
  await member('Riley Pilot').getByText('Invite accepted').waitFor()
  await member('Morgan Pilot').getByText('Invite accepted').waitFor()
  await page.getByLabel('Search team').fill('manager')
  await member('Riley Pilot').waitFor({ state: 'hidden' })
  await member('Morgan Pilot').waitFor()
  await page.getByLabel('Search team').fill('')
  await page.setViewportSize(viewport)
  await noOverflow(page, 'Mobile Team')
  await page.setViewportSize({ width: 1440, height: 920 })
  await riley.goto(url + '/#Team')
  await riley.reload()
  await riley.locator('.welcome').waitFor()
  await button(riley, 'Open navigation').click()
  assert.equal(await button(riley.locator('nav'), 'Team').count(), 0)
  assert.equal(await button(riley.locator('nav'), 'Settings').count(), 0)
  assert.equal(await button(riley.locator('nav'), 'Calendar').count(), 0)
  await riley.keyboard.press('Escape')
  await button(riley, 'Close menu').waitFor({ state: 'hidden' })

  await section(riley, 'Files')
  await noOverflow(riley, 'Mobile Files')
  const privateName = 'riley-private.txt'
  const privateBody = 'employee-only material'
  const sharedName = 'riley-shared.txt'
  const sharedBody = 'shared pilot reference'
  await fileInput(riley).setInputFiles([payload('riley-1.txt', 'first'), payload('riley-2.txt', 'second')])
  await riley.getByText('2 files uploaded').waitFor()
  let interrupted = false
  await riley.route(
    '**/api/files/uploads/*/2',
    async (route) => {
      interrupted = true
      await route.abort('failed')
    },
    { times: 1 },
  )
  await riley.locator('.work-file-drop').evaluate((dropZone) => {
    const dataTransfer = new DataTransfer()
    dataTransfer.items.add(new File(['dropped fixture'], 'from-drop.txt', { type: 'text/plain' }))
    dataTransfer.items.add(new File([new Uint8Array(20 * 1024 ** 2 + 1)], 'oversized.bin'))
    dropZone.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer }))
  })
  await riley.getByRole('progressbar', { name: 'File upload progress' }).waitFor()
  await riley.getByText('from-drop.txt', { exact: true }).waitFor({ timeout: 30000 })
  await riley.getByText('oversized.bin', { exact: true }).waitFor()
  assert.equal(interrupted, true)
  assert.equal((await files(riley)).files.find((f) => f.name === 'oversized.bin').size, 20 * 1024 ** 2 + 1)
  await fileInput(riley).setInputFiles(payload(privateName, privateBody))
  await riley.getByText(privateName, { exact: true }).waitFor()
  await riley.getByLabel('Upload as').selectOption('shared')
  await fileInput(riley).setInputFiles(payload(sharedName, sharedBody))
  await riley.getByText(sharedName, { exact: true }).waitFor()
  await riley.getByLabel('Filter files by visibility').selectOption('shared')
  await riley.getByText(privateName, { exact: true }).waitFor({ state: 'hidden' })
  await riley.getByText(sharedName, { exact: true }).waitFor()
  await riley.getByLabel('Filter files by visibility').selectOption('all')
  await riley.getByLabel('Search files').fill('nobody-matches')
  await riley.getByText('No matching files').waitFor()
  await riley.getByLabel('Search files').fill('')
  const { files: entries } = await files(riley)
  const privateFile = entries.find(({ name }) => name === privateName)
  const sharedFile = entries.find(({ name }) => name === sharedName)
  assert.equal(privateFile.shared, false)
  assert.equal(sharedFile.shared, true)
  await status(page, 'files/' + privateFile.id, 404)
  await status(morgan, 'files/' + privateFile.id, 404)
  const linkPath = 'files/' + privateFile.id + '/link'
  await status(riley, linkPath, 201, { method: 'POST', data: { days: 7 } })
  await status(morgan, linkPath, 404)
  await status(page, linkPath, 404)
  const sharePath = 'files/' + privateFile.id + '/sharing'
  const access = dialog(riley, 'Share file')
  await button(riley, 'Share ' + privateName).click()
  await access.getByLabel('File access').selectOption('people')
  await access.getByLabel('Find teammates').fill('Morgan')
  await access.getByRole('checkbox', { name: /Morgan Pilot/ }).check()
  await noOverflow(riley, 'Mobile file sharing')
  await button(access, 'Save access').click()
  await access.waitFor({ state: 'hidden' })
  assert.equal((await files(morgan)).files.find((f) => f.id === privateFile.id).limited, true)
  await status(page, 'files/' + privateFile.id, 404)
  await status(morgan, sharePath, 404)
  await status(morgan, linkPath, 404)
  await status(morgan, sharePath, 404, { method: 'POST', data: { team: true, ids: [] } })
  await status(morgan, 'files/' + privateFile.id, 404, { method: 'DELETE' })
  await status(morgan, 'files/' + privateFile.id + '/replace', 404, { method: 'POST' })
  await morgan.reload()
  await section(morgan, 'Files')
  await button(morgan, 'Shared with me').click()
  await morgan.getByText(privateName, { exact: true }).waitFor()
  assert.equal((await readDownload(morgan, 'Download ' + privateName)).buffer.toString(), privateBody)
  assert.equal(await button(morgan, 'Share ' + privateName).count(), 0)
  assert.equal(await button(morgan, 'Copy link for ' + privateName).count(), 0)
  await button(riley, 'Share ' + privateName).click()
  await access.getByRole('checkbox', { name: /Morgan Pilot/ }).uncheck()
  await button(access, 'Make private').click()
  await access.waitFor({ state: 'hidden' })
  await status(morgan, 'files/' + privateFile.id, 404, { headers: { Range: 'bytes=0-4' } })
  assert.equal(
    (await files(morgan)).files.some((f) => f.id === privateFile.id),
    false,
  )
  await status(morgan, 'files/' + sharedFile.id, 404, { method: 'DELETE' })
  await morgan.reload()
  await section(morgan, 'Files')
  await morgan.getByText(sharedName, { exact: true }).waitFor()
  assert.equal(await morgan.getByText(privateName, { exact: true }).count(), 0)
  assert.equal(await button(morgan, 'Remove ' + sharedName).count(), 0)
  const downloaded = await readDownload(morgan, 'Download ' + sharedName)
  assert.equal(downloaded.name, sharedName)
  assert.equal(downloaded.buffer.toString(), sharedBody)
  const partial = await status(morgan, 'files/' + sharedFile.id, 206, { headers: { Range: 'bytes=0-5' } })
  assert.equal(await partial.text(), sharedBody.slice(0, 6))
  assert.equal(partial.headers()['content-range'], `bytes 0-5/${sharedBody.length}`)
  const head = await status(morgan, 'files/' + sharedFile.id, 200, { method: 'HEAD' })
  assert.equal(Number(head.headers()['content-length']), sharedBody.length)
  await status(morgan, 'files/' + sharedFile.id, 416, { headers: { Range: 'bytes=1000-' } })
  await morgan.setViewportSize({ width: 320, height: 700 })
  await noOverflow(morgan, 'Small-screen Files list')
  await morgan.setViewportSize(viewport)

  await button(riley, 'Remove ' + privateName).click()
  await button(dialog(riley, 'Remove file'), 'Cancel').click()
  await riley.getByText(privateName, { exact: true }).waitFor()
  await button(riley, 'Remove ' + privateName).click()
  await button(dialog(riley, 'Remove file'), 'Remove').click()
  await dialog(riley, 'Remove file').waitFor({ state: 'hidden' })
  await riley.getByText(privateName, { exact: true }).waitFor({ state: 'hidden' })
  await status(riley, 'files/' + privateFile.id, 404)

  await button(page, 'Refresh workspace').click()
  await editMember('Morgan Pilot', (form) => form.getByLabel('Storage quota (GiB)').fill('0.0009765625'))
  const upload = (name, size) => ({
    method: 'POST',
    multipart: { file: { name, mimeType: 'application/octet-stream', buffer: Buffer.alloc(size) } },
  })
  const results = await Promise.all(
    ['quota-one.bin', 'quota-two.bin'].map((name) =>
      morgan.request.fetch(url + '/api/files', upload(name, 600_000)),
    ),
  )
  assert.deepEqual(results.map((response) => response.status()).sort(), [201, 413])
  const quotaFile = (await results.find((response) => response.status() === 201).json()).file
  await status(morgan, 'files', 413, upload('quota-rejected.bin', 600_000))
  await status(morgan, 'files/' + quotaFile.id, 200, { method: 'DELETE' })
  await status(morgan, 'files', 413, upload('quota-in-trash.bin', 600_000))
  const recovery = 'drive?space=recovery'
  const trash = await (await status(morgan, recovery, 200)).json()
  const receipt = trash.items.find((item) => item.fileId === quotaFile.id)
  await status(morgan, recovery, 200, { method: 'POST', data: { action: 'purge', id: receipt.id } })
  await status(morgan, 'files', 201, upload('quota-reclaimed.bin', 600_000))
  await status(morgan, 'files', 415, { method: 'POST', data: { file: 'not multipart' } })

  const firstMail = signedMail(rileyEmail.toUpperCase(), 'Pilot message 01', 'Distinctive anchor text')
  await deliver(firstMail)
  await deliver(firstMail)
  await deliver({ ...firstMail, body: Buffer.from('Altered relay payload') }, 401)
  await deliver(
    signedMail(rileyEmail, 'Stale signature', 'Expired payload', String(Date.now() - 360_000)),
    401,
  )
  await deliver(signedMail(email('missing'), 'Unknown mailbox', 'No destination configured'), 404)
  for (let number = 2; number <= 32; number++) {
    await deliver(
      signedMail(rileyEmail, 'Pilot message ' + String(number).padStart(2, '0'), 'Synthetic fixture'),
    )
  }
  await deliver(signedMail(morganEmail, 'Morgan private mail', 'Only Morgan can see this'))
  const firstPage = await (await status(riley, 'mail', 200)).json()
  assert.equal(firstPage.messages.length, 30)
  assert.equal(firstPage.unread, 32)
  assert.ok(firstPage.next)
  const secondPage = await (await status(riley, 'mail?before=' + firstPage.next, 200)).json()
  assert.deepEqual(
    secondPage.messages.map(({ subject }) => subject),
    ['Pilot message 02', 'Pilot message 01'],
  )
  assert.equal(secondPage.next, null)
  assert.equal(new Set([...firstPage.messages, ...secondPage.messages].map(({ id }) => id)).size, 32)
  const original = secondPage.messages[1].fileIds[0]
  await status(morgan, 'files/' + original, 404)
  await status(page, 'files/' + original, 404)
  await status(morgan, 'mail', 404, { method: 'POST', data: { id: original, read: true } })
  const morganMailbox = await (await status(morgan, 'mail', 200)).json()
  assert.deepEqual(
    morganMailbox.messages.map(({ subject }) => subject),
    ['Morgan private mail'],
  )
  const invalidFilter = new URLSearchParams({ folder: 'invalid' })
  await status(riley, 'mail?' + invalidFilter, 400)
  const fieldBoundary = new URLSearchParams({ search: rileyEmail + ' pilot message' })
  const boundaryResults = await (await status(riley, 'mail?' + fieldBoundary, 200)).json()
  assert.deepEqual(
    boundaryResults.messages.map(({ subject }) => subject),
    [],
  )

  await section(riley, 'Inbox')
  const mailRow = (subject) => riley.locator('.work-inbox-row').filter({ hasText: subject })
  await mailRow('Pilot message 32').waitFor()
  await noOverflow(riley, 'Mobile Inbox')
  await button(riley, 'Older').click()
  await mailRow('Pilot message 02').waitFor()
  await riley.getByText('Page 2', { exact: true }).waitFor()
  assert.ok(await button(riley, 'Older').isDisabled())
  await button(riley, 'Newer').click()
  await mailRow('Pilot message 32').waitFor()
  assert.equal(await button(riley, 'Connect accounts').count(), 0)
  await button(riley, 'Texts').click()
  await riley.getByText('No texts yet').waitFor()
  await button(riley, 'Email').click()
  await riley.getByLabel('Search messages').fill('distinctive anchor')
  await mailRow('Pilot message 01').click()
  await heading(riley, 'Pilot message 01').waitFor()
  await riley.getByText('Distinctive anchor text', { exact: true }).last().waitFor()
  const originalDownload = await readDownload(riley, 'Original email')
  assert.equal(originalDownload.name, 'original-message.eml')
  assert.deepEqual(originalDownload.buffer, firstMail.body)
  await button(riley, 'Reply').click()
  const reply = dialog(riley, 'Reply to message')
  assert.equal(await reply.getByLabel('To', { exact: true }).inputValue(), email('synthetic-sender'))
  assert.equal(await reply.getByLabel('Subject').inputValue(), 'Re: Pilot message 01')
  assert.ok(await button(reply, 'Send email').isDisabled())
  await button(reply, 'Cancel').click()
  await button(riley, 'Mark unread').waitFor()
  const unread = await (await status(riley, 'mail/count', 200)).json()
  assert.equal(unread.unread, 31)
  await button(riley, 'Back to messages').click()
  await riley.getByLabel('Search messages').fill('')
  // Hold the new folder response so the previous folder cannot pass as a fresh result.
  const gate = Promise.withResolvers()
  const reading = (u) => u.pathname === '/api/mail' && u.searchParams.get('folder') === 'read'
  await riley.route(
    reading,
    async (route) => {
      await gate.promise
      await route.continue()
    },
    { times: 1 },
  )
  try {
    await Promise.all([
      riley.waitForRequest((request) => reading(new URL(request.url()))),
      riley.getByLabel('Filter inbox').selectOption('read'),
    ])
    assert.equal(await riley.locator('.work-inbox-row').count(), 0)
  } finally {
    gate.resolve()
  }
  await mailRow('Pilot message 01').click()
  await heading(riley, 'Pilot message 01').waitFor()
  const read = await (await status(riley, 'mail?folder=read', 200)).json()
  assert.deepEqual(
    read.messages.map(({ id }) => id),
    [original],
  )
  await button(riley, 'Mark unread').click()
  await riley.getByText('No read messages', { exact: true }).waitFor()
  await heading(riley, 'Pilot message 01').waitFor({ state: 'hidden' })
  await button(riley, 'Mail folders').click()
  await button(riley, 'Sent').click()
  await riley.getByText('No sent messages').waitFor()
  await button(riley, 'Compose').click()
  const compose = dialog(riley, 'Compose email')
  assert.ok(await button(compose, 'Send email').isDisabled())
  await compose.getByText(/Ask an administrator to configure/).waitFor()
  await button(compose, 'Cancel').click()
  await section(riley, 'Files')
  const rileyUsage = (await files(riley)).usedBytes
  assert.ok(rileyUsage > sharedBody.length)
  const usageMiB = (rileyUsage / 1024 ** 2).toLocaleString(undefined, { maximumFractionDigits: 1 })
  await riley.getByText(new RegExp(`${usageMiB.replace('.', '\\.')} MiB of 5 GiB used`)).waitFor()
  assert.equal(await riley.getByText('original-message.eml', { exact: true }).count(), 0)

  await button(page, 'Refresh workspace').click()
  await editMember('Morgan Pilot', (form) => form.getByLabel('Storage quota (GiB)').fill('0'))
  await deliver(signedMail(morganEmail, 'Full mailbox', 'This delivery exceeds the storage quota'), 413)
  await editMember('Riley Pilot', (form) =>
    form.getByRole('checkbox', { name: 'Files', exact: true }).uncheck(),
  )
  await status(riley, 'files/' + original, 200)
  await status(riley, 'files/' + sharedFile.id, 404)
  await status(riley, 'files', 403, upload('denied.bin', 1))
  await editMember('Riley Pilot', async (form) => {
    await form.getByRole('checkbox', { name: 'Inbox', exact: true }).uncheck()
    await form.getByRole('checkbox', { name: 'Calendar', exact: true }).check()
  })
  await status(riley, 'mail', 403)
  await status(riley, 'files/' + original, 404)
  await deliver(signedMail(rileyEmail, 'Access removed', 'No Inbox grant'), 404)
  await riley.reload()
  await section(riley, 'Calendar')
  await button(riley, 'Open navigation').click()
  assert.equal(await button(riley.locator('nav'), 'Files').count(), 0)

  const rileySecondSession = await newTab()
  await signIn(rileySecondSession, rileyEmail)
  await teamAction('Riley Pilot', 'Revoke sessions')
  await status(riley, 'workspace', 401)
  await status(rileySecondSession, 'workspace', 401)
  await riley.setViewportSize({ width: 1440, height: 920 })
  await button(riley, 'Refresh workspace').click()
  await heading(riley, 'Welcome back').waitFor()
  await riley.locator('.shell').waitFor({ state: 'hidden' })
  await signIn(riley, rileyEmail)
  await teamAction('Riley Pilot', 'Suspend access')
  await member('Riley Pilot').getByText('Suspended').waitFor()
  await status(riley, 'workspace', 401)
  await status(page, 'login', 401, { method: 'POST', data: { email: rileyEmail, passphrase } })
  await teamAction('Riley Pilot', 'Restore access', false)
  await member('Riley Pilot').getByText('Active').waitFor()
  await signIn(riley, rileyEmail)
  await button(member('Riley Pilot'), 'Resend invite').click()
  const beforeAddressChange = await inviteLink()
  const newAddress = email('riley-new')
  await editMember('Riley Pilot', (form) => form.getByLabel('Email', { exact: true }).fill(newAddress))
  await member('Riley Pilot').getByText('Invite revoked').waitFor()
  await status(riley, 'workspace', 401)
  await status(page, 'login', 401, {
    method: 'POST',
    data: { token: token(beforeAddressChange), passphrase },
  })
  await status(page, 'login', 401, { method: 'POST', data: { email: newAddress, passphrase } })
  await button(member('Riley Pilot'), 'Resend invite').click()
  const afterAddressChange = await inviteLink()
  await riley.close()
  const restoredRiley = await accept(afterAddressChange)
  const restoredSnapshot = await (await status(restoredRiley, 'workspace', 200)).json()
  assert.equal(restoredSnapshot.memberId, rileySnapshot.memberId)
  assert.equal(
    restoredSnapshot.workspace.members.find(({ id }) => id === restoredSnapshot.memberId).email,
    newAddress,
  )
  await status(morgan, 'workspace', 200)
  await restoredRiley.setViewportSize({ width: 1440, height: 920 })
  await restoredRiley.locator('.account').click()
  await button(dialog(restoredRiley, 'Riley Pilot'), 'Sign out').click()
  await heading(restoredRiley, 'Welcome back').waitFor()
  await status(restoredRiley, 'workspace', 401)
  assert.deepEqual(errors, [])
  console.log(
    'Passed guided setup, Team onboarding and invitation lifecycle, permission and session changes, private/shared files, quota contention, and mobile inbox with 32 signed synthetic messages.',
  )
} finally {
  await stop()
}
