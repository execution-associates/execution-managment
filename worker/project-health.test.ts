import { expect, it } from 'vitest'
import type { Project, Task } from '../src/model'
import { planProblem, projectSummary, projectPlans } from '../src/project-health'
import { validateWorkspace } from './access'
import { emptyWorkspace } from '../src/model'

const project: Project = {
  id: 'p',
  name: 'Launch',
  due: '2027-01-10',
  ownerId: 'lee',
  description: '',
  dealId: '',
}
function task(id: string, fields: Partial<Task> = {}): Task {
  return {
    id,
    title: id,
    projectId: 'p',
    milestone: false,
    done: false,
    due: '2027-01-05',
    assigneeId: 'lee',
    ...fields,
  }
}
const a = task('a')
const b = task('b', { milestone: true, dependsOn: ['a'], due: '2027-01-07' })
const done = (t: Task) => ({ ...t, done: true })
const status = (today: string, ...tasks: Task[]) => projectSummary(project, tasks, today).status

it('distinguishes planned handoffs, overdue work, missed milestones and completion', () => {
  expect(status('2027-01-05', a, b)).toBe('On track')
  expect(status('2027-01-06', a, b)).toBe('At risk')
  expect(status('2027-01-08', a, b)).toBe('Off track')
  expect(status('2027-01-11', task('x', { due: '' }))).toBe('Off track')
  expect(status('2027-01-11', done(a), done(b))).toBe('Complete')
  expect(status('2027-01-03')).toBe('No work')
  expect(projectSummary(project, [task('x', { due: '' })], '2027-01-11', true).status).toBe('No dates')
})
it('flags blockers, reversed dates and work due today that is waiting', () => {
  expect(status('2027-01-01', task('a', { due: '2027-01-08' }), b)).toBe('At risk')
  expect(status('2027-01-01', task('a', { due: '2027-01-11' }))).toBe('At risk')
  expect(status('2027-01-05', task('a', { waitingOnTeam: true }))).toBe('At risk')
  expect(status('2027-01-01', task('a', { blocker: { reason: 'Review', ownerId: 'lee' } }))).toBe('At risk')
})
it('releases a milestone only after the last prerequisite and recalculates on reopen', () => {
  const c = task('c')
  const m = { ...b, dependsOn: ['a', 'c'] }
  const plan = (first: Task) =>
    projectPlans([project], [done(a), first, m, task('later', { milestone: true, due: '' })], '2027-01-01')[0]
  expect(plan(c).blocking.get('c')).toEqual([m])
  expect(plan(c).next).toBe(m)
  expect(plan(done(c)).blocked).toEqual([])
  expect(plan(c).blocked).toEqual([m])
  expect(planProblem([a, done(b)])).toMatch(/reopen/)
})
it('rejects cycles, duplicates, deleted prerequisites, self-links and cross-project links', () => {
  for (const list of [
    [a, { ...b, dependsOn: ['a', 'a'] }],
    [b],
    [{ ...a, dependsOn: ['a'] }],
    [{ ...a, projectId: 'other' }, b],
    [{ ...a, dependsOn: ['c'] }, b, task('c', { dependsOn: ['b'] })],
  ])
    expect(planProblem(list)).toBeTruthy()
  expect(planProblem([done(a), done(b)])).toBeUndefined()
  expect(
    planProblem(
      Array.from({ length: 5000 }, (_, i) => task(String(i), { dependsOn: i ? [String(i - 1)] : [] })),
    ),
  ).toBeUndefined()
})
it('validates new metadata and still accepts legacy tasks', () => {
  expect(validateWorkspace({ ...emptyWorkspace(), tasks: [a] }).tasks).toEqual([a])
  for (const reason of ['   ', 'x'.repeat(501)])
    expect(() =>
      validateWorkspace({ ...emptyWorkspace(), tasks: [{ ...a, blocker: { ownerId: 'lee', reason } }] }),
    ).toThrow()
})
