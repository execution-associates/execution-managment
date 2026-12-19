// Isolated social calendar pilot. All routes are intercepted, including media previews.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'

const { outputFiles } = await build({
  stdin: {
    loader: 'tsx',
    resolveDir: process.cwd(),
    contents: `
    import {createRoot} from 'react-dom/client'
    import {useState} from 'react'
    import './src/app.css'
    import Calendar from './src/modules/Calendar'
    function Pilot(){
      const [data,setData]=useState({events:[],posts:[],files:[]})
      return <Calendar section="Social" me={{id:'editor',role:'admin'}} data={data}
        save={async patch=>{window.saved=patch.posts;setData({...data,...patch});return true}}
        demo={false} refresh={()=>{}} notify={()=>{}}/>
    }
    createRoot(document.body).render(<Pilot/>)
  `,
  },
  bundle: true,
  jsx: 'automatic',
  write: false,
  outdir: 'build',
  define: { 'process.env.NODE_ENV': '"production"' },
  external: ['/coast.webp', '/mark.png'],
})

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  'base64',
)
const file = { name: 'poster-' + 'a'.repeat(75) + '-winter.png', mimeType: 'image/png', buffer: png }
const origin = 'https://crm.example.org'
const account = { provider: 'zernio', id: 'instagram-account', platform: 'Instagram', label: 'Santa Barbara' }
const token = 'U'.repeat(43)
const mediaUrl = origin + '/social-media/' + token + '.png'
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH })
try {
  const errors = [],
    uploads = [],
    previews = []
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    timezoneId: 'America/New_York',
  })
  await page.clock.setFixedTime(new Date('2033-04-17T14:00:00Z'))
  const uploadGate = Promise.withResolvers()
  const cancelGate = Promise.withResolvers()
  page.setDefaultTimeout(6000)
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== origin) {
      errors.push(url.origin)
      return route.abort()
    }
    const path = url.pathname
    if (path === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><link rel="stylesheet" href="/app.css"><body><script src="/app.js"></script>',
      })
    if (path === '/app.css' || path === '/app.js')
      return route.fulfill({
        contentType: path.endsWith('.css') ? 'text/css' : 'text/javascript',
        body: outputFiles.find((f) => f.path.endsWith(path.slice(-3))).text,
      })
    if (path === '/api/integrations')
      return route.fulfill({ json: { socialEnabled: true, configured: { zernio: true, composio: true } } })
    if (path === '/api/integrations/social/accounts') return route.fulfill({ json: { accounts: [account] } })
    if (path === '/api/social/media' && req.method() === 'POST') {
      const headers = req.headers()
      uploads.push([
        decodeURIComponent(headers['x-file-name']),
        headers['content-type'],
        req.postDataBuffer(),
      ])
      if (uploads.length === 1)
        return route.fulfill({ status: 413, json: { error: 'Storage quota reached' } })
      if (uploads.length === 3) await cancelGate.promise
      else await uploadGate.promise
      return route.fulfill({
        status: 201,
        json: { media: { id: token, url: mediaUrl, type: file.mimeType, size: png.length, name: file.name } },
      })
    }
    if (path === '/api/social/media/' + token) {
      previews.push(path)
      return route.fulfill({ contentType: 'image/png', body: png })
    }
    errors.push(path)
    return route.abort()
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const field = (name) => page.getByLabel(name, { exact: true })
  const modal = page.getByRole('dialog')
  const upload = field('Upload media')
  const caption = field('Post text')
  const save = button('Schedule post')
  const layout = async (width) => {
    await page.setViewportSize({ width, height: 850 })
    assert.ok(
      await modal.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      'Composer overflows at ' + width + 'px',
    )
    assert.ok(
      await page.evaluate(() => document.body.scrollWidth <= innerWidth + 1),
      'Calendar overflows at ' + width + 'px',
    )
  }
  const saved = () => page.evaluate(() => window.saved)
  await page.goto(origin)
  await page.getByText('2 publishing accounts available').waitFor()
  await page.locator('.page-heading').getByRole('button', { name: 'New post' }).click()
  await caption.fill('Initial caption')
  await field('Platform').selectOption('Instagram')
  assert.equal(await field('Publishing account').inputValue(), 'zernio:' + account.id)
  await upload.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') })
  await page.getByText(/does not accept this file type/).waitFor()
  assert.equal(uploads.length, 0)
  await upload.setInputFiles(file)
  await page.getByText('Storage quota reached').waitFor()
  await upload.setInputFiles(file)
  await page.getByRole('status').filter({ hasText: 'Uploading' }).waitFor()
  await layout(375)
  await caption.fill('Winter preview')
  const blocked = await button('Save draft').isDisabled()
  uploadGate.resolve()
  await page.getByText(/stored in the CRM/).waitFor()
  assert.deepEqual(uploads, Array(2).fill([file.name, file.mimeType, png]))
  assert.equal(await caption.inputValue(), 'Winter preview', 'Edits during upload must survive')
  assert.ok(blocked, 'Saving must wait for uploads')
  assert.equal(previews.length, 0)
  await button('Load media preview').click()
  await page.waitForFunction(() => document.querySelector('img[alt="Post media"]')?.naturalWidth === 1)
  assert.equal(previews.length, 1)
  await layout(1440)
  await layout(375)
  await field('Status').selectOption('scheduled')
  await save.click()
  await page
    .getByRole('alert')
    .filter({ hasText: /approv/ })
    .waitFor()
  assert.equal(await saved(), undefined)
  await page.getByRole('checkbox', { name: /approv/i }).check()
  await save.click()
  await page.getByText('Select a future publishing time.').waitFor()
  await field('Publish time').fill('2033-04-25T11:30')
  await save.click()
  await modal.waitFor({ state: 'hidden' })
  const [first] = await saved()
  assert.equal(first.mediaUrl, mediaUrl)
  assert.equal(first.accountId, account.id)
  assert.equal(first.mediaApproved, true)
  assert.equal(first.status, 'scheduled')
  assert.equal(first.scheduledAt, '2033-04-25T15:30:00.000Z')
  const item = page.locator('.work-agenda-item').filter({ hasText: 'Winter preview' })
  await item.getByText('Scheduled').waitFor()
  await item.click()
  await layout(375)
  await layout(320)
  await field('Publish time').fill('2033-05-05T11:30')
  await save.click()
  await modal.waitFor({ state: 'hidden' })
  assert.deepEqual(await saved(), [{ ...first, scheduledAt: '2033-05-05T15:30:00.000Z' }])
  await page.getByText('May 2033').waitFor()
  await item.click()
  await field('Platform').selectOption('LinkedIn')
  assert.equal(await field('Publishing account').inputValue(), 'composio')
  assert.ok(
    await button('Remove media').isVisible(),
    'Switching to text-only publishing must leave the attached upload removable',
  )
  await button('Remove media').click()
  await field('Platform').selectOption('Instagram')
  await field('Status').selectOption('scheduled')
  assert.equal(await field('Public media URL').inputValue(), '')
  await save.click()
  await page
    .getByRole('alert')
    .filter({ hasText: /Instagram requires/ })
    .waitFor()
  await field('Status').selectOption('draft')
  await button('Save draft').click()
  await modal.waitFor({ state: 'hidden' })
  const [draft] = await saved()
  assert.equal(draft.mediaUrl, undefined)
  assert.equal(draft.status, 'draft')
  await item.click()
  await upload.setInputFiles(file)
  await page.getByRole('status').filter({ hasText: 'Uploading' }).waitFor()
  await button('Cancel').click()
  await modal.waitFor({ state: 'hidden' })
  await item.click()
  cancelGate.resolve()
  assert.ok(await button('Save draft').isEnabled())
  assert.ok(await field('Public media URL').isVisible())
  assert.deepEqual(await saved(), [draft])
  assert.deepEqual(errors, [])
  console.log(
    'Social calendar pilot passed. Upload validation, retry, editing, authenticated preview, approval, scheduling, rescheduling, mobile and desktop layout, removal.',
  )
} finally {
  await browser.close()
}
