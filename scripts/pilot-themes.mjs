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
  // A branded build should only need root theme tokens, with no high-specificity shell overrides.
  const brand = await page.addStyleTag({
    content: `
    :root[data-theme='dark'] {
      --canvas: #102030;
      --paper: #142434;
      --wash: #222831;
      --muted: #c5d6e7;
      --line: #234567;
      --accent-bg: #334455;
      --accent-line: #556677;
      --workspace-image: url(/coast.webp);
      --workspace-rail: #102030;
      --workspace-topbar: #123456;
    }
  `,
  })
  const inherited = await page.locator('.shell').evaluate((shell) => {
    const palette = (el) =>
      ['canvas', 'paper', 'wash', 'muted', 'line', 'accent-bg', 'accent-line'].map((name) =>
        getComputedStyle(el)
          .getPropertyValue('--' + name)
          .trim(),
      )
    return { root: palette(document.documentElement), shell: palette(shell) }
  })
  assert.equal(inherited.root[0], '#102030')
  assert.deepEqual(inherited.shell, inherited.root)
  const background = (selector) =>
    page.locator(selector).evaluate((el) => getComputedStyle(el).backgroundImage)
  assert.match(await background('.welcome'), /coast\.webp/)
  assert.equal(await background('.rail'), 'none')
  await navigateTo(page, 'Contacts')
  await page.locator('.shell:not(.home)').waitFor()
  assert.match(await background('.surface'), /coast\.webp/)
  assert.equal(
    await page.locator('.topbar').evaluate((el) => getComputedStyle(el).backgroundColor),
    'rgb(18, 52, 86)',
  )
  await brand.evaluate((el) => el.remove())
  await navigateTo(page, 'Overview')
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
            const { configured, rendered } = await banner.evaluate((el) => {
              // Resolve relative URLs and gradient colors the same way as the banner.
              const probe = document.createElement('span')
              probe.style.backgroundImage = 'var(--workspace-image)'
              el.append(probe)
              const configured = getComputedStyle(probe).backgroundImage
              probe.remove()
              return { configured, rendered: getComputedStyle(el).backgroundImage }
            })
            assert.ok(
              configured !== 'none' && rendered.includes(configured),
              'Banner should use the configured workspace image',
            )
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
