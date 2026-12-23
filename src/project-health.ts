import type { Project, Task } from './model'

export function byDeadline(a: Task, b: Task) {
  return Number(a.done) - Number(b.done) || (a.due || 'z').localeCompare(b.due || 'z')
}

export function waiting(task: Task, byId: Map<string, Task>) {
  return (
    !task.done && !!(task.blocker || task.waitingOnTeam || task.dependsOn?.some((id) => !byId.get(id)?.done))
  )
}

// Kahn's algorithm avoids deep recursion on large imported plans.
export function planProblem(tasks: Task[]) {
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const counts = new Map<string, number>()
  const next = new Map<string, string[]>()
  const ready: string[] = []
  for (const t of tasks) {
    const ids = t.dependsOn ?? []
    if (ids.length > 100 || new Set(ids).size !== ids.length)
      return 'Choose up to 100 distinct prerequisites.'
    if (t.done && (t.blocker || t.waitingOnTeam)) return 'Resolve the blocker before marking this complete.'
    if (!ids.length) ready.push(t.id)
    counts.set(t.id, ids.length)
    for (const id of ids) {
      const parent = byId.get(id)
      if (!parent || parent.projectId !== t.projectId || id === t.id)
        return 'Choose other work in the same project. Unlink prerequisites before removing them.'
      if (t.done && !parent.done)
        return 'Complete the prerequisites first, or reopen dependent work before reopening its prerequisite.'
      const children = next.get(id) ?? []
      children.push(t.id)
      next.set(id, children)
    }
  }
  for (const id of ready) {
    for (const child of next.get(id) ?? []) {
      const n = counts.get(child)! - 1
      counts.set(child, n)
      if (!n) ready.push(child)
    }
  }
  if (ready.length !== tasks.length) return 'These links form a cycle. Remove a prerequisite and try again.'
}

export function projectSummary(project: Project, tasks: Task[], today: string, personal = false) {
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const open = tasks.filter((t) => !t.done)
  const complete = tasks.length - open.length
  const milestones = open.filter((t) => t.milestone).sort(byDeadline)
  const overdue = open.filter((t) => t.due && t.due < today)
  const blocked = open.filter((t) => waiting(t, byId))
  const blocking = new Map<string, Task[]>()
  const due = personal ? '' : project.due
  let conflict = false
  for (const t of open) {
    if (due && t.due && t.due > due) conflict = true
    for (const id of t.dependsOn ?? []) {
      const first = byId.get(id)
      if (!first || first.done) continue
      if (t.due && first.due && first.due > t.due) conflict = true
      const affected = blocking.get(id) ?? []
      affected.push(t)
      blocking.set(id, affected)
    }
  }
  function health() {
    if (tasks.length && !open.length) return ['Complete', 'All work finished.', 'green']
    if (due && due < today) return ['Off track', 'The project deadline has passed.', 'red']
    if (!tasks.length) return ['No work', 'Add a task or milestone to track progress.', '']
    if (overdue.some((t) => t.milestone)) return ['Off track', 'A milestone is overdue.', 'red']
    if (overdue.length) return ['At risk', 'There is overdue work.', 'brass']
    if (blocked.some((t) => t.blocker)) return ['At risk', 'An unresolved blocker needs attention.', 'brass']
    if (conflict) return ['At risk', 'A prerequisite or task is due after its deadline.', 'brass']
    if (blocked.some((t) => t.due === today) || (due === today && blocked.length))
      return ['At risk', 'Work due today is still waiting.', 'brass']
    if (!due && !open.some((t) => t.due)) return ['No dates', 'Add due dates to assess the schedule.', '']
    return ['On track', 'No missed dates or known schedule conflicts.', 'green']
  }
  const [status, reason, tone] = health()
  return {
    project,
    tasks,
    byId,
    blocking,
    blocked,
    overdue,
    next: milestones[0],
    complete,
    percent: tasks.length ? Math.round((100 * complete) / tasks.length) : 0,
    status,
    reason,
    tone,
  }
}

export function projectPlans(projects: Project[], tasks: Task[], today: string, personal = false) {
  const groups = new Map<string, Task[]>()
  for (const task of tasks) {
    const group = groups.get(task.projectId) ?? []
    group.push(task)
    groups.set(task.projectId, group)
  }
  return projects.map((p) => projectSummary(p, groups.get(p.id) ?? [], today, personal))
}

export function projectBrief(projects: Project[], tasks: Task[], asOf: string, personal: boolean) {
  return projectPlans(projects, tasks, asOf, personal).map(
    ({ project, status, reason, percent, next, blocked, overdue }) => ({
      id: project.id,
      name: project.name,
      due: project.due,
      asOf,
      scope: personal ? 'assigned work' : 'whole project',
      status,
      reason,
      percent,
      nextMilestoneId: next?.id ?? null,
      waiting: blocked.length,
      overdue: overdue.length,
    }),
  )
}
