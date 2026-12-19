import { flowGroupOf } from './workflow-conditions'
import type { Member, Rule } from './model'

export const agentRights = {
  api: ['Use API chat', 'Use the company’s configured models and credits. Keys stay private.'],
  cli: ['Pair a personal CLI', 'Connect Codex or Claude Code to this person’s session.'],
  email: ['Set up email automations', 'Save email workflows for review. All drafts start paused.'],
  activate: [
    'Enable own email drafts',
    'Requires Workflows and email setup. This member can turn their own AI email rules on and off. Enabled rules can send real email.',
  ],
  onboard: [
    'Onboard teammates',
    'Create new members with Overview and Calendar and get a private invite link.',
  ],
  offboard: [
    'Offboard teammates',
    'Suspend ordinary members and end their sessions. Their records stay intact.',
  ],
} as const
export type AgentRight = keyof typeof agentRights
export const agentKeys = Object.keys(agentRights) as AgentRight[]
export function allowed(member: Member, right: AgentRight) {
  return member.active && (member.role === 'admin' || Boolean(member.agentAccess?.includes(right)))
}
export const hasStudio = (member: Member) => allowed(member, 'api') || allowed(member, 'cli')
export function canToggleDraft(member: Member, rule: Rule) {
  return (
    member.role === 'member' &&
    hasStudio(member) &&
    member.access.includes('Workflows') &&
    allowed(member, 'email') &&
    allowed(member, 'activate') &&
    rule.channel === 'email' &&
    !rule.replyMode &&
    !flowGroupOf(rule.id) &&
    rule.draftedBy === member.id
  )
}
export type TeamAction = { type: 'onboard'; name: string; email: string } | { type: 'offboard'; name: string }
export function delegatedExamples(member: Member) {
  return [
    ...(allowed(member, 'email') ? ['Draft a Cloudflare welcome email for new contacts who opted in.'] : []),
    ...(allowed(member, 'onboard')
      ? ['Help me invite a new teammate. Ask for their name and work email.']
      : []),
    ...(allowed(member, 'offboard') ? ['Help me suspend a teammate. Ask for their full name.'] : []),
    'What can I do here?',
  ]
}
