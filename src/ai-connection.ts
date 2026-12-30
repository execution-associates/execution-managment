import type { Workspace } from './model'
import { allowed } from './agent-permissions'
import type { Gateway } from './assistant'

export type ConnectionScope = 'personal' | 'team'
export const scopeLabels: Record<ConnectionScope, string> = { personal: 'Just me', team: 'Whole team' }
export const validModel = /^[\w.:/-]{1,160}$/
export const connectionRoute = 'assistant/connection'
export const modelCatalogRoute = connectionRoute + '/models'

export interface ProviderModel {
  id: string
  name: string
}

export interface SavedConnection {
  hasKey: boolean
  model: string
  saved: boolean
}

export interface ConnectionScopes {
  active: ConnectionScope | null
  personal: SavedConnection | null
  team?: SavedConnection | null
}

export interface AssistantStatus {
  editable: boolean
  pair: boolean
  connections: Record<Gateway, { configured: boolean; model: string; saved: boolean }>
  scopes: Record<Gateway, ConnectionScopes>
}

// Use the normal revision-checked Team save. A custom role is authoritative
// for all its assignees, so the admin must see the roles this will change.
export function teamChatPlan({ members, customRoles }: Pick<Workspace, 'members' | 'customRoles'>) {
  const excluded = members.filter((member) => member.active && !allowed(member, 'api'))
  const affected = new Set(excluded.map((member) => member.customRoleId).filter(Boolean))
  const roles = customRoles?.filter((role) => affected.has(role.id)) ?? []
  return {
    names: excluded.map((member) => member.name),
    roleNames: roles.map((role) => role.name),
    changes: () => ({
      members: members.map((member) =>
        excluded.includes(member)
          ? { ...member, agentAccess: [...(member.agentAccess ?? []), 'api' as const] }
          : member,
      ),
      ...(roles.length
        ? {
            customRoles: customRoles!.map((role) =>
              affected.has(role.id) ? { ...role, agentAccess: [...role.agentAccess, 'api' as const] } : role,
            ),
          }
        : {}),
    }),
  }
}
