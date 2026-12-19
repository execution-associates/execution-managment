export const voiceNames = { twilio: 'Twilio', vonage: 'Vonage' } as const
export type Carrier = keyof typeof voiceNames
export type VoiceOption = Carrier | 'browser'
export type VoiceInfo = {
  editable: boolean
  origin: string
  engine: string
  prepared: boolean
  saved?: {
    provider: Carrier
    number: string
    account: string
    transfer: string
    daily: number
    contactActivity?: boolean
    enabled: boolean
  }
  calls: number
  transfers: number
  last?: number | null
}
export const voiceOptions = ['browser', 'twilio', 'vonage'] as const
export const voiceLinks = {
  twilio: 'https://console.twilio.com/',
  vonage: 'https://dashboard.nexmo.com/',
}
export function voiceGuide(option: VoiceOption, origin: string) {
  const browser = option === 'browser'
  const callback = browser ? origin + '/support' : origin + '/api/voice/' + option + '/answer'
  const name = browser ? 'Website voice controls' : voiceNames[option]
  const setup = browser
    ? 'In Customer support → Chatbot setup enable Website, then Voice controls in chat. Pick access, save and open the public support page in a compatible browser. Explain speech may use the browser provider, and let the visitor choose microphone access. Test dictation, editing, Send and read-aloud. No phone number is required.'
    : 'First choose a connected OpenRouter or CheaperInference model in Chatbot setup, add business facts and practice a question. Phone calls need a fast API model. Open Customer support → Voice setup. Select ' +
      name +
      '. ' +
      (option === 'twilio'
        ? 'Check for an existing voice-capable number first. Find the Account SID and Auth Token in Twilio Console. The SMS API key secret is different. Enter the credentials privately here, save paused and use Check Twilio number. Review any existing routing before changing A call comes in to Webhook, HTTP POST.'
        : 'Create or select a Vonage Voice application. Enable signed webhooks, link a voice number, enter the API key and signature secret privately here. Use HTTP POST with JSON for the answer webhook. Keep your existing event URL.') +
      ' Use this answer URL ' +
      callback +
      '. Choose a separate trusted handoff number and a daily call limit. Review existing routes, plan rollback, and get permission before activation or rerouting. Test with one approved inbound call, including keypad 0. Verify that the transfer reaches a person.'
  return {
    provider: 'voice-' + option,
    name,
    callback,
    setup,
    url: browser ? callback : voiceLinks[option],
    instructions:
      'Guide me through setting up ' +
      name +
      ' for my Execution Managment CRM at ' +
      origin +
      '. Ask one question at a time. Ask what I already have. If I only need website speech, offer free browser controls first. ' +
      setup +
      ' Never request, print or send credentials in chat. I enter secrets in the private settings fields. Explain any fees and ask before buying a number, changing a live service or placing calls.',
  }
}
