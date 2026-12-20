import assert from 'node:assert/strict'
import { navigateTo, startPilot } from './pilot-lib.mjs'

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  'base64',
)
const file = { name: 'poster-' + 'a'.repeat(75) + '-winter.png', mimeType: 'image/png', buffer: png }
const account = {
  id: 'instagram-account',
  platform: 'instagram',
  status: 'connected',
  displayName: 'Santa Barbara',
}
const year = new Date().getUTCFullYear() + 1
const { page, browser, admin, url, stop, env } = await startPilot(
  {
    // Providers require a public HTTPS name without a port. Only its path is requested, on loopback.
    WEBSITE_ORIGIN: 'https://crm.example.org',
    SOCIAL_PUBLISH_ENABLED: 'true',
    ZERNIO_API_KEY: 'synthetic-zernio-key',
    COMPOSIO_API_KEY: 'synthetic-composio-key',
    COMPOSIO_LINKEDIN_CONNECTED_ACCOUNT_ID: 'ca_pilot',
    COMPOSIO_LINKEDIN_AUTHOR_URN: 'urn:li:person:123',
  },
  {
    https: true,
    async fetch(address, options) {
      const endpoint = new URL(address)
      assert.equal(endpoint.origin + endpoint.pathname, 'https://api.zernio.com/v2/accounts')
      assert.equal(endpoint.searchParams.get('status'), 'connected')
      assert.equal(options.method, 'GET')
      assert.equal(new Headers(options.headers).get('Authorization'), 'Bearer synthetic-zernio-key')
      return Response.json({ data: [account], pagination: { hasMore: false } })
    },
  },
)

const uploadUrl = url + '/api/social/media'
const modal = page.getByRole('dialog')
const button = (name) => modal.getByRole('button', { name, exact: true })
const field = (name) => modal.getByLabel(name, { exact: true })
const upload = field('Upload media')
const caption = field('Post text')
const save = button('Schedule post')
const accounts = page.getByText('2 publishing accounts available')
const errors = []
let uploads = 0
let previews = 0
page.on('pageerror', (error) => errors.push(error.message))
page.on('request', (request) => {
  if (request.url() === uploadUrl && request.method() === 'POST') uploads++
  if (
    request.url().startsWith(uploadUrl + '/') ||
    new URL(request.url()).pathname.startsWith('/social-media/')
  )
    previews++
})

async function snapshot() {
  const response = await page.request.get(url + '/api/workspace')
  assert.equal(response.status(), 200)
  return response.json()
}
const saved = async () => (await snapshot()).workspace.posts

async function checkStorage(bytes) {
  const response = await page.request.get(url + '/api/files')
  assert.equal(response.status(), 200)
  const { usedBytes, files } = await response.json()
  assert.equal(usedBytes, bytes)
  assert.deepEqual(files, [], 'Social uploads must not appear in Files')
}

