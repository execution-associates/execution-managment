import * as Fx from './effects'
import { chromium } from 'playwright-core'
import { expect, it } from 'vitest'
import { chatPage } from './support-page'
import { publicSupport } from './support'

it('honors the saved chat setting for manual support without an AI or phone service', async () => {
  const config = {
    name: 'Help',
    instructions: '',
    engine: 'manual',
    model: '',
    web: true,
    email: false,
    sms: false,
    messenger: false,
    automatic: false,
  }
  const DB = { prepare: () => ({ first: async () => ({ config: JSON.stringify(config), revision: 1 }) }) }
  const load = () => Fx.run(publicSupport(new Request('https://site.example/support'), { DB }))
  expect(await (await load()).text()).not.toContain('Tap to speak')
  config.webSpeech = true
  expect(await (await load()).text()).toContain('Tap to speak')
  config.web = false
  expect((await load()).status).toBe(404)
})

it('includes the speech controls and privacy notice only by explicit opt-in', async () => {
  expect(await chatPage('Help').text()).not.toMatch(/SpeechRecognition|Tap to speak|Read last reply/)
  const response = chatPage('<Team>', true)
  const html = await response.text()
  expect(html).toContain('&lt;Team&gt;')
  expect(html).toContain('Your browser may send audio or reply text to its speech service.')
  expect(response.headers.get('Content-Security-Policy')).toContain("connect-src 'self'")
  expect(html).not.toMatch(/getUserMedia|MediaRecorder|<audio/)
})

// This optional browser fixture uses no real microphone, audio, accounts or network.
it.skipIf(!process.env.CHROME_PATH)(
  'keeps speech visitor-controlled and falls back to typed chat',
  async () => {
    const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true })
    try {
      const page = await browser.newPage({ viewport: { width: 320, height: 640 } })
      page.setDefaultTimeout(3500)
      const errors = []
      const sent = []
      page.on('pageerror', (e) => errors.push(e.message))
      await page.addInitScript(() => {
        const state = (window.speechFixture = { starts: 0, aborts: 0, readings: [], stops: 0 })
        class Recognition {
          start() {
            state.starts++
            state.mic = this
          }
          abort() {
            state.aborts++
            this.onend()
          }
        }
        class Utterance {
          constructor(text) {
            this.text = text
          }
        }
        const synth = {
          speak(item) {
            state.readings.push(item.text)
            state.current = item
          },
          cancel() {
            state.stops++
            state.current.onend()
          },
        }
        const supported = !location.search
        Object.defineProperties(window, {
          SpeechRecognition: { value: undefined },
          webkitSpeechRecognition: { value: supported ? Recognition : undefined },
          SpeechSynthesisUtterance: { value: supported ? Utterance : undefined },
          speechSynthesis: { value: supported ? synth : undefined },
        })
      })
      await page.route('**/*', async (route) => {
        const request = route.request()
        const { origin, pathname } = new URL(request.url())
        if (origin === 'https://site.example' && pathname === '/support') {
          const response = chatPage('Help', true)
          return route.fulfill({ headers: Object.fromEntries(response.headers), body: await response.text() })
        }
        if (origin === 'https://site.example' && pathname === '/support/chat') {
          const body = request.postDataJSON()
          if (body.text) sent.push(body)
          return route.fulfill({
            json: {
              messages: [
                { role: 'assistant', text: 'Hello' },
                { role: 'agent', text: 'Open on Monday' },
                { role: 'user', text: 'Thank you' },
              ],
            },
          })
        }
        return route.abort()
      })
      const button = (name) => page.getByRole('button', { name, exact: true })
      const input = page.getByLabel('Message', { exact: true })
      const complete = (text) =>
        page.evaluate(
          (words) =>
            window.speechFixture.mic.onresult({
              resultIndex: 0,
              results: [[{ transcript: words }]],
            }),
          text,
        )
      await page.goto('https://site.example/support')
      await page.getByText('Open on Monday').waitFor()
      expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true)
      expect(await page.evaluate(() => window.speechFixture.starts)).toBe(0)
      expect(await page.evaluate(() => window.speechFixture.readings)).toEqual([])
      await input.fill('Please')
      await button('Tap to speak').click()
      await button('Cancel dictation').click()
      await complete('ignored')
      expect(await input.inputValue()).toBe('Please')
      expect(await page.evaluate(() => window.speechFixture.aborts)).toBe(1)
      await button('Tap to speak').click()
      await page.evaluate(() => window.speechFixture.mic.onerror({ error: 'not-allowed' }))
      await page.getByText(/Microphone access denied/).waitFor()
      await button('Tap to speak').click()
      await complete('help me')
      expect(await input.inputValue()).toBe('Please help me')
      await button('Read last reply').click()
      expect(await page.evaluate(() => window.speechFixture.readings)).toEqual(['Open on Monday'])
      await button('Stop reading').click()
      expect(await page.evaluate(() => window.speechFixture.stops)).toBe(1)
      expect(sent).toEqual([])
      await input.fill('Edited message')
      await Promise.all([page.waitForResponse('https://site.example/support/chat'), button('Send').click()])
      expect(sent.map((x) => x.text)).toEqual(['Edited message'])
      expect(Object.keys(sent[0]).sort()).toEqual(['nonce', 'text', 'token'])
      await page.goto('https://site.example/support?unsupported')
      expect(await page.locator('#voice').isHidden()).toBe(true)
      await input.fill('Typed message')
      await Promise.all([page.waitForResponse('https://site.example/support/chat'), button('Send').click()])
      expect(sent[1].text).toBe('Typed message')
      expect(errors).toEqual([])
    } finally {
      await browser.close()
    }
  },
  20000,
)
