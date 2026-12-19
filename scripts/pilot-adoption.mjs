import { strict as assert } from 'node:assert'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { startPilot, navigateTo } from './pilot-lib.mjs'
import { localFiles } from '../vm/storage.mjs'
import { run } from './adopt-files.mjs'

// Isolated VM fixture only. The helper sets its own loopback URL and random secrets.
const { page, admin, url, env, dataDir, stop } = await startPilot({ FILE_ADOPTION_PREFIX: 'f/' })
try {
  const store = localFiles(dataDir)
  const manifest = join(dataDir, 'inventory.json')
  const files = []
  for (let i = 0; i < 255; i++) {
    const key = 'f/fixture-' + i
    await store.put(key, new TextEncoder().encode('hello'))
    files.push({
      key,
      name: 'original-' + i + '.txt',
      size: 5,
      type: 'text/plain',
      createdAt: new Date(1700000000000 + i).toISOString(),
      folder: ['Originals'],
    })
  }
  await writeFile(
    manifest,
    JSON.stringify({ ownerId: 'administrator', space: 'private', folders: [['Empty']], files }),
  )
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.welcome').waitFor()
  const login = { CRM_ADMIN_TOKEN: env.ADMIN_TOKEN }
  const list = async () => (await page.request.get(url + '/api/files')).json()
  await run([url, manifest], login)
  assert.equal((await list()).files.length, 0)
  for (let i = 0; i < 2; i++) await run([url, manifest, '--apply'], login)
  const result = await list()
  assert.equal(result.files.length, 250)
  assert.equal(result.usedBytes, 1275)
  const rest = await (await page.request.get(url + '/api/files?before=' + result.more)).json()
  assert.equal(rest.files.length, 5)
  assert.equal(await (await page.request.get(url + '/api/files/' + rest.files[4].id)).text(), 'hello')
  await page.reload()
  await navigateTo(page, 'Files')
  await page.getByLabel('Search files', { exact: true }).fill('original-0.txt')
  await page.getByText('original-0.txt', { exact: true }).waitFor()
  console.log('Passed dry run, replay, quota, paged search and download of an older file.')
} finally {
  await stop()
}
