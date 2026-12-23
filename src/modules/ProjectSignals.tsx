import { useState } from 'react'
import { ArrowDownRight, Flag, PauseCircle } from 'lucide-react'
import type { Member, Task } from '../model'
import { byDeadline, type projectSummary } from '../project-health'
import './projects.css'

type Plan = ReturnType<typeof projectSummary>
const format = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
export function dateLabel(value: string) {
  const date = new Date(value + 'T00:00:00')
  return Number.isNaN(date.getTime()) ? value : format.format(date)
}

export function taskAnchor(id: string) {
  const row = document.getElementById('project-task-' + id)
  row?.focus({ preventScroll: true })
  row?.scrollIntoView({ block: 'center' })
}

export function ProjectSignals({
  plan,
  person,
  today,
  personal,
}: {
  plan: Plan
  person: (id: string) => string
  today: string
  personal: boolean
}) {
  const { next, blocked, overdue, byId } = plan
  const steps = next?.dependsOn ?? []
  const [expanded, expand] = useState(false)
  const waits = blocked
    .slice()
    .sort(byDeadline)
    .flatMap((task) => {
      const rows: { source: Task; target: Task; owner: string; reason: string }[] = []
      if (task.blocker)
        rows.push({
          source: task,
          target: task,
          owner: person(task.blocker.ownerId),
          reason: task.blocker.reason,
        })
      if (task.waitingOnTeam)
        rows.push({ source: task, target: task, owner: 'Another teammate', reason: 'Team prerequisite' })
      for (const id of task.dependsOn ?? []) {
        const dependency = byId.get(id)
        if (dependency && !dependency.done)
          rows.push({
            source: dependency,
            target: task,
            owner: person(dependency.assigneeId),
            reason: dependency.title,
          })
      }
      return rows
    })
  return (
    <>
      <div className="plan-score">
        <div className="plan-health">
          <span className="work-badge" data-tone={plan.tone}>
            {personal ? 'Your work · ' : ''}
            {plan.status}
          </span>
          <span className="work-small work-muted">{plan.reason}</span>
        </div>
        <span className="work-small">
          {blocked.length} waiting · {overdue.length} overdue
        </span>
      </div>
      {next && (
        <button className="plan-next" onClick={() => taskAnchor(next.id)}>
          <Flag size={18} />
          <span>
            <small>Next milestone</small>
            <strong>{next.title}</strong>
            <span className="work-muted work-small">
              {person(next.assigneeId)} ·{' '}
              {next.due ? (next.due < today ? 'Overdue · ' : 'Due ') + dateLabel(next.due) : 'No date'}
              {!!steps.length && (
                <>
                  {' '}
                  · {steps.filter((id) => byId.get(id)?.done).length}/{steps.length}{' '}
                  {personal ? 'of your ' : ''}prerequisites complete
                </>
              )}
            </span>
          </span>
          <ArrowDownRight size={16} />
        </button>
      )}
      {!!blocked.length && (
        <section className="plan-waits" aria-label="Waiting on">
          <strong className="work-inline">
            <PauseCircle size={15} /> Waiting on
          </strong>
          {waits.slice(0, expanded ? waits.length : 4).map(({ source, target, owner, reason }, i) => (
            <button key={i} onClick={() => taskAnchor(source.id)}>
              <span>
                <b>{owner}</b> · {reason}
                {source.due && (
                  <small className={source.due < today ? 'task-hold' : 'work-muted'}>
                    {' '}
                    · {source.due < today ? 'Overdue' : 'Due'} {dateLabel(source.due)}
                  </small>
                )}
              </span>
              <span className="work-muted">Holding up {target.title} ↘</span>
            </button>
          ))}
          {waits.length > 4 && (
            <button aria-expanded={expanded} onClick={() => expand(!expanded)}>
              {expanded ? 'Show fewer' : 'Show all ' + waits.length}
            </button>
          )}
        </section>
      )}
    </>
  )
}

