import type { Member, Rule } from './model'

export function flowGroupOf(ruleId: string) {
  return /^flow_([0-9a-f]{12})_[0-9a-f]{12}$/.exec(ruleId)?.[1]
}

export function workflowConditionProblem(rule: Rule): string | null {
  if (rule.excludeStage && (!rule.stageId || rule.trigger === 'contact.created'))
    return 'Choose a stage to exclude.'
  if (
    rule.otherwise &&
    (!flowGroupOf(rule.id) ||
      rule.stageId ||
      rule.minimumAmount !== undefined ||
      rule.trigger === 'contact.created')
  )
    return 'Use Otherwise in a visual flow without any additional filters on that branch.'
  if (!rule.replyMode) return rule.replyMemberId ? 'Choose a reply condition for this inbox.' : null
  if (rule.channel === 'chat') return 'Reply conditions require an email or SMS step.'
  if (rule.replyMode !== 'on-reply' && rule.replyMode !== 'unless-reply')
    return 'Choose a valid reply condition.'
  if (!rule.replyMemberId) return 'Select the inbox that receives replies.'
  if (!(rule.delayMinutes > 0))
    return 'Set a delay of at least one minute from the trigger to allow time for a reply.'
  return null
}

export function replyInboxAvailable(member: Member) {
  return (
    member.active && !!member.email.trim() && (member.role === 'admin' || member.access.includes('Inbox'))
  )
}

export function matchesStage(condition: Pick<Rule, 'stageId' | 'excludeStage'>, stageId?: string) {
  if (!condition.stageId) return !condition.excludeStage
  return !!stageId && (condition.excludeStage ? stageId !== condition.stageId : stageId === condition.stageId)
}
