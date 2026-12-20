import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { startPilot } from './pilot-lib.mjs'

const { page, browser, url, admin, stop } = await startPilot()
const errors = []
const watch = (tab) => tab.on('pageerror', (error) => errors.push(error.message))
watch(page)
const files = url + '/api/files'
const editor = (kind, id) => url + '/#office/' + kind + (id ? '/' + id : '')
const field = (name, tab = page) => tab.getByLabel(name, { exact: true })
const click = (name, tab = page) => tab.getByRole('button', { name, exact: true }).click()
const status = (message, tab = page) => tab.getByRole('status').filter({ hasText: message }).waitFor()
const replace = (id) => files + '/' + id + '/replace'

async function save(tab, id, button) {
  const [response] = await Promise.all([
    tab.waitForResponse(id ? replace(id) : files),
    button ? click(button, tab) : tab.keyboard.press('Control+s'),
  ])
  assert.equal(response.status(), id ? 200 : 201)
  const result = await response.json()
  await status('Saved in Files', tab)
  if (id) assert.equal(result.file.id, id)
  assert.equal(tab.url(), editor(result.file.name.slice(-4), result.file.id))
  return result
}

async function storedDocument(id) {
  const response = await page.request.get(files + '/' + id)
  assert.equal(response.status(), 200)
  return response.body()
}

async function checkFit() {
  for (const [width, height] of [
    [1440, 840],
    [375, 812],
    [320, 600],
  ]) {
    await page.setViewportSize({ width, height })
    const sizes = await page.evaluate(() => {
      const viewport = document.querySelector('.office-grid,.office-viewport')
      return [
        document.documentElement.scrollWidth,
        document.documentElement.scrollHeight,
        viewport.clientHeight,
      ]
    })
    assert.ok(
      sizes[0] <= width && sizes[1] <= height && sizes[2] >= height * 0.45,
      'Overflow at ' + width + ': ' + sizes,
    )
  }
  await page.setViewportSize({ width: 1440, height: 840 })
}

async function joinTeam() {
  const { workspace, revision } = await (await page.request.get(url + '/api/workspace')).json()
  const memberId = crypto.randomUUID()
  workspace.members.push({
    id: memberId,
    name: 'Taylor Pilot',
    email: 'taylor@example.org',
    role: 'member',
    quotaGB: 1,
    access: ['Overview', 'Files'],
    active: true,
  })
  assert.ok((await page.request.put(url + '/api/workspace', { data: { workspace, revision } })).ok())
  const invite = await page.request.post(url + '/api/invites', { data: { memberId } })
  assert.ok(invite.ok())
  const guest = await browser.newPage()
  watch(guest)
  await guest.goto(url + '/#invite=' + (await invite.json()).token)
  await field('Passphrase', guest).fill('synthetic-office-passphrase')
  await click('Accept invitation', guest)
  await guest.locator('.welcome').waitFor()
  return { guest, memberId }
}

