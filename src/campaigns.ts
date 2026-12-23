import type { Member, Rule } from './model'
import type { Criteria } from './contact-filters'

export const senders = { cloudflare: 'Cloudflare Email', resend: 'Resend', gmail: 'Gmail' }
export type Sender = keyof typeof senders
export type Letter = { subject: string; body: string; wait: number }
export type Campaign = {
  name: string
  filters: Criteria
  provider: Sender
  steps: Letter[]
  start: number
}
export type CampaignRecord = {
  notice: string
  id: string
  revision: string
  config: Campaign
  own: boolean
  status: 'draft' | 'active' | 'paused' | 'complete' | 'cancelled'
  total: number
  accepted: number
  skipped: number
  failed: number
  uncertain: number
}
export type Delivery = { ready: Sender[]; blocker: string; perRun: number }
export function campaignAccess(m: Member) {
  return (
    m.active &&
    (m.role === 'admin' ||
      (m.role === 'manager' && m.access.includes('Contacts') && m.access.includes('Workflows')))
  )
}
export function asRule(step: Letter, provider: Sender): Rule {
  return {
    id: 'campaign',
    name: 'Campaign',
    trigger: 'contact.created',
    stageId: '',
    channel: 'email',
    provider,
    subject: step.subject,
    body: step.body,
    delayMinutes: step.wait,
    enabled: false,
  }
}
