import { permissions, type PersonalTool } from './mcp-policy'

export const oauthScopes = ['crm:read', 'crm:write'] as const
export type OAuthScope = (typeof oauthScopes)[number]

// Team requests are confirmed in the CRM against an active personal key, so they stay key-only.
export const consentTools = (grants: PersonalTool[]) =>
  grants.filter((tool) => permissions[tool].mode !== 'Review')
export const scopeTools = (tools: PersonalTool[], scopes: readonly OAuthScope[]) =>
  tools.filter((tool) => scopes.includes(permissions[tool].mode === 'Read' ? 'crm:read' : 'crm:write'))

export type OAuthReview = {
  app: string
  local: boolean
  returnsTo: string
  member: { name: string; email: string }
  company: string
  tools: PersonalTool[]
  version: string
}
export type OAuthConnection = {
  id: string
  name: string
  tools: PersonalTool[]
  createdAt: string
  lastUsed?: string
  lastTool?: PersonalTool
}

const prefix = '#mcp-authorize?'
export const isMcpOAuthRequest = (hash = location.hash) => hash.startsWith(prefix)
export function readOAuthRequest(hash: string) {
  const values: Record<string, string> = {}
  for (const [key, value] of new URLSearchParams(hash.slice(prefix.length))) {
    if (Object.hasOwn(values, key)) return null
    values[key] = value
  }
  return values
}
