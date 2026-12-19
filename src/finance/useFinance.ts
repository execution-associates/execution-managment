import { useCallback, useEffect, useRef, useState } from 'react'
import { http, run } from '../client'
import { FinanceStatus as FinanceStatusSchema } from '../contracts'
import type { Member } from '../model'
import { financeEligible, type FinanceStatus, type FinanceRole } from './access'

type Change =
  { action: 'enable' | 'disable' } | { action: 'grant'; memberId: string; role: FinanceRole | 'none' }
export function useFinance(member: Member | undefined, demo: boolean, section: string) {
  const id = !demo && member && financeEligible(member) ? member.id : ''
  const [snapshot, set] = useState<{ id: string; data?: FinanceStatus; error?: string }>()
  const sequence = useRef(0)
  const reload = useCallback(async () => {
    const request = ++sequence.current
    if (!id) {
      set(undefined)
      return
    }
    try {
      const data = await run(http.get(FinanceStatusSchema, 'finance/status'))
      if (sequence.current === request) set({ id, data })
    } catch (e) {
      if (sequence.current === request) set({ id, error: (e as Error).message })
    }
  }, [id])
  const onBooks = section === 'Payments'
  useEffect(() => {
    void reload()
    if (id) window.addEventListener('focus', reload)
    return () => {
      sequence.current++
      window.removeEventListener('focus', reload)
    }
  }, [reload, onBooks])
  const state = snapshot?.id === id ? snapshot : undefined
  async function update(change: Change) {
    if (!id || state?.data?.version === undefined) throw Error('Refresh to check your Finance access.')
    const request = ++sequence.current
    try {
      const data = await run(
        http.post(FinanceStatusSchema, 'finance/status', {
          ...change,
          version: state.data.version,
        }),
      )
      if (sequence.current === request) set({ id, data })
      else await reload()
    } catch (e) {
      await reload()
      throw e
    }
  }
  return { data: state?.data, error: state?.error, active: !!state?.data?.role, reload, update }
}
export type FinanceControl = ReturnType<typeof useFinance>
