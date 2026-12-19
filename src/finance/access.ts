import type { Member } from '../model'
export const roles = {
  read: 'View books',
  billing: 'Manage invoices',
  spend: 'Manage expenses and banking',
  books: 'Full bookkeeping',
} as const
export type FinanceRole = keyof typeof roles
export interface FinanceStatus {
  role: FinanceRole | null
  version?: number
  grants?: Record<string, FinanceRole>
  history?: { action: string; actor: string; subject: string | null; changed_at: string }[]
}
export function financeEligible(member: Member) {
  return (
    member.active &&
    (member.role === 'admin' || (member.access.includes('Contacts') && member.access.includes('Payments')))
  )
}
export function canManage(role: FinanceRole, area: 'invoices' | 'spending' | 'ledger') {
  return (
    role === 'books' ||
    (role === 'billing' && area === 'invoices') ||
    (role === 'spend' && area === 'spending')
  )
}
