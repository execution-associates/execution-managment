import { describe, expect, it } from 'vitest'
import { emptyWorkspace, type Member, type Workspace } from '../src/model'
import { mergeScopedWorkspace, scopeWorkspace, validateReferences } from './access'

const member = (id: string, role: Member['role'], access: Member['access'] = []): Member => ({
  id,
  name: id,
  email: `${id}@example.com`,
  role,
  access,
  quotaGB: 1,
  active: true,
})
const admin = member('administrator', 'admin')
const manager = member('manager', 'manager', ['Pipeline', 'Contacts', 'Projects'])
const m1 = member('m1', 'member', ['Pipeline', 'Contacts', 'Projects'])
const m2 = member('m2', 'member', ['Pipeline', 'Contacts', 'Projects'])

function fixture(): Workspace {
  return {
    ...emptyWorkspace(),
    setupComplete: true,
    members: [admin, manager, m1, m2],
    contacts: [
      {
        id: 'c1',
        name: 'Ada',
        company: '',
        email: '',
        phone: '',
        smsConsent: false,
        emailConsent: false,
        notes: '',
      },
      {
        id: 'c2',
        name: 'Bo',
        company: '',
        email: '',
        phone: '',
        smsConsent: false,
        emailConsent: false,
        notes: '',
      },
    ],
    pipelines: [{ id: 'sales', name: 'Sales' }],
    stages: [
      { id: 'lead', name: 'Lead', pipelineId: 'sales', color: 'blue', outcome: 'open' },
      { id: 'won', name: 'Won', pipelineId: 'sales', color: 'green', outcome: 'won' },
      { id: 'spare', name: 'Spare', pipelineId: 'sales', color: 'gray', outcome: 'open' },
    ],
    deals: [
      {
        id: 'd2',
        title: 'Owned by m2',
        contactId: 'c1',
        stageId: 'lead',
        value: 100,
        ownerId: 'm2',
        updatedAt: '',
        notes: '',
      },
      {
        id: 'd1',
        title: 'Owned by m1',
        contactId: '',
        stageId: 'lead',
        value: 50,
        ownerId: 'm1',
        updatedAt: '',
        notes: '',
      },
    ],
    projects: [{ id: 'p1', name: 'Mine', dealId: '', ownerId: 'm1', due: '', description: '' }],
    tasks: [
      {
        id: 't1',
        title: 'Hidden',
        projectId: 'p1',
        assigneeId: 'm2',
        due: '',
        done: false,
        milestone: false,
      },
    ],
    payments: [
      { id: 'pay1', dealId: 'd2', contactId: 'c1', amount: 100, status: 'pending', url: '', createdAt: '' },
    ],
  }
}

const put = (current: Workspace, as: Member, edit: (visible: Workspace) => Partial<Workspace>) => {
  const visible = scopeWorkspace(current, as)
  return mergeScopedWorkspace(current, { ...visible, ...edit(visible) }, as)
}

it('redacts private work in both directions and keeps hidden prerequisites on ordinary edits', () => {
  const ws = fixture()
  ws.tasks.push({ ...ws.tasks[0], id: 'mine', title: 'Proof', assigneeId: 'm1', dependsOn: ['t1'] })
  const view = scopeWorkspace(ws, m1)
  expect(view.tasks).toHaveLength(1)
  expect(view.tasks[0].waitingOnTeam).toBe(true)
  expect(JSON.stringify(view.tasks)).not.toMatch(/Hidden|t1/)
  expect(scopeWorkspace(ws, m2).tasks[0].blockingTeam).toBe(true)
  const update = (changes: object) => put(ws, m1, (v) => ({ tasks: [{ ...v.tasks[0], ...changes }] }))
  expect(update({ title: 'Final proof' }).tasks.find((t) => t.id === 'mine')).toMatchObject({
    dependsOn: ['t1'],
    title: 'Final proof',
  })
  expect(() => update({ done: true })).toThrow(/prerequisites/)
  expect(() => update({ waitingOnTeam: undefined })).toThrow(/read-only/)
  expect(() => update({ dependsOn: ['t1'] })).toThrow(/manager/)
  expect(() => update({ blocker: { ownerId: 'missing', reason: 'Need review' } })).toThrow(/active teammate/)
  const released = put(ws, m2, (v) => ({ tasks: [{ ...v.tasks[0], done: true }] }))
  expect(scopeWorkspace(released, m1).tasks[0].waitingOnTeam).toBeUndefined()
  expect(JSON.stringify(released.tasks)).not.toMatch(/blockingTeam|waitingOnTeam/)
  expect(() => put(ws, m2, () => ({ tasks: [] }))).toThrow(/Unlink/)
})

