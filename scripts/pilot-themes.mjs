import assert from 'node:assert/strict'
import { navigateTo, startPilot } from './pilot-lib.mjs'

const { page, stop, admin } = await startPilot()
const errors = []
page.on('pageerror', (error) => errors.push(error.message))
const click = (name) => page.getByRole('button', { name, exact: true }).click()
const expectTheme = async (theme) => {
  await page.locator('html[data-theme="' + theme + '"]').waitFor()
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), theme)
}
const toggle = async (theme) => {
  await page.locator('.theme-switch').click()
  await expectTheme(theme)
}
const expectMenu = async (position) => {
  await page.locator('.shell[data-menu="' + position + '"]').waitFor()
  if (page.viewportSize().width > 1000) {
    await page.locator(position === 'top' ? '.horizon' : '.rail').waitFor()
    assert.equal(
      await page.locator('main').evaluate((el) => el.getBoundingClientRect().left > 0),
      position === 'side',
    )
  } else {
    await click('Open navigation')
    const box = await page.locator('.nav-drawer').boundingBox()
    assert.equal(box.width === page.viewportSize().width, position === 'top')
    await click('Close menu')
  }
}
try {
  await page.emulateMedia({ colorScheme: 'light' })
  await expectTheme('light')
  await toggle('dark')
  await click('Explore with sample data')
  await page.locator('.rail').waitFor()
  await click('Messages')
  await page.locator('.overview-message').filter({ hasText: '11 works' }).click()
  await page.getByRole('heading', { name: 'Text message' }).waitFor()
  await page.getByLabel('Search messages').fill('venue')
  await click('Move menu to the top')
  await expectMenu('top')
  await expectTheme('dark')
  await toggle('light')
  await expectMenu('top')
  await click('Move menu to the side')
  await expectMenu('side')
  await expectTheme('light')
  assert.equal(await page.getByLabel('Search messages').inputValue(), 'venue')
  await page.reload()
  await expectMenu('side')
  await click('Move menu to the top')
  await expectMenu('top')
  await expectTheme('light')
  await click('More pages')
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('.nav-popup').count(), 0)
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 850 })
    for (const position of ['Top', 'Side']) {
      await page.locator('.account').click()
      await click(position)
      await click('Close')
      for (const theme of ['light', 'dark']) {
        if ((await page.locator('html').getAttribute('data-theme')) !== theme) await toggle(theme)
        await expectMenu(position.toLowerCase())
        for (const section of [
          'Overview',
          'Inbox',
          'Calendar',
          'Projects',
          'Files',
          'Pipeline',
          'Contacts',
          'Social calendar',
          'Payments',
          'Workflows',
          'Team',
          'Settings',
        ]) {
          await navigateTo(page, section)
          await page.locator('main h1').first().waitFor()
          if (section === 'Overview') {
            const banner = page.locator('.overview .welcome')
            assert.match(await banner.evaluate((el) => getComputedStyle(el).backgroundImage), /morning\.webp/)
            assert.match(await banner.locator('h1').innerText(), /^Good (morning|afternoon|evening),/i)
            assert.doesNotMatch(await page.locator('main').innerText(), /\u00c2\u00b7|\u00e2\u20ac/)
          }
          assert.ok(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            [theme, width, section, 'overflow'].join(' '),
          )
        }
      }
    }
  }
  await page.locator('.account').click()
  await click('Theme default')
  await page.getByRole('button', { name: /^System/ }).click()
  await expectTheme('light')
  await page.locator('.shell[data-menu="top"]').waitFor()
  await page.emulateMedia({ colorScheme: 'dark' })
  await expectTheme('dark')
  await page.locator('.shell[data-menu="side"]').waitFor()
  await page.getByRole('button', { name: /^Pacific/ }).click()
  await expectTheme('light')
  await click('Exit sample workspace')
  await expectTheme('dark')
  await admin()
  await toggle('light')
  await page.getByText('Start blank', { exact: true }).click()
  await page.locator('.welcome').waitFor()
  await page.setViewportSize({ width: 1280, height: 850 })
  await click('Move menu to the side')
  await page.reload()
  await page.locator('.welcome').waitFor()
  await expectTheme('light')
  await expectMenu('side')
  assert.deepEqual(errors, [])
  console.log(
    'Passed all four theme and menu combinations on 12 desktop and mobile pages, system defaults, sample isolation, message links, filter retention and signed-in reload.',
  )
} finally {
  await stop()
}
