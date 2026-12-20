import * as Fx from './effects'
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
