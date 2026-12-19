import { describe, expect, it } from 'vitest'
import type { Deal, Rule } from '../src/model'
import {
  applyFlow,
  coincidingBranches,
  compileFlow,
  duplicateFlow,
  evaluateBranches,
  flowGroupOf,
  flowProblems,
  flowsFromRules,
  formatDuration,
  moveStep,
  newBranch,
  newFlow,
  newStep,
  type Flow,
} from '../src/workflow-designer'
import { meetsWorkflowMinimum, validateWorkflowDraft } from '../src/workflow-template'

function sampleFlow(): Flow {
  const flow = newFlow('deal.stage_changed')
  flow.name = 'Qualified follow-up'
  const small = { ...flow.branches[0], label: 'Every deal', stageId: 'qualified' }
  const large = { ...newBranch('Large deals'), stageId: 'qualified', minimumAmount: 5000 }
  const lost = { ...newBranch('Lost'), stageId: 'lost' }
  small.steps = [
    { ...newStep(flow, 'chat'), waitMinutes: 0 },
    { ...newStep(flow, 'email'), waitMinutes: 30 },
    { ...newStep(flow, 'sms'), waitMinutes: 1440 },
  ]
  large.steps = [{ ...newStep(flow, 'email'), waitMinutes: 60 }]
  lost.steps = [{ ...newStep(flow, 'email'), waitMinutes: 10 }]
  return { ...flow, branches: [small, large, lost] }
}

const standalone: Rule = {
  id: 'b0b6f4a2-2f0c-4a53-9a55-0d8f2a1c1c11',
  name: 'Confirm a deposit',
  trigger: 'payment.received',
  stageId: '',
  channel: 'email',
  provider: 'cloudflare',
  subject: 'Thanks',
  body: 'Received.',
  delayMinutes: 0,
  enabled: true,
}

