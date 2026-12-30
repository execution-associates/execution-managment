// Intercepted browser pilot. No server, accounts, credentials or real files.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'

const { outputFiles } = await build({
  stdin: {
    loader: 'tsx',
    resolveDir: process.cwd(),
    contents: `
      import { createRoot } from 'react-dom/client'
      import './src/app.css'
      import './src/shell.css'
      import OfficePage from './src/modules/OfficePage'
      const [,kind,fileId] = location.hash.split('/')
      window.events = []
      const navigate = () => {
        if (!window.dispatchEvent(new Event('office-before-navigate', { cancelable: true }))) return
        window.events.push(location.href)
      }
      window.addEventListener('popstate',navigate)
      window.addEventListener('hashchange',navigate)
      createRoot(document.body).render(<OfficePage kind={kind} fileId={fileId}
        data={{files: window.seed.files}} me={{id: window.seed.member}}
        revision={window.seed.revision} demo={window.seed.demo} refresh={async () => {}}
        go={section => history.pushState(null, '', '#' + section)} />)
    `,
  },
  bundle: true,
  jsx: 'automatic',
  write: false,
  outdir: 'build',
  define: { 'process.env.NODE_ENV': '"production"' },
  external: ['/*.webp', '/*.png'],
})

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH })
try {
  const page = await browser.newPage()
  page.setDefaultTimeout(6000)
  let member = 'alex',
    revision = 5,
    demo = false,
    hold
  const files = new Map(),
    contents = new Map(),
    errors = [],
    saves = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', async (route) => {
    const request = route.request()
    const { origin, pathname } = new URL(request.url())
    if (origin === 'https://crm.example') {
      if (pathname === '/') {
        const seed = JSON.stringify({ member, revision, demo, files: [...files.values()] })
        return route.fulfill({
          contentType: 'text/html',
          body:
            '<!doctype html><link rel="stylesheet" href="/style.css"><body><script>window.seed=' +
            seed +
            '</script><script src="/index.js"></script>',
        })
      }
      if (pathname === '/style.css' || pathname === '/index.js') {
        const css = pathname.endsWith('.css')
        return route.fulfill({
          contentType: css ? 'text/css' : 'text/javascript',
          body: outputFiles.find((f) => f.path.endsWith(css ? '.css' : '.js')).text,
        })
      }
      if (pathname === '/mark.png' || pathname === '/favicon.ico') return route.fulfill({ status: 204 })
      if (pathname.startsWith('/api/files') && !demo) {
        if (request.method() === 'GET' && pathname === '/api/files') {
          const file = files.get(new URL(request.url()).searchParams.get('id'))
          if (file && (file.ownerId === member || file.shared)) return route.fulfill({ json: { file } })
          return route.fulfill({ status: 404, json: { error: 'File unavailable' } })
        }
        const id = pathname.split('/')[3]
        if (request.method() === 'GET' && contents.has(id)) return route.fulfill({ body: contents.get(id) })
        if (
          request.method() === 'POST' &&
          (pathname === '/api/files' || pathname === '/api/files/' + id + '/replace')
        ) {
          const form = await new Response(request.postDataBuffer(), { headers: request.headers() }).formData()
          const file = form.get('file'),
            prev = files.get(id)
          saves.push([id, form.get('expectedRevision'), form.get('shared')])
          if (id && (!prev || prev.ownerId !== member || String(revision) !== form.get('expectedRevision')))
            return route.fulfill({ status: 409, json: { error: 'Conflict. Choose Save a copy.' } })
          const entry = {
            id: id || 'file-' + files.size,
            name: file.name,
            type: file.type,
            size: file.size,
            ownerId: member,
            shared: prev?.shared ?? form.get('shared') === 'true',
          }
          contents.set(entry.id, Buffer.from(await file.arrayBuffer()))
          files.set(entry.id, entry)
          if (hold) await hold
          return route.fulfill({ json: { file: entry, revision: ++revision } })
        }
      }
    }
    errors.push(request.url())
    return route.abort()
  })
  const field = (name) => page.getByLabel(name, { exact: true })
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  const status = (message) => page.getByRole('status').getByText(message).waitFor()
  const open = async (path) => {
    await page.goto('about:blank')
    await page.goto('https://crm.example/#office/' + path)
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
  }
  await open('docx')
  await field('File name').fill('Quarterly notes')
  await field('Document body').fill('Review expenses')
  await checkFit()
  await click('Files')
  await click('Keep editing')
  await page.keyboard.press('Control+s')
  await status('Saved in Files')
  assert.equal(new URL(page.url()).hash, '#office/docx/file-0')
  assert.equal(await page.locator('dialog').count(), 0)
  await field('Document body').fill('Updated plan')
  await page.keyboard.press('Control+s')
  await status('Saved in Files')
  assert.deepEqual(saves, [
    [undefined, null, 'false'],
    ['file-0', '6', null],
  ])
  await page.reload()
  assert.equal(await field('Document body').innerText(), 'Updated plan')
  revision++
  await field('Document body').fill('Offline changes')
  await click('Save')
  await page.getByRole('alert').waitFor()
  assert.equal(await field('Document body').innerText(), 'Offline changes')
  await click('Save a copy')
  await field('Copy name').fill('Recovered notes')
  await click('Create private copy')
  await status('Saved in Files')
  assert.equal(new URL(page.url()).hash, '#office/docx/file-1')
  assert.equal(files.get('file-1').name, 'Recovered notes.docx')
  assert.equal(files.get('file-1').shared, false)
  await field('Document body').fill('Before save')
  page.once('dialog', (dialog) => dialog.dismiss())
  await page.evaluate(() => {
    location.hash = '#Files'
  })
  await page.waitForFunction(() => location.hash === '#office/docx/file-1')
  assert.deepEqual(await page.evaluate(() => window.events), [])
  let release
  hold = new Promise((resolve) => {
    release = resolve
  })
  const posted = page.waitForRequest('**/replace')
  await click('Save')
  await posted
  await field('Document body').fill('Typed during save')
  release()
  hold = undefined
  await status('Unsaved changes')
  assert.equal(await field('Document body').innerText(), 'Typed during save')
  await click('Save')
  await status('Saved in Files')
  await open('xlsx')
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark'
  })
  await click('Example budget')
  await field('Save visibility').selectOption('shared')
  await click('Save to Files')
  await status('Saved in Files')
  await checkFit()
  assert.equal(await field('D5').inputValue(), '2850')
  await field('C3').fill('1000')
  await page.keyboard.press('Control+s')
  await status('Saved in Files')
  await page.reload()
  assert.equal(await field('D5').inputValue(), '2800')
  assert.equal(files.get('file-2').shared, true)
  member = 'guest'
  await page.reload()
  await field('C3').fill('800')
  await page.keyboard.press('Control+s')
  await status('Saved in Files')
  assert.deepEqual(saves.at(-1), [undefined, null, 'false'])
  assert.equal(new URL(page.url()).hash, '#office/xlsx/file-3')
  await open('xlsx/file-2')
  assert.equal(await field('D5').inputValue(), '2800')
  await open('docx/file-2')
  await page.getByRole('alert').waitFor()
  demo = true
  await open('docx')
  await field('Document body').fill('Sample copy')
  const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')])
  assert.equal(download.suggestedFilename(), 'Untitled document.docx')
  assert.deepEqual(errors, [])
  console.log(
    'Passed full-page document and spreadsheet editing, shortcuts, reload, private copies, stale saves, mobile layouts and sample export.',
  )
} finally {
  await browser.close()
}