try {
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.welcome').waitFor()
  const { guest, memberId } = await joinTeam()
  await page.goto(editor('docx'))
  const body = field('Document body')
  await field('File name').fill('Quarterly notes')
  await body.fill('Review expenses')
  await checkFit()
  await click('Files')
  await click('Keep editing')
  const { file: original } = await save(page)
  assert.equal(original.name, 'Quarterly notes.docx')
  assert.equal(original.shared, false)
  assert.equal(await page.getByRole('dialog').count(), 0)
  const firstVersion = await storedDocument(original.id)
  assert.ok(firstVersion.includes('Review expenses'))
  await body.fill('Updated plan')
  const updated = await save(page, original.id)
  await page.reload()
  assert.equal(await body.innerText(), 'Updated plan')

  // Another writer restores the first document while this editor still has the newer draft open.
  const concurrent = await page.request.post(replace(original.id), {
    multipart: {
      file: { name: original.name, mimeType: original.type, buffer: firstVersion },
      expectedVersion: updated.fileVersion,
    },
  })
  assert.equal(concurrent.status(), 200)
  await body.fill('Offline changes')
  const [conflict] = await Promise.all([page.waitForResponse(replace(original.id)), click('Save')])
  assert.equal(conflict.status(), 409)
  await page.getByRole('alert').filter({ hasText: 'Save a copy' }).waitFor()
  assert.equal(await body.innerText(), 'Offline changes')
  assert.equal(await field('Autosave').isChecked(), false)
  await click('Save a copy')
  await field('Copy name').fill('Recovered notes')
  const { file: copy } = await save(page, undefined, 'Create private copy')
  assert.notEqual(copy.id, original.id)
  assert.equal(copy.name, 'Recovered notes.docx')
  assert.equal(copy.shared, false)
  assert.deepEqual(await storedDocument(original.id), firstVersion)
  assert.ok((await storedDocument(copy.id)).includes('Offline changes'))
  assert.equal((await guest.request.get(files + '/' + copy.id)).status(), 404)

  await body.fill('Before save')
  const [prompt] = await Promise.all([
    page.waitForEvent('dialog').then(async (dialog) => {
      await dialog.dismiss()
      return dialog.message()
    }),
    page.evaluate(() => {
      location.hash = '#Files'
    }),
  ])
  assert.equal(prompt, 'Discard unsaved changes?')
  await page.waitForURL(editor('docx', copy.id))
  assert.equal(await body.innerText(), 'Before save')

  // Pause only transmission; the original multipart request and real response pass through unchanged.
  const release = Promise.withResolvers()
  await page.route(
    replace(copy.id),
    async (route) => {
      await release.promise
      await route.continue()
    },
    { times: 1 },
  )
  const pending = page.waitForResponse(replace(copy.id))
  try {
    await click('Save')
    await status('Saving…')
    await body.fill('Typed during save')
  } finally {
    release.resolve()
  }
  assert.equal((await pending).status(), 200)
  await status('Unsaved changes')
  assert.equal(await body.innerText(), 'Typed during save')
  assert.ok((await storedDocument(copy.id)).includes('Before save'))
  await save(page, copy.id, 'Save')
  await page.reload()
  assert.equal(await body.innerText(), 'Typed during save')
  await click('Files')
  for (const file of [original, copy]) {
    const link = page.getByRole('link', { name: 'Open ' + file.name + ' in a new tab', exact: true })
    assert.equal(new URL(await link.getAttribute('href'), page.url()).href, editor('docx', file.id))
  }

  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto(editor('xlsx'))
  await page.locator('html[data-theme="dark"]').waitFor()
  await click('Example budget')
  await field('Save visibility').selectOption('shared')
  const { file: sheet } = await save(page, undefined, 'Save to Files')
  assert.equal(sheet.shared, true)
  await checkFit()
  assert.equal(await field('D5').inputValue(), '2850')
  await field('C3').fill('1000')
  await save(page, sheet.id)
  await page.reload()
  assert.equal(await field('D5').inputValue(), '2800')

  await guest.goto(page.url())
  await guest.getByText('Your edits save as a private copy.').waitFor()
  await field('C3', guest).fill('800')
  const { file: privateSheet } = await save(guest)
  assert.notEqual(privateSheet.id, sheet.id)
  assert.equal(privateSheet.ownerId, memberId)
  assert.equal(privateSheet.shared, false)
  await guest.reload()
  assert.equal(await field('D5', guest).inputValue(), '3000')
  assert.equal((await page.request.get(files + '/' + privateSheet.id)).status(), 404)
  await page.reload()
  assert.equal(await field('D5').inputValue(), '2800')
  await guest.goto(editor('docx', sheet.id))
  await guest.getByRole('alert').filter({ hasText: 'use the right editor' }).waitFor()

  const sample = await browser.newPage()
  watch(sample)
  const sampleRequests = []
  sample.on('request', (request) => {
    if (request.url().startsWith(files)) sampleRequests.push(request.url())
  })
  await sample.goto(url + '/?login')
  await click('Explore with sample data', sample)
  await sample.locator('.shell').waitFor()
  await sample.goto(editor('docx'))
  await sample.getByText('Sample workspace. Download to keep your work.').waitFor()
  await field('Document body', sample).fill('Sample copy')
  const [download] = await Promise.all([sample.waitForEvent('download'), sample.keyboard.press('Control+s')])
  assert.equal(download.suggestedFilename(), 'Untitled document.docx')
  assert.ok((await readFile(await download.path())).includes('Sample copy'))
  assert.deepEqual(sampleRequests, [])
  assert.deepEqual(errors, [])
  console.log(
    'Passed full-page editing, conflict recovery, in-flight edits, shared and private files, mobile layouts and sample export.',
  )
} finally {
  await stop()
}