describe('visual workflow builder', () => {
  it('round-trips excluded stages, Otherwise and reply conditions and previews their branch routing', () => {
    const flow = sampleFlow()
    const [first, second, last] = flow.branches
    first.excludeStage = true
    second.stageId = 'lost'
    Object.assign(last, { stageId: '', otherwise: true })
    Object.assign(first.steps[1], { replyMode: 'on-reply', replyMemberId: 'admin' })
    Object.assign(first.steps[2], { replyMode: 'unless-reply', replyMemberId: 'admin' })
    expect(flowProblems(flow)).toEqual([])
    expect(evaluateBranches(flow, { stageId: 'qualified', dealValue: 5_000 }).map((row) => row.runs)).toEqual(
      [false, false, true],
    )
    expect(evaluateBranches(flow, { stageId: 'lost', dealValue: 5_000 }).map((row) => row.runs)).toEqual([
      true,
      true,
      false,
    ])
    expect(coincidingBranches(flow, last.id)).toEqual([])
    expect(coincidingBranches(flow, first.id)).toEqual([second])
    const rules = compileFlow(flow)
    expect(compileFlow(flowsFromRules(rules)[0])).toEqual(rules)
  })
  it('rejects ambiguous fallbacks, missing inboxes, unsupported reply channels and impossible deadlines', () => {
    const flow = sampleFlow()
    Object.assign(flow.branches[1], { otherwise: true, stageId: '', minimumAmount: undefined })
    Object.assign(flow.branches[2], { otherwise: true, stageId: '' })
    expect(flowProblems(flow).some((row) => row.message.includes('only one Otherwise'))).toBe(true)
    const wait: Rule = { ...standalone, replyMode: 'on-reply', delayMinutes: 1 }
    expect(validateWorkflowDraft(wait)).toMatch(/inbox/)
    wait.replyMemberId = 'owner'
    expect(validateWorkflowDraft({ ...wait, delayMinutes: 0 })).toMatch(/one minute/)
    expect(validateWorkflowDraft({ ...wait, channel: 'chat', provider: 'slack' })).toMatch(/email or SMS/)
    expect(validateWorkflowDraft({ ...wait, excludeStage: true })).toMatch(/stage/)
    expect(validateWorkflowDraft({ ...wait, otherwise: true })).toMatch(/visual flow/)
  })
  it('compiles each step to a valid, paused rule with branch filters and cumulative delays', () => {
    const flow = sampleFlow()
    const rules = compileFlow(flow)
    expect(rules.map((rule) => rule.delayMinutes)).toEqual([0, 30, 1470, 60, 10])
    expect(rules.map((rule) => rule.stageId)).toEqual([
      'qualified',
      'qualified',
      'qualified',
      'qualified',
      'lost',
    ])
    expect(rules.map((rule) => rule.minimumAmount)).toEqual([
      undefined,
      undefined,
      undefined,
      5000,
      undefined,
    ])
    expect(Object.hasOwn(rules[0], 'minimumAmount')).toBe(false)
    expect(rules[1].name).toBe('Qualified follow-up › Every deal › Step 2 · Email')
    expect(rules[0]).toMatchObject({ channel: 'chat', provider: 'slack', subject: '' })
    for (const rule of rules) {
      expect(rule.enabled).toBe(false)
      expect(flowGroupOf(rule.id)).toBe(flow.groupId)
      expect(validateWorkflowDraft(rule)).toBeNull()
    }
    expect(flowProblems(flow)).toEqual([])
  })

  it('keeps the enabled state of saved steps and pauses only new ones', () => {
    const flow = sampleFlow()
    const saved = compileFlow(flow).map((rule, index) => ({ ...rule, enabled: index === 0 }))
    flow.branches[2].steps.push(newStep(flow, 'sms'))
    expect(compileFlow(flow, saved).map((rule) => rule.enabled)).toEqual([
      true,
      false,
      false,
      false,
      false,
      false,
    ])
  })

  it('rebuilds a saved flow from its rules, whatever their order', () => {
    const flow = sampleFlow()
    const rules = compileFlow(flow)
    const [loaded] = flowsFromRules([standalone, ...rules].reverse())
    expect(flowsFromRules([standalone])).toEqual([])
    expect(loaded).toMatchObject({ groupId: flow.groupId, name: flow.name, trigger: flow.trigger })
    expect(
      loaded.branches.map(({ label, stageId, minimumAmount }) => [label, stageId, minimumAmount]),
    ).toEqual(
      expect.arrayContaining([
        ['Every deal', 'qualified', undefined],
        ['Large deals', 'qualified', 5000],
        ['Lost', 'lost', undefined],
      ]),
    )
    const every = loaded.branches.find(({ label }) => label === 'Every deal')
    expect(every?.steps.map(({ channel, waitMinutes }) => [channel, waitMinutes])).toEqual([
      ['chat', 0],
      ['email', 30],
      ['sms', 1440],
    ])
    expect(new Set(compileFlow(loaded))).toEqual(new Set(rules))
  })

  it('falls back to generated labels when a step was renamed in the rule editor', () => {
    const rules = compileFlow(sampleFlow()).map((rule) => ({ ...rule, name: 'Renamed' }))
    const [loaded] = flowsFromRules(rules)
    expect(loaded.name).toBe('Renamed')
    expect(loaded.branches.map(({ label }) => label)).toEqual(['Branch 1', 'Branch 2', 'Branch 3'])
  })

  it('replaces only its own rules when saved, including removed steps', () => {
    const flow = sampleFlow()
    const other = { ...standalone, id: 'c1', name: 'Other' }
    const before = [standalone, ...compileFlow(flow), other]
    const loadedIds = compileFlow(flow).map(({ id }) => id)
    flow.branches = flow.branches.slice(0, 1)
    flow.branches[0].steps = flow.branches[0].steps.slice(1)
    const after = applyFlow(before, flow, loadedIds)
    expect(after.map(({ id }) => id)).toEqual([
      standalone.id,
      ...flow.branches[0].steps.map(({ id }) => id),
      'c1',
    ])
    expect(after[0]).toBe(standalone)
    expect(applyFlow([standalone], flow, []).map(({ id }) => id)[0]).toBe(standalone.id)
  })

  it('reorders steps within a branch and moves them across branches with their wait', () => {
    const flow = sampleFlow()
    const [chat, email, sms] = flow.branches[0].steps
    const down = moveStep(flow, chat.id, flow.branches[0].id, 2)
    expect(down.branches[0].steps.map(({ id }) => id)).toEqual([email.id, chat.id, sms.id])
    expect(
      compileFlow(down)
        .slice(0, 3)
        .map((rule) => rule.delayMinutes),
    ).toEqual([30, 30, 1470])
    const across = moveStep(flow, sms.id, flow.branches[2].id, 0)
    expect(across.branches[0].steps).toHaveLength(2)
    expect(across.branches[2].steps[0]).toBe(sms)
    expect(compileFlow(across).find(({ id }) => id === sms.id)).toMatchObject({
      stageId: 'lost',
      delayMinutes: 1440,
    })
    expect(moveStep(flow, 'missing', flow.branches[0].id, 0)).toBe(flow)
  })

  it('reports which branches an event starts with the delivery filters', () => {
    const flow = sampleFlow()
    const runs = (scenario: Parameters<typeof evaluateBranches>[1]) =>
      evaluateBranches(flow, scenario).map((outcome) => outcome.runs)
    expect(runs({ stageId: 'qualified', dealValue: 8000 })).toEqual([true, true, false])
    expect(runs({ stageId: 'qualified', dealValue: 4999.99 })).toEqual([true, false, false])
    expect(runs({ stageId: 'lost', dealValue: 8000 })).toEqual([false, false, true])
    expect(runs({ stageId: 'other' })).toEqual([false, false, false])

    const rules = compileFlow(flow)
    for (const value of [0, 4999.99, 5000, 9000])
      for (const stageId of ['qualified', 'lost']) {
        const deal = { value, stageId } as Deal
        const expected = flow.branches.map((branch) =>
          rules
            .filter((rule) => branch.steps.some(({ id }) => id === rule.id))
            .every((rule) => (!rule.stageId || rule.stageId === stageId) && meetsWorkflowMinimum(rule, deal)),
        )
        expect(runs({ stageId, dealValue: value })).toEqual(expected)
      }

    const payments = { ...flow, trigger: 'payment.received' as const }
    expect(
      evaluateBranches(payments, { stageId: 'qualified', dealValue: 9000, amount: 100 }).map(
        ({ runs }) => runs,
      ),
    ).toEqual([true, false, false])
    expect(
      evaluateBranches(payments, { stageId: 'qualified', dealValue: 9000 }).map(({ runs }) => runs),
    ).toEqual([true, false, false])
  })

  it('names the branches that can run together and drops filters for contact triggers', () => {
    const flow = sampleFlow()
    const [every, large, lost] = flow.branches
    expect(coincidingBranches(flow, every.id).map(({ label }) => label)).toEqual(['Large deals'])
    expect(coincidingBranches(flow, lost.id)).toEqual([])
    const any = { ...flow, branches: [every, { ...lost, stageId: '' }] }
    expect(coincidingBranches(any, every.id)).toHaveLength(1)

    const contacts: Flow = {
      ...flow,
      trigger: 'contact.created',
      branches: [every, large].map((branch) => ({
        ...branch,
        steps: branch.steps.map((step) => ({ ...step, subject: 'Hello', body: 'Welcome.' })),
      })),
    }
    expect(compileFlow(contacts).every((rule) => !rule.stageId && rule.minimumAmount === undefined)).toBe(
      true,
    )
    expect(evaluateBranches(contacts, {}).map(({ runs }) => runs)).toEqual([true, true])
    expect(coincidingBranches(contacts, every.id)).toHaveLength(1)
    expect(flowProblems(contacts)).toEqual([])
  })

  it('blocks saving incomplete or out-of-range flows', () => {
    const flow = sampleFlow()
    expect(flowProblems({ ...flow, name: ' ' })[0].message).toContain('Name the flow')
    const empty = { ...flow, branches: [{ ...flow.branches[0], steps: [] }] }
    expect(flowProblems(empty)).toEqual([
      { branchId: empty.branches[0].id, message: 'Add a step to this branch.' },
    ])
    const [first, second] = flow.branches[0].steps
    const late = {
      ...flow,
      branches: [{ ...flow.branches[0], steps: [first, { ...second, waitMinutes: 525_601 }] }],
    }
    expect(flowProblems(late)).toEqual([expect.objectContaining({ stepId: second.id })])
    const fraction = { ...flow, branches: [{ ...flow.branches[0], steps: [{ ...first, waitMinutes: 1.5 }] }] }
    expect(flowProblems(fraction)[0].message).toContain('whole-number')
    const hidden = {
      ...flow,
      branches: [{ ...flow.branches[0], steps: [{ ...first, body: '{{contact.email}}' }] }],
    }
    expect(flowProblems(hidden)[0].message).toContain('contact.email')
    const negative = { ...flow, branches: [{ ...flow.branches[1], minimumAmount: -1 }] }
    expect(flowProblems(negative).map(({ message }) => message)).toContain(
      'Use a nonnegative minimum amount.',
    )
  })

  it('duplicates a flow as new paused steps', () => {
    const flow = sampleFlow()
    flow.branches[0].steps[0].enabled = true
    const copy = duplicateFlow(flow)
    const ids = new Set(compileFlow(flow).map(({ id }) => id))
    expect(copy.groupId).not.toBe(flow.groupId)
    expect(copy.name).toBe('Qualified follow-up copy')
    expect(compileFlow(copy).some(({ id, enabled }) => ids.has(id) || enabled)).toBe(false)
    expect(formatDuration(1470)).toBe('1 d 30 min')
    expect(formatDuration(0)).toBe('0 min')
  })
})
