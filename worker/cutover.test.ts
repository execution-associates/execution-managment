import { describe, it, expect } from 'vitest'
import {
  areas,
  blankPlan,
  chatBrief,
  hasAnswers,
  holdDeals,
  planBrief,
  preferences,
  type Plan,
} from '../src/cutover'
import { buildGuidePrompt } from '../src/import-csv'

describe('Cutover planning', () => {
  it('keeps the interview optional and does not assume a prior CRM', () => {
    expect(hasAnswers(blankPlan())).toBe(false)
    expect(holdDeals(blankPlan())).toBe(false)
    const prompt = buildGuidePrompt({
      system: 'other',
      plan: { ...blankPlan(), crm: 'no' },
      entities: ['contacts'],
      method: 'csv',
    })
    expect(prompt).toContain('We do not use a CRM')
    expect(prompt).not.toContain('old system may be custom')
  })
  it('honors the choices at planning and after import, and keeps notes out of preferences', () => {
    const plan: Plan = {
      crm: 'yes',
      live: true,
      decisions: { automation: 'drop', naming: 'keep', bot: 'change', pipeline: 'change' },
      notes: { naming: 'Use member' },
      workarounds: 'Repeated tasks',
      goals: 'One handoff',
    }
    expect(holdDeals(plan)).toBe(true)
    for (const after of [false, true]) {
      const brief = planBrief(plan, after)
      expect(brief).toContain('Automations — Leave out')
      expect(brief).not.toContain('Offer paused drafts')
      expect(brief).toContain('draft goals')
      expect(brief).toContain('Use member')
      expect(brief).toContain('Repeated tasks')
      expect(brief).toContain('freeze changes')
      expect(brief).toContain('same source IDs')
      expect(brief).toContain('One handoff')
    }
    expect(preferences(plan)).toEqual({ crm: 'yes', live: true, decisions: plan.decisions })
  })
  it('keeps decisions and goals intact with wide exports and maximum note lengths', () => {
    const plan: Plan = {
      crm: 'yes',
      live: true,
      notes: {},
      workarounds: 'w'.repeat(400),
      goals: 'g'.repeat(400),
      decisions: { pipeline: 'change', bot: 'keep' },
    }
    for (const { id } of areas) plan.notes[id] = id.padEnd(160, 'n')
    const brief = buildGuidePrompt({
      plan,
      system: 'other',
      entities: ['contacts'],
      method: 'csv',
      columns: { contacts: Array(150).fill('x'.repeat(100)) },
    })
    const compact = chatBrief(brief, plan)
    expect(compact.length).toBeLessThanOrEqual(4000)
    expect(compact).toContain(planBrief(plan))
    expect(planBrief(plan, true).length).toBeLessThanOrEqual(4000)
  })
})