async function layout(width) {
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

// Pause only the outgoing bytes so even a tiny local upload allows deterministic edits or cancellation.
async function duringUpload(interact) {
  const gate = Promise.withResolvers()
  await page.route(
    uploadUrl,
    async (route) => {
      await gate.promise
      await route.continue()
    },
    { times: 1 },
  )
  try {
    await Promise.all([page.waitForRequest(uploadUrl), upload.setInputFiles(file)])
    await modal.getByRole('status').filter({ hasText: 'Uploading' }).waitFor()
    await interact()
  } finally {
    gate.resolve()
  }
}

try {
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await page.getByRole('button', { name: 'Open setup' }).waitFor()
  // Allow exactly one image so rejection and quota reclamation exercise the real storage adapter.
  const { memberId, workspace, revision } = await snapshot()
  workspace.members.find((member) => member.id === memberId).quotaGB = png.length / 1024 ** 3
  const setup = await page.request.put(url + '/api/workspace', { data: { revision, workspace } })
  assert.equal(setup.status(), 200)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'America/New_York' })
  await page.reload()
  await navigateTo(page, 'Social calendar')
  await accounts.waitFor()
  await page.locator('.page-heading').getByRole('button', { name: 'New post' }).click()
  await caption.fill('Initial caption')
  await field('Platform').selectOption('Instagram')
  assert.equal(await field('Publishing account').inputValue(), 'zernio:' + account.id)
  await upload.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') })
  await modal.getByText(/does not accept this file type/).waitFor()
  assert.equal(uploads, 0)
  const [overQuota] = await Promise.all([
    page.waitForResponse(uploadUrl),
    upload.setInputFiles({ ...file, buffer: Buffer.concat([png, png]) }),
  ])
  assert.equal(overQuota.status(), 413)
  await modal.getByText(/exceeds your storage quota/).waitFor()
  const [invalid] = await Promise.all([
    page.waitForResponse(uploadUrl),
    upload.setInputFiles({ ...file, buffer: Buffer.from('not a real PNG') }),
  ])
  assert.equal(invalid.status(), 415)
  await modal.getByText(/content does not match/).waitFor()
  await checkStorage(0)

  const [accepted] = await Promise.all([
    page.waitForResponse(uploadUrl),
    duringUpload(async () => {
      await layout(375)
      await caption.fill('Winter preview')
      assert.ok(await button('Save draft').isDisabled(), 'Saving must wait for uploads')
    }),
  ])
  assert.equal(accepted.status(), 201)
  const { media } = await accepted.json()
  assert.match(media.id, /^[\w-]{43}$/)
  const publicPath = `/social-media/${media.id}.png`
  assert.equal(media.url, env.WEBSITE_ORIGIN + publicPath)
  assert.equal(media.name, file.name)
  assert.equal(media.type, file.mimeType)
  assert.equal(media.size, png.length)
  await modal.getByText(/stored in the CRM/).waitFor()
  assert.equal(uploads, 3)
  assert.equal(await caption.inputValue(), 'Winter preview', 'Edits during upload must survive')
  await checkStorage(png.length)
  const previewUrl = uploadUrl + '/' + media.id
  const anonymous = await browser.newContext({ ignoreHTTPSErrors: true })
  assert.equal((await anonymous.request.get(previewUrl)).status(), 401)
  assert.equal((await anonymous.request.get(url + publicPath)).status(), 404)
  assert.equal(previews, 0)
  const [preview] = await Promise.all([
    page.waitForResponse(previewUrl),
    button('Load media preview').click(),
  ])
  assert.equal(preview.status(), 200)
  assert.equal(preview.headers()['content-type'], file.mimeType)
  assert.match(preview.headers()['cache-control'], /private, no-store/)
  assert.deepEqual(await preview.body(), png)
  await page.waitForFunction(() => document.querySelector('img[alt="Post media"]')?.naturalWidth === 1)
  assert.equal(previews, 1)
  await layout(1440)
  await layout(375)
  await field('Status').selectOption('scheduled')
  await field('Publish time').fill('2020-04-17T09:00')
  await save.click()
  await modal
    .getByRole('alert')
    .filter({ hasText: /approv/ })
    .waitFor()
  assert.deepEqual(await saved(), [])
  await modal.getByRole('checkbox', { name: /approv/i }).check()
  await save.click()
  await modal.getByText('Select a future publishing time.').waitFor()
  await field('Publish time').fill(`${year}-04-25T11:30`)
  await save.click()
  await modal.waitFor({ state: 'hidden' })
  const [first] = await saved()
  assert.equal(first.text, 'Winter preview')
  assert.equal(first.platform, 'Instagram')
  assert.equal(first.provider, 'zernio')
  assert.equal(first.mediaUrl, media.url)
  assert.equal(first.accountId, account.id)
  assert.equal(first.mediaApproved, true)
  assert.equal(first.status, 'scheduled')
  assert.equal(first.scheduledAt, `${year}-04-25T15:30:00.000Z`)
  assert.equal((await anonymous.request.get(url + publicPath)).status(), 404, 'Not public before due time')
  const item = page.locator('.work-agenda-item').filter({ hasText: 'Winter preview' })
  await item.getByText('Scheduled').waitFor()
  await item.click()
  await layout(375)
  await layout(320)
  await field('Publish time').fill(`${year}-05-05T11:30`)
  await save.click()
  await modal.waitFor({ state: 'hidden' })
  assert.deepEqual(await saved(), [{ ...first, scheduledAt: `${year}-05-05T15:30:00.000Z` }])
  await page.getByText(`May ${year}`).waitFor()

  await item.click()
  await field('Status').selectOption('draft')
  await field('Planned time').fill('')
  await button('Save draft').click()
  await modal.waitFor({ state: 'hidden' })
  assert.deepEqual(await saved(), [{ ...first, status: 'draft', scheduledAt: '' }])
  assert.equal((await anonymous.request.get(url + publicPath)).status(), 404)
  assert.equal((await page.request.delete(previewUrl)).status(), 409, 'Draft still references the upload')
  await page.reload()
  await accounts.waitFor()
  await item.getByText('Draft').waitFor()
  await item.click()
  await modal.getByText(/stored in the CRM/).waitFor()
  assert.deepEqual(await (await page.request.get(previewUrl)).body(), png)
  await field('Platform').selectOption('LinkedIn')
  assert.equal(await field('Publishing account').inputValue(), 'composio')
  assert.ok(
    await button('Remove media').isVisible(),
    'Switching to text-only publishing must leave the attached upload removable',
  )
  await button('Remove media').click()
  await field('Platform').selectOption('Instagram')
  await field('Status').selectOption('scheduled')
  await field('Publish time').fill(`${year}-05-05T11:30`)
  assert.equal(await field('Public media URL').inputValue(), '')
  await save.click()
  await modal
    .getByRole('alert')
    .filter({ hasText: /Instagram requires/ })
    .waitFor()
  await field('Status').selectOption('draft')
  await button('Save draft').click()
  await modal.waitFor({ state: 'hidden' })
  const [draft] = await saved()
  assert.equal(draft.id, first.id)
  assert.equal(draft.text, first.text)
  assert.equal(draft.mediaUrl, undefined)
  assert.equal(draft.mediaApproved, undefined)
  assert.equal(draft.status, 'draft')
  assert.equal((await page.request.delete(previewUrl)).status(), 200)
  assert.equal((await page.request.get(previewUrl)).status(), 404)
  await checkStorage(0)

  await item.click()
  await Promise.all([
    page.waitForEvent('requestfailed', (request) => request.url() === uploadUrl),
    duringUpload(async () => {
      await button('Cancel').click()
      await modal.waitFor({ state: 'hidden' })
      await item.click()
    }),
  ])
  assert.ok(await button('Save draft').isEnabled())
  assert.equal(await field('Public media URL').inputValue(), '')
  assert.deepEqual(await saved(), [draft])
  await checkStorage(0)
  assert.deepEqual(errors, [])
  console.log(
    'Social calendar passed: quota, upload retry, private preview, scheduling, layouts, draft, cleanup and cancellation.',
  )
} finally {
  await stop()
}