describe('workspace reference integrity', () => {
  it('refuses a member deleting a contact that another member’s deal uses', () => {
    expect(() => put(fixture(), m1, (v) => ({ contacts: v.contacts.filter((c) => c.id !== 'c1') }))).toThrow(
      'This contact is still used by 1 deal and 1 payment.',
    )
  })

  it('still lets a member delete an unused contact', () => {
    const merged = put(fixture(), m1, (v) => ({ contacts: v.contacts.filter((c) => c.id !== 'c2') }))
    expect(merged.contacts.map((c) => c.id)).toEqual(['c1'])
  })

  it('refuses deleting a deal and its stage while a payment uses the deal', () => {
    expect(() =>
      put(fixture(), admin, (v) => ({
        deals: v.deals.filter((d) => d.id !== 'd2'),
        stages: v.stages.filter((s) => s.id !== 'lead'),
      })),
    ).toThrow(/still used by/)
    expect(() => put(fixture(), admin, (v) => ({ deals: v.deals.filter((d) => d.id !== 'd2') }))).toThrow(
      'This deal is still used by 1 payment.',
    )
  })

  it('refuses removing a stage that holds a deal the editor cannot see', () => {
    const current = fixture()
    current.deals = current.deals.map((d) => ({ ...d, stageId: d.id === 'd2' ? 'spare' : d.stageId }))
    expect(() => put(current, admin, (v) => ({ stages: v.stages.filter((s) => s.id !== 'spare') }))).toThrow(
      'This stage is still used by 1 deal.',
    )
  })

  it('rejects new or changed references to rows that do not exist', () => {
    expect(() =>
      put(fixture(), admin, (v) => ({
        deals: [...v.deals, { ...v.deals[0], id: 'd3', stageId: 'nope' }],
      })),
    ).toThrow('Choose an existing stage for this deal.')
    expect(() =>
      put(fixture(), m1, (v) => ({
        deals: v.deals.map((d) => (d.id === 'd1' ? { ...d, contactId: 'ghost' } : d)),
      })),
    ).toThrow('Choose an existing contact for this deal.')
    expect(() =>
      put(fixture(), admin, (v) => ({
        projects: v.projects.map((p) => ({ ...p, dealId: 'ghost' })),
      })),
    ).toThrow('Choose an existing deal for this project.')
  })

  it('accepts ordinary scoped updates, including links to rows the member cannot see', () => {
    const merged = put(fixture(), m1, (v) => ({
      deals: v.deals.map((d) => ({ ...d, stageId: 'won', contactId: 'c1', notes: 'Signed' })),
      projects: v.projects.map((p) => ({ ...p, dealId: 'd2' })),
    }))
    expect(merged.deals.find((d) => d.id === 'd1')).toMatchObject({ stageId: 'won', contactId: 'c1' })
    expect(merged.projects[0].dealId).toBe('d2')
    const moved = put(fixture(), admin, (v) => ({
      deals: v.deals.map((d) => ({ ...d, stageId: 'spare' })),
      stages: v.stages.filter((s) => s.id !== 'lead'),
    }))
    expect(moved.stages.map((s) => s.id)).toEqual(['won', 'spare'])
  })

  it('tolerates references that were already dangling until they are changed', () => {
    const legacy = fixture()
    legacy.deals[1] = { ...legacy.deals[1], stageId: 'gone', contactId: 'ghost' }
    legacy.payments[0] = { ...legacy.payments[0], dealId: 'removed-long-ago' }
    const merged = put(legacy, m1, (v) => ({ deals: v.deals.map((d) => ({ ...d, title: 'Renamed' })) }))
    expect(merged.deals.find((d) => d.id === 'd1')).toMatchObject({ title: 'Renamed', stageId: 'gone' })
    const repaired = put(legacy, m1, (v) => ({ deals: v.deals.map((d) => ({ ...d, stageId: 'lead' })) }))
    expect(repaired.deals.find((d) => d.id === 'd1')?.stageId).toBe('lead')
    expect(() => validateReferences(legacy, legacy)).not.toThrow()
  })

  it('refuses a member owner deleting a project with tasks hidden from them', () => {
    expect(() => put(fixture(), m1, () => ({ projects: [] }))).toThrow(
      'This project has 1 task assigned to other team members.',
    )
    const current = fixture()
    expect(put(current, manager, () => ({ projects: [] })).tasks).toEqual([])
    current.tasks[0].assigneeId = 'm1'
    expect(put(current, m1, () => ({ projects: [], tasks: [] })).tasks).toEqual([])
  })
})
