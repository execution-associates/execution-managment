import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { navigateTo, startPilot } from './pilot-lib.mjs'
const { page, url, admin, stop } = await startPilot()
const errors = []
function watch(tab) {
  tab.setDefaultTimeout(6500)
  tab.on('pageerror', (error) => errors.push(error.message))
}
watch(page)
page.context().on('page', watch)
const click = (name) => page.getByRole('button', { name, exact: true }).click()
const openTab = async (link) => {
  const [tab] = await Promise.all([page.context().waitForEvent('page', { timeout: 7000 }), link.click()])
  await tab.locator('.office-page').waitFor()
  assert.equal(await tab.getByRole('dialog').count(), 0)
  return tab
}
const save = async (tab, status = 200) => {
  const response = tab.waitForResponse(
    (r) => r.url().includes('/api/files') && r.request().method() === 'POST',
  )
  await tab.keyboard.press('Control+s')
  const r = await response
  assert.equal(r.status(), status, status === r.status() ? '' : await r.text())
  if (r.ok()) await tab.getByText('Saved in Files', { exact: true }).waitFor()
}
// FileList is populated only on drop for a drag coming from the OS.
async function dropVideo(target, name, hint) {
  const before = page.url()
  const canceled = await target.evaluate((element) => {
    const dataTransfer = new DataTransfer()
    dataTransfer.items.add(new File([''], 'clip.mp4', { type: 'video/mp4' }))
    return !element.dispatchEvent(
      new DragEvent('dragover', { dataTransfer, bubbles: true, cancelable: true }),
    )
  })
  assert(canceled, 'The browser must not handle file drags')
  if (hint) await page.locator('.drive-drop-hint').filter({ hasText: hint }).waitFor()
  assert(
    await target.evaluate((element, name) => {
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(new File(['synthetic video'], name, { type: 'video/mp4' }))
      return !element.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }))
    }, name),
    'The browser must not open a dropped file',
  )
  await page.locator('.drive-drop-hint').waitFor({ state: 'hidden' })
  assert.equal(page.url(), before)
}
async function verifyDrops() {
  const posts = []
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/api/files' && r.method() === 'POST') posts.push(r)
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const clip = (name) => button('Remove ' + name)
  const newFolder = async (name) => {
    await click('New folder')
    await page.getByLabel('Folder name').fill(name)
    await page.getByRole('dialog').getByRole('button', { name: 'Create', exact: true }).click()
    await button('Open folder ' + name).waitFor()
  }
  await dropVideo(page.getByText('Team.txt', { exact: true }), 'team.mp4', 'Team launch · Team shared')
  await clip('team.mp4').waitFor()
  await click('My Drive')
  await newFolder('Videos')
  await click('Open folder Videos')
  await dropVideo(page.locator('.work-empty p'), 'empty.mp4', 'Videos · Private')
  await clip('empty.mp4').waitFor()
  await dropVideo(page.locator('.drive-table tbody tr').first(), 'list.mp4', 'Videos · Private')
  await clip('list.mp4').waitFor()
  await dropVideo(page.locator('.drive-page'), 'outside-strip.mp4', 'Videos · Private')
  await clip('outside-strip.mp4').waitFor()
  await newFolder('Clips')
  const clips = button('Open folder Clips')
  await dropVideo(clips, 'row.mp4', 'Clips · Private')
  await button('Upload files').waitFor()
  await page.locator('.drive-table tr').filter({ hasText: 'list.mp4' }).dragTo(clips)
  await clip('list.mp4').waitFor({ state: 'hidden' })
  await click('Grid view')
  await dropVideo(clips, 'grid.mp4', 'Clips · Private')
  await button('Upload files').waitFor()
  await clips.click()
  for (const name of ['list.mp4', 'row.mp4', 'grid.mp4']) await clip(name).waitFor()
  await click('Trash')
  const trash = page.getByRole('dialog', { name: 'Trash' })
  await dropVideo(trash.locator('.drive-recovery'), 'trash.mp4')
  await trash.getByText(/Trash does not accept uploads/).waitFor()
  await trash.getByRole('button', { name: 'Close', exact: true }).click()
  await click('Shared with me')
  await dropVideo(page.locator('.drive-main'), 'received.mp4', 'does not accept uploads')
  await navigateTo(page, 'Contacts')
  await dropVideo(page.locator('main'), 'missed.mp4')
  assert.equal(posts.length, 6)
  const files = (await (await page.request.get(url + '/api/files')).json()).files
  const drive = await (await page.request.get(url + '/api/drive')).json()
  const videos = files.filter((f) => f.name.endsWith('.mp4'))
  assert.equal(videos.length, 6)
  for (const f of videos) {
    assert.equal(f.shared, f.name === 'team.mp4')
    if (f.shared) continue
    const folder = drive.items.find((item) => item.fileId === f.id)?.folderId
    const expected = ['list.mp4', 'row.mp4', 'grid.mp4'].includes(f.name) ? 'Clips' : 'Videos'
    assert.equal(drive.folders.find((f) => f.id === folder)?.name, expected)
  }
}
async function verifyPlayback() {
  // Three seconds of ffmpeg testsrc2, 96x54 at 8 fps, VP8. No user media or OS clipboard.
  const buffer = readFileSync(new URL('./fixtures/drive-seek.webm', import.meta.url))
  const stub = () =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (s) => {
          window.lastCopy = s
        },
      },
    })
  await page.addInitScript(stub)
  await page.evaluate(stub)
  await navigateTo(page, 'Files')
  await click('List view')
  const blank = await page
    .context()
    .browser()
    .newPage({ viewport: { width: 260, height: 100 } })
  await blank.setContent('<h1>PDF test</h1>')
  const pdf = await blank.pdf()
  const image = await blank.screenshot()
  await blank.close()
  // One second of silent, mono, 8-bit PCM.
  const wav = Buffer.alloc(8044, 128)
  wav.write('RIFF')
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(8000, 24)
  wav.writeUInt32LE(8000, 28)
  wav.writeUInt16LE(1, 32)
  wav.writeUInt16LE(8, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(8000, 40)
  await page.getByLabel('Choose files to upload').setInputFiles([
    { name: 'Paper.pdf', mimeType: 'application/pdf', buffer: pdf },
    { name: 'Photo.png', mimeType: 'image/png', buffer: image },
    { name: 'Silence.wav', mimeType: 'audio/x-wav', buffer: wav },
    { name: 'Preview.webm', mimeType: 'video/webm', buffer },
  ])
  await page.getByRole('button', { name: 'Preview Preview.webm' }).waitFor()
  const quick = page.getByRole('dialog', { name: 'Copy link', exact: true })
  const closeLink = () => quick.getByRole('button', { name: 'Close', exact: true }).click()
  const copied = async () => {
    await quick.getByText('Link copied', { exact: true }).waitFor()
    const value = await quick.getByLabel('Public link address').inputValue()
    assert.ok(await page.evaluate((s) => window.lastCopy === s, value))
    await page.evaluate(() => {
      window.lastCopy = ''
    })
    return value
  }
  const seek = async (tab, autoplay) => {
    const player = tab.locator('video')
    await player.waitFor()
    if (!autoplay) await player.evaluate((v) => v.play())
    await tab.waitForFunction(() => document.querySelector('video')?.currentTime > 0, null, { timeout: 5500 })
    assert.ok(
      await player.evaluate((v) => {
        v.pause()
        v.currentTime = 1.5
        return v.controls && v.duration >= 2.9 && typeof v.requestFullscreen === 'function'
      }),
    )
    await tab.waitForFunction(
      () => {
        const v = document.querySelector('video')
        return v && !v.seeking && Math.abs(v.currentTime - 1.5) < 0.1
      },
      null,
      { timeout: 4500 },
    )
  }
  let address
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 820 })
    await click(width === 390 ? 'Grid view' : 'List view')
    await click('Preview Photo.png')
    await page.locator('.file-preview-stage[aria-busy=false] img').waitFor()
    await click('Close preview')
    await click('Preview Silence.wav')
    await page.locator('.file-preview-stage[aria-busy=false] audio').waitFor()
    await click('Close preview')
    await click('Preview Paper.pdf')
    if (!(await page.evaluate(() => navigator.pdfViewerEnabled))) {
      await page.getByText(/browser cannot show PDFs/).waitFor()
    } else if (width === 390) {
      await page.getByRole('link', { name: 'Open PDF in a new tab' }).waitFor()
    } else {
      await page.locator('.file-preview-stage[aria-busy=false] iframe').waitFor()
    }
    await click('Close preview')
    await click('Preview Preview.webm')
    await seek(page, true)
    assert.ok(
      await page
        .locator('video')
        .evaluate((v) => v.playsInline && v.getBoundingClientRect().right <= innerWidth),
    )
    const [download] = await Promise.all([page.waitForEvent('download'), click('Download')])
    assert.equal(download.suggestedFilename(), 'Preview.webm')
    await click('Copy link')
    if (!address) await click('Create link')
    const current = await copied()
    if (address) assert.ok(current === address)
    address = current
    await closeLink()
    await click('Close preview')
    await page.reload()
    if (width === 1366) {
      // Emulate an older digest-only address. The save goes to the real fixture server.
      await page.route(
        '**/api/files/*/link',
        async (route) => {
          const response = await route.fetch()
          const { link } = await response.json()
          await route.fulfill({ response, json: { link } })
        },
        { times: 1 },
      )
      await click('Copy link for Preview.webm')
      await quick.getByLabel('Existing public link').fill(address)
      await click('Save existing link')
      assert.ok((await copied()) === address)
      await closeLink()
      await page.route(
        '**/api/files/*/link',
        (route) => route.fulfill({ status: 503, json: { error: 'Offline' } }),
        { times: 1 },
      )
      await click('Copy link for Preview.webm')
      await click('Try again')
      await quick.getByLabel('Public link address').waitFor()
      assert.ok(await page.evaluate(() => !window.lastCopy))
      await closeLink()
    }
    await click('Copy link for Preview.webm')
    assert.ok((await copied()) === address)
    await click('Replace link')
    await quick.getByText(/immediately stops/).waitFor()
    await click('Keep existing link')
    await closeLink()
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    const visitor = await page
      .context()
      .browser()
      .newContext({ viewport: { width, height: 820 } })
    const guest = await visitor.newPage()
    assert.equal((await guest.goto(address)).status(), 200)
    await seek(guest, false)
    const range = () => visitor.request.get(address + '/file', { headers: { Range: 'bytes=20-99' } })
    assert.equal((await range()).status(), 206)
    if (width === 390) {
      await click('Copy link for Preview.webm')
      await click('Turn off link')
      await quick.getByRole('button', { name: 'Create link' }).waitFor()
      assert.equal((await range()).status(), 404)
      assert.equal((await guest.reload()).status(), 404)
    }
    await visitor.close()
  }
}
try {
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.welcome').waitFor()
  await navigateTo(page, 'Files')
  for (const kind of ['document', 'spreadsheet']) {
    const doc = kind === 'document',
      file = doc ? 'Budget.docx' : 'Payments.xlsx'
    const tab = await openTab(page.getByRole('link', { name: 'New ' + kind + ' in a new tab' }))
    await tab.getByLabel('File name', { exact: true }).fill(file.slice(0, -5))
    const editor = tab.getByLabel(doc ? 'Document body' : 'A1', { exact: true })
    await editor.fill(doc ? 'One' : '123')
    await save(tab, 201)
    const address = tab.url()
    assert.match(address, doc ? /#office\/docx\/.+/ : /#office\/xlsx\/.+/)
    await page.reload()
    const other = await openTab(page.getByRole('link', { name: 'Open ' + file + ' in a new tab' }))
    assert.equal(other.url(), address)
    const stale = other.getByLabel(doc ? 'Document body' : 'A1', { exact: true })
    await stale.fill(doc ? 'Another version' : '777')
    await editor.fill(doc ? 'Two' : '456')
    await save(tab)
    assert.equal(tab.url(), address)
    await save(other, 409)
    await other.getByText(/workspace changed/).waitFor()
    assert.equal(doc ? await stale.innerText() : await stale.inputValue(), doc ? 'Another version' : '777')
    await other.close()
    await tab.reload()
    assert.equal(doc ? await editor.innerText() : await editor.inputValue(), doc ? 'Two' : '456')
    const autosaved = tab.waitForResponse((r) => r.url().endsWith('/replace') && r.status() === 200)
    await editor.fill(doc ? 'Automatically saved' : '789')
    await autosaved
    await tab.getByText('Saved in Files', { exact: true }).waitFor()
    await tab.reload()
    assert.equal(
      doc ? await editor.innerText() : await editor.inputValue(),
      doc ? 'Automatically saved' : '789',
    )
    await tab.getByRole('button', { name: 'Version history' }).click()
    await tab.getByRole('button', { name: 'Recover as copy' }).first().waitFor()
    await tab.getByRole('button', { name: 'Close', exact: true }).click()
    await tab.setViewportSize({ width: 375, height: 812 })
    assert.ok(
      await tab.locator('.office-page').evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
    )
    await tab.close()
  }
  await page.reload()
  const files = (await (await page.request.get(url + '/api/files')).json()).files
  assert.equal(files.length, 2)
  await click('New folder')
  await page.getByLabel('Folder name').fill('Finance')
  await page.getByRole('dialog').getByRole('button', { name: 'Create', exact: true }).click()
  await page.getByRole('button', { name: 'Open folder Finance' }).waitFor()
  await click('Star Payments.xlsx')
  await page.getByRole('button', { name: 'Unstar Payments.xlsx' }).waitFor()
  await click('More actions for Payments.xlsx')
  await page.getByRole('menuitem', { name: /Move to/ }).click()
  await page.getByRole('radio', { name: 'Finance' }).check()
  await click('Move here')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await page.reload()
  await click('Open folder Finance')
  await page.getByRole('button', { name: 'Unstar Payments.xlsx' }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Star Budget.docx' }).count(), 0)
  await click('Remove Payments.xlsx')
  await click('Remove')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.equal((await (await page.request.get(url + '/api/files')).json()).files.length, 1)
  const nested = await openTab(page.getByRole('link', { name: 'New document in a new tab' }))
  await nested.getByLabel('File name', { exact: true }).fill('Ledger')
  await nested.getByLabel('Document body').fill('In Finance')
  await save(nested, 201)
  await nested.close()
  await page.reload()
  await click('Open folder Finance')
  await page.getByRole('link', { name: 'Open Ledger.docx in a new tab' }).waitFor()
  await click('Trash')
  await click('Restore')
  await page.getByText(/Restored Payments.xlsx privately/).waitFor()
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
  await click('Shared')
  await click('New folder')
  await page.getByLabel('Folder name').fill('Team launch')
  await page.getByRole('dialog').getByRole('button', { name: 'Create', exact: true }).click()
  await click('Open folder Team launch')
  const upload = page.waitForEvent('filechooser')
  await click('Upload shared files')
  await (await upload).setFiles({ name: 'Team.txt', mimeType: 'text/plain', buffer: Buffer.from('ok') })
  await page.getByRole('button', { name: 'Remove Team.txt' }).waitFor()
  await page.reload()
  await click('Shared')
  await click('Open folder Team launch')
  await page.getByRole('button', { name: 'Remove Team.txt' }).waitFor()
  await click('Share Team.txt')
  await click('Create link')
  const address = await page.getByLabel('Public link address').inputValue()
  await page.getByText(/without signing in. It stops working on/).waitFor()
  const visitor = await page.context().browser().newContext()
  const guest = await visitor.newPage()
  assert.equal((await guest.goto(address)).status(), 200)
  await guest.getByRole('heading', { name: 'Team.txt' }).waitFor()
  const [download] = await Promise.all([
    guest.waitForEvent('download'),
    guest.getByRole('link', { name: 'Download' }).click(),
  ])
  assert.equal(download.suggestedFilename(), 'Team.txt')
  await click('Turn off link')
  await page.getByRole('button', { name: 'Create link' }).waitFor()
  assert.equal((await guest.reload()).status(), 404)
  await guest.getByText('This link is no longer available').waitFor()
  await visitor.close()
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
  await verifyDrops()
  await verifyPlayback()
  assert.deepEqual(errors, [])
  console.log(
    'Passed editor tabs, direct links, autosave, history, conflicts, mobile width, personal and shared folders, uploads, stars, moves, trash, restore, file drops, playback, seeking and copyable public links.',
  )
} finally {
  await stop()
}
