import { expect, it } from 'vitest'
import type { Member } from './model'
import type { CustomRole } from './mcp-policy'
import { teamChatPlan } from './ai-connection'

it('limits bulk API chat access to active people and the custom roles they use', () => {
  const role: CustomRole = {
    id: 'agent',
    name: 'Agent',
    base: 'member',
    access: ['Inbox'],
    agentAccess: ['readInbox'],
    tools: [],
  }
  const member: Member = {
    id: 'm',
    name: 'Dana',
    role: 'member',
    email: 'd@example.org',
    active: true,
    quotaGB: 1,
    access: ['Inbox'],
  }
  const members: Member[] = [
    member,
    { ...member, name: 'Kim', customRoleId: 'agent', agentAccess: ['readInbox'] },
    { ...member, role: 'admin' },
    { ...member, active: false, customRoleId: 'trial' },
    { ...member, agentAccess: ['api', 'cli'] },
  ]
  const plan = teamChatPlan({ members, customRoles: [role, { ...role, id: 'trial', name: 'Trial' }] })
  expect(plan.names).toEqual(['Dana', 'Kim'])
  expect(plan.roleNames).toEqual(['Agent'])
  const next = plan.changes()
  expect(next.members.map((m) => m.agentAccess)).toEqual([
    ['api'],
    ['readInbox', 'api'],
    undefined,
    undefined,
    ['api', 'cli'],
  ])
  expect(next.customRoles?.map((role) => role.agentAccess)).toEqual([['readInbox', 'api'], ['readInbox']])
  expect(role.agentAccess).toEqual(['readInbox'])
  expect(member.agentAccess).toBeUndefined()
})
