import assert from 'node:assert/strict'
import { navigateTo, startPilot } from './pilot-lib.mjs'
const { page, url, admin, stop } = await startPilot()
const button = (name) => page.getByRole('button', { name, exact: true })
const click = (name) => button(name).click()
const field = (name) => page.getByLabel(name, { exact: true })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
async function shot(name) {
  if (!process.env.CRM_PILOT_SCREENSHOTS) return
  await page.locator('.toast').waitFor({ state: 'hidden' })
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({
    path: 'test-results/promo-work/' + name + '.png',
    animations: 'disabled',
    caret: 'hide',
  })
}
try {
  await page.setViewportSize({ width: 1560, height: 980 })
  await page.emulateMedia({ colorScheme: 'light' })
  await admin()
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.welcome').waitFor()
  await navigateTo(page, 'Files')
  await click('New document here')
  const name = 'Seaside Inn · Design proposal'
  await field('File name').fill(name)
  const body = field('Document body')
  await body.click()
  const lines = [
    ['A new look for Seaside Inn', 'Title'],
    ['Prepared by Tidewater Studio', 'Italic'],
    [''],
    ['The guest experience', 'Heading'],
    [
      'A coastal retreat should feel welcoming from the very first click. We’ll bring the inn’s sunlit rooms and quiet courtyard to the front of a simpler booking experience.',
    ],
    [''],
    ['Scope and investment', 'Heading'],
    ['Website design, original photography and a launch event for returning guests.'],
    [''],
    ['Project budget   $7,500     ·     Delivery   Six weeks', 'Bold'],
  ]
  for (let i = 0; i < lines.length; i++) {
    if (i) await page.keyboard.press('Enter')
    if (lines[i][0]) await page.keyboard.insertText(lines[i][0])
  }
  for (const [text, style] of lines) {
    if (!style) continue
    await body.evaluate((el, text) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        if (walker.currentNode.textContent !== text) continue
        const r = document.createRange()
        r.selectNodeContents(walker.currentNode)
        const s = window.getSelection()
        s.removeAllRanges()
        s.addRange(r)
        return
      }
      throw Error('Missing text for formatting')
    }, text)
    await click(style)
  }
  await page.getByRole('dialog').getByRole('heading', { name: 'Document', exact: true }).click()
  await body.locator('h1').waitFor()
  await shot('SuiteDoc')
  await click('Save to Files')
  await click('More actions for ' + name + '.docx')
  await page.getByRole('menuitem', {name:'Open here'}).click()
  assert.equal(await body.locator('h1').innerText(), lines[0][0])
  assert.equal(await body.locator('h2').count(), 2)
  assert.ok((await body.innerText()).includes('Six weeks'))
  await page.setViewportSize({ width: 375, height: 812 })
  assert.ok(await page.getByRole('dialog').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await page.setViewportSize({ width: 1560, height: 980 })
  await click('Close')
  if (await button('Dismiss').isVisible()) await click('Dismiss')
  await click('New spreadsheet here')
  const sheetName = 'Seaside Inn · Launch budget'
  await field('File name').fill(sheetName)
  await click('Example budget')
  assert.equal(await field('D5').inputValue(), '2850')
  await field('D5').click()
  assert.equal(await field('Formula bar').inputValue(), '=SUM(D2:D4)')
  await field('Save visibility').selectOption('shared')
  await field('Formula bar').focus()
  await shot('SuiteSheet')
  await click('Save to Files')
  await click('More actions for ' + sheetName + '.xlsx')
  await page.getByRole('menuitem', {name:'Open here'}).click()
  assert.equal(await field('D5').inputValue(), '2850')
  await field('C3').fill('1000')
  await field('D5').click()
  assert.equal(await field('Formula bar').inputValue(), '=SUM(D2:D4)')
  await field('Formula bar').focus()
  assert.equal(await field('D5').inputValue(), '2800')
  await page.setViewportSize({ width: 375, height: 812 })
  assert.ok(await page.getByRole('dialog').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  const [download] = await Promise.all([page.waitForEvent('download'), click('Download .xlsx')])
  assert.equal(download.suggestedFilename(), sheetName + '.xlsx')
  await click('Save to Files')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  const files = (await (await page.request.get(url + '/api/files')).json()).files
  assert.equal(files.length, 3)
  assert.equal(files.filter((f) => f.shared).length, 1)
  assert.deepEqual(errors, [])
  console.log(
    'Passed formatted document and formula spreadsheet creation, reopening, export, shared and private copies, mobile sizing and recalculation.',
  )
} finally {
  await stop()
}
