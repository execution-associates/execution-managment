import assert from 'node:assert/strict'
import { startPilot } from './pilot-lib.mjs'

const { admin, browser, page: owner, url, stop } = await startPilot()
try {
  await admin()
  const support = async (data) => {
    const response = await owner.request.fetch(url + '/api/support', data ? { method: 'POST', data } : {})
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  await support({
    action: 'settings',
    settings: {
      name: 'Help',
      instructions: '',
      engine: 'manual',
      model: '',
      web: true,
      webSpeech: true,
      email: false,
      sms: false,
      messenger: false,
      automatic: false,
    },
  })
  const page = await browser.newPage({ viewport: { width: 320, height: 640 } })
  page.setDefaultTimeout(14000)
  const errors = [],
    sent = []
  page.on('pageerror', (error) => errors.push(error.message))
  // Only the device speech APIs are synthetic. The conversation, approval,
  // visitor token and subsequent requests run through the real endpoints.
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

  await page.goto(url + '/support')
  await input.fill('What are your hours?')
  await button('Send').click()
  await page.locator('section p.user').filter({ hasText: 'What are your hours?' }).waitFor()
  const [thread] = (await support()).conversations
  await support({ action: 'reply', id: thread.id, text: 'Open on Monday' })
  page.on('request', (req) => {
    if (req.url() === url + '/support/chat' && req.postDataJSON()?.text) sent.push(req.postDataJSON())
  })
  await page.getByText('Open on Monday').waitFor()
  assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true)
  assert.equal(await page.evaluate(() => window.speechFixture.starts), 0)
  assert.deepEqual(await page.evaluate(() => window.speechFixture.readings), [])
  await input.fill('Please')
  await button('Tap to speak').click()
  await button('Cancel dictation').click()
  await complete('ignored')
  assert.equal(await input.inputValue(), 'Please')
  assert.equal(await page.evaluate(() => window.speechFixture.aborts), 1)
  await button('Tap to speak').click()
  await page.evaluate(() => window.speechFixture.mic.onerror({ error: 'not-allowed' }))
  await page.getByText(/Microphone access denied/).waitFor()
  await button('Tap to speak').click()
  await complete('help me')
  assert.equal(await input.inputValue(), 'Please help me')
  await button('Read last reply').click()
  assert.deepEqual(await page.evaluate(() => window.speechFixture.readings), ['Open on Monday'])
  await button('Stop reading').click()
  assert.equal(await page.evaluate(() => window.speechFixture.stops), 1)
  assert.deepEqual(sent, [])
  await input.fill('Edited message')
  await Promise.all([page.waitForResponse(url + '/support/chat'), button('Send').click()])
  assert.deepEqual(
    sent.map((x) => x.text),
    ['Edited message'],
  )
  assert.deepEqual(Object.keys(sent[0]).sort(), ['nonce', 'text', 'token'])
  await page.goto(url + '/support?unsupported')
  assert.equal(await page.locator('#voice').isHidden(), true)
  await input.fill('Typed message')
  await Promise.all([page.waitForResponse(url + '/support/chat'), button('Send').click()])
  assert.equal(sent[1].text, 'Typed message')
  assert.deepEqual(errors, [])

  await page.locator('section p.user').filter({ hasText: 'Typed message' }).waitFor()
  const messages = (await support()).conversations[0].messages
  assert.deepEqual(
    messages.filter((m) => m.role === 'user').map((m) => m.text),
    ['What are your hours?', 'Edited message', 'Typed message'],
  )
} finally {
  await stop()
}