export function TaskLinks({
  task,
  plan,
  person,
}: {
  task: Task
  plan: Plan
  person: (id: string) => string
}) {
  const holds = plan.blocking.get(task.id) ?? []
  return (
    <div className="task-links">
      {task.blocker && (
        <span className="task-hold">
          Blocked · {task.blocker.reason} · Follow-up by {person(task.blocker.ownerId)}
        </span>
      )}
      {task.waitingOnTeam && <span>Waiting on another teammate</span>}
      {task.blockingTeam && <span>Another teammate is waiting on this</span>}
      {task.dependsOn?.map((id) => {
        const first = plan.byId.get(id)
        return (
          first && (
            <button key={id} onClick={() => taskAnchor(id)}>
              {first.done ? '✓ Finished' : 'Waiting on'} · {first.title} · {person(first.assigneeId)}
              {!first.done && first.due ? ' · ' + dateLabel(first.due) : ''}
            </button>
          )
        )
      })}
      {holds.map((t) => (
        <button key={t.id} onClick={() => taskAnchor(t.id)}>
          Blocking · {t.title} · {person(t.assigneeId)}
        </button>
      ))}
    </div>
  )
}

export function TaskPlanning({
  task,
  tasks,
  members,
  team,
  person,
}: {
  task: Task
  tasks: Task[]
  members: Member[]
  team: boolean
  person: (id: string) => string
}) {
  const [blocked, setBlocked] = useState(!!task.blocker)
  const [choice, select] = useState(task.dependsOn ?? [])
  const [search, setSearch] = useState('')
  const available = tasks.filter((t) => t.id !== task.id)
  const options = available.filter((t) =>
    [t.title, person(t.assigneeId)].join(' ').toLowerCase().includes(search.toLowerCase()),
  )
  const waiting = task.waitingOnTeam || available.some((t) => choice.includes(t.id) && !t.done)
  return (
    <>
      {team && !!available.length && (
        <details className="plan-dependencies span-2">
          <summary>Prerequisites · {choice.length} selected</summary>
          <small>This work can finish once every selection is complete.</small>
          {available.length > 8 && (
            <input
              type="search"
              placeholder="Find work or assignee"
              aria-label="Search prerequisites"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.preventDefault()
              }}
            />
          )}
          <div>
            {options.map((t) => (
              <label key={t.id}>
                <input
                  type="checkbox"
                  checked={choice.includes(t.id)}
                  onChange={(e) =>
                    select(e.target.checked ? [...choice, t.id] : choice.filter((id) => id !== t.id))
                  }
                />
                <span>
                  {t.title}
                  <small>
                    {t.milestone ? 'Milestone · ' : ''}
                    {person(t.assigneeId)}
                    {t.done ? ' · Complete' : t.due ? ' · ' + dateLabel(t.due) : ''}
                  </small>
                </span>
              </label>
            ))}
            {!options.length && <small>No matches.</small>}
          </div>
        </details>
      )}
      {choice.map((id) => (
        <input key={id} type="hidden" name="dependsOn" value={id} />
      ))}
      <label className="work-inline work-small span-2">
        <input
          type="checkbox"
          name="blocked"
          checked={blocked}
          onChange={(e) => setBlocked(e.target.checked)}
        />{' '}
        Blocked by an issue or approval
      </label>
      {blocked && (
        <>
          <label className="field span-2">
            What needs to happen?
            <textarea
              name="reason"
              rows={2}
              required
              maxLength={500}
              defaultValue={task.blocker?.reason}
              placeholder="Client needs to approve the final artwork"
            />
          </label>
          <label className="field span-2">
            Who will follow up?
            <select name="followUp" defaultValue={task.blocker?.ownerId || ''}>
              <option value="">Assigned teammate</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
          <small className="work-muted span-2">
            This records responsibility without sending a notification or changing task access.
          </small>
        </>
      )}
      <label className="work-inline work-small span-2">
        <input
          type="checkbox"
          name="done"
          defaultChecked={task.done}
          disabled={!task.done && (blocked || waiting)}
        />
        {task.done && (blocked || waiting)
          ? 'Complete · uncheck to reopen before adding a blocker'
          : blocked || waiting
            ? 'Resolve blockers and prerequisites to complete'
            : 'Complete'}
      </label>
    </>
  )
}
