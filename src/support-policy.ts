export const supportChannels = ['web', 'messenger', 'sms', 'email'] as const
export type SupportChannel = (typeof supportChannels)[number]
export type SupportAccess = 'team' | 'draft' | 'automatic'
export type SupportSettings = Record<SupportChannel, boolean> & {
  name: string
  engine: 'manual' | 'cli' | 'openrouter' | 'cheaperinference'
  model: string
  goal: string
  instructions: string
  handoff: string
  faqs: { question: string; answer: string }[]
  context: 'latest' | 'recent'
  webSpeech?: boolean
  access: Record<SupportChannel, SupportAccess>
  // Derived for clients that predate individual channel permissions.
  automatic: boolean
}
export const teamAccess = { web: 'team', messenger: 'team', sms: 'team', email: 'team' } as const
export const supportLimits = {
  goal: 400,
  instructions: 4000,
  handoff: 600,
  faqs: 8,
  question: 200,
  answer: 600,
  practice: 1000,
}
