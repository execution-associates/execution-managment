import { flowGroupOf } from './workflow-conditions'
import type { Member, Rule, Section } from './model'

export const agentRights = {
  api: ['Use API chat', 'Use a personal API key or the workspace’s shared models and credits.'],
  cli: ['Pair a personal CLI', 'Connect Codex or Claude Code to this person’s session.'],
  appearance: ['Customize personal view', 'Review changes to your own dashboard and appearance.'],
  readCalendar: [
    'Read calendar',
    'Your own and shared CRM events. Private calendars of teammates are excluded.',
  ],
  readProjects: ['Read projects and tasks', 'Only projects and work visible to you.'],
  readPipeline: ['Read sales pipeline', 'Visible stages, deal names and amounts.'],
  readContacts: ['Search contacts and lists', 'Names, companies, tags and saved list names.'],
  readInbox: ['Read Inbox summaries', 'Sender, date and subject from your own mailbox.'],
  readMailBody: ['Read message text', 'Requires Inbox summaries. Only your own messages.'],
  readFiles: [
    'Find accessible files',
    'Names, dates and sizes for files you own or can access. No file contents or sharing links.',
  ],
  readSocial: ['Read social posts', 'Visible post text, status and schedule.'],
  readPayments: ['Read payments', 'Visible amounts, dates and status.'],
  readWorkflows: ['Read automations', 'Names, triggers and status of visible rules.'],
  contactList: ['Create lists', 'Create a reviewed contact list.'],
  mailDraft: ['Save email drafts', 'Save drafts in your own Inbox. Does not send email.'],
  campaign: ['Prepare campaigns', 'Requires campaign manager access. Scheduling requires a second review.'],
  agenda: [
    'Schedule my agenda',
    'Email your own calendar and tasks to yourself. Requires both read permissions.',
  ],
  writeTasks: ['Manage own tasks', 'Review creating or completing tasks assigned to you.'],
  writeCalendar: ['Add personal events', 'Review events for your own calendar.'],
  moveDeals: ['Move deals', 'Review stage changes. Existing automations may run.'],
  draftSocial: ['Draft social posts', 'Review unscheduled posts.'],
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
const sections: Partial<Record<AgentRight, Section[]>> = {
  readFiles: ['Files'],
  readContacts: ['Contacts'],
  contactList: ['Contacts'],
  readPipeline: ['Pipeline'],
  moveDeals: ['Pipeline'],
  readCalendar: ['Calendar'],
  writeCalendar: ['Calendar'],
  readProjects: ['Projects'],
  writeTasks: ['Projects'],
  readPayments: ['Payments'],
  readInbox: ['Inbox'],
  readMailBody: ['Inbox'],
  mailDraft: ['Inbox'],
  readSocial: ['Social'],
  draftSocial: ['Social'],
  readWorkflows: ['Workflows'],
  campaign: ['Workflows', 'Contacts'],
  agenda: ['Projects', 'Calendar', 'Inbox'],
}
const needs: Partial<Record<AgentRight, AgentRight[]>> = {
  readMailBody: ['readInbox'],
  agenda: ['readCalendar', 'readProjects'],
  writeTasks: ['readProjects'],
  writeCalendar: ['readCalendar'],
  moveDeals: ['readPipeline'],
  draftSocial: ['readSocial'],
}
export function canGrant(member: Pick<Member, 'access' | 'role' | 'agentAccess'>, right: AgentRight) {
  return (
    member.role === 'admin' ||
    ((right !== 'campaign' || member.role === 'manager') &&
      (sections[right] ?? []).every((s) => member.access.includes(s)) &&
      (needs[right] ?? []).every((k) => member.agentAccess?.includes(k)))
  )
}
export function allowed(member: Member, right: AgentRight) {
  return (
    member.active &&
    (member.role === 'admin' || (canGrant(member, right) && Boolean(member.agentAccess?.includes(right))))
  )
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
