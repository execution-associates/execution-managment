import { useState, type FormEvent } from 'react'
import {
  CalendarDays,
  CheckCircle2,
  Circle,
  Flag,
  FolderKanban,
  Link2,
  Pencil,
  Plus,
  Search,
  Trash2,
  UserRound,
} from 'lucide-react'
import { newId, type PageProps, type Project, type Task } from '../model'
import { useDealPicker } from '../deal-picker'
import { searchDestination } from '../workspace-search'
import { Modal, PageHeader } from '../ui'
import './work.css'

const displayDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })

function dateLabel(value: string) {
  const date = new Date(value + 'T00:00:00')
  return Number.isNaN(date.getTime()) ? value : displayDate.format(date)
}

function progress(tasks: Task[]) {
  const complete = tasks.filter((task) => task.done).length
  return { complete, percent: tasks.length ? Math.round((complete / tasks.length) * 100) : 0 }
}

type Editor = { type: 'project'; value: Project } | { type: 'task'; value: Task }

function upsert<T extends { id: string }>(items: T[], value: T): T[] {
  return items.some((item) => item.id === value.id)
    ? items.map((item) => (item.id === value.id ? value : item))
    : [...items, value]
}

export default function Projects({
  data,
  me,
  save,
  go,
  openId,
  demo,
  dealTotals,
}: PageProps & { openId?: string }) {
  const [selectedId, setSelectedId] = useState(() =>
    openId?.startsWith('task:')
      ? (data.tasks.find((task) => task.id === openId.slice(5))?.projectId ?? '')
      : (openId ?? ''),
  )
  const [search, setSearch] = useState('')
  const [editor, setEditor] = useState<Editor | null>(null)
  const [pendingDelete, setPendingDelete] = useState<Editor | null>(null)
  const [working, setWorking] = useState(false)

  const picker = useDealPicker({ data, demo, dealTotals }, editor?.type === 'project')
  const team = me.role !== 'member'
  const members = data.members.filter((member) => member.active)
  const query = search.trim().toLowerCase()
  const projects = data.projects.filter((project) => {
    const owner = data.members.find((member) => member.id === project.ownerId)?.name || ''
    const deal = data.deals.find((item) => project.dealId === item.id)?.title || ''
    return [project.name, project.description, owner, deal].some((value) =>
      value.toLowerCase().includes(query),
    )
  })
  const project = projects.find((item) => item.id === selectedId) ?? projects[0]
  const tasks = project ? data.tasks.filter((task) => task.projectId === project.id) : []
  const completion = progress(tasks)
  const deal = project && data.deals.find((item) => item.id === project.dealId)
  const owner = project && data.members.find((member) => member.id === project.ownerId)
  const canManageProject = !!project && (team || project.ownerId === me.id)
  const canEditTask = (task: Task) => team || task.assigneeId === me.id

  function newProject() {
    setEditor({
      type: 'project',
      value: { id: newId(), name: '', description: '', ownerId: me.id, dealId: '', due: '' },
    })
  }

  function newTask(milestone: boolean) {
    if (!project) return
    setEditor({
      type: 'task',
      value: {
        id: newId(),
        title: '',
        projectId: project.id,
        assigneeId: me.id,
        due: '',
        done: false,
        milestone,
      },
    })
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editor || working) return
    const fields = new FormData(event.currentTarget)
    const value = (name: string) => String(fields.get(name) ?? '').trim()
    setWorking(true)
    try {
      if (editor.type === 'project') {
        const next: Project = {
          ...editor.value,
          name: value('name'),
          description: value('description'),
          ownerId: value('ownerId') || editor.value.ownerId,
          dealId: value('dealId'),
          due: value('due'),
        }
        if (next.name && (await save({ projects: upsert(data.projects, next) }, 'Project saved'))) {
          setSelectedId(next.id)
          setSearch('')
          setEditor(null)
        }
      } else {
        const next: Task = {
          ...editor.value,
          title: value('title'),
          assigneeId: value('assigneeId') || editor.value.assigneeId,
          due: value('due'),
          done: fields.has('done'),
        }
        if (
          next.title &&
          (await save({ tasks: upsert(data.tasks, next) }, next.milestone ? 'Milestone saved' : 'Task saved'))
        ) {
          setEditor(null)
        }
      }
    } finally {
      setWorking(false)
    }
  }

  async function toggle(task: Task) {
    if (working) return
    setWorking(true)
    try {
      await save(
        { tasks: upsert(data.tasks, { ...task, done: !task.done }) },
        task.done ? 'Reopened' : 'Marked complete',
      )
    } finally {
      setWorking(false)
    }
  }

  async function remove() {
    if (!pendingDelete || working) return
    setWorking(true)
    try {
      const id = pendingDelete.value.id
      const patch =
        pendingDelete.type === 'project'
          ? {
              projects: data.projects.filter((item) => item.id !== id),
              tasks: data.tasks.filter((item) => item.projectId !== id),
            }
          : { tasks: data.tasks.filter((item) => item.id !== id) }
      if (await save(patch, pendingDelete.type === 'project' ? 'Project removed' : 'Task removed')) {
        setPendingDelete(null)
      }
    } finally {
      setWorking(false)
    }
  }

  function taskList(milestone: boolean) {
    const matching = tasks
      .filter((task) => task.milestone === milestone)
      .sort((a, b) => Number(a.done) - Number(b.done) || (a.due || '9999').localeCompare(b.due || '9999'))
    const Icon = milestone ? Flag : CheckCircle2
    const itemName = milestone ? 'milestone' : 'task'

    return (
      <section className="work-panel">
        <div className="work-panel-head">
          <div className="work-inline">
            <Icon size={16} aria-hidden="true" />
            <h3>{milestone ? 'Milestones' : 'Tasks'}</h3>
          </div>
          <button className="work-button" onClick={() => newTask(milestone)}>
            <Plus size={14} /> Add {itemName}
          </button>
        </div>
        <div className="work-panel-body work-task-list">
          {matching.length === 0 ? (
            <div className="work-empty">
              <p>{milestone ? 'No milestones yet.' : 'No tasks yet.'}</p>
            </div>
          ) : (
            matching.map((task) => {
              const assignee = data.members.find((member) => member.id === task.assigneeId)
              const editable = canEditTask(task)
              return (
                <div
                  key={task.id}
                  className="work-task"
                  data-complete={task.done}
                  {...searchDestination(openId === 'task:' + task.id)}
                >
                  <button
                    className="work-task-check"
                    aria-label={task.title + ' completion'}
                    aria-pressed={task.done}
                    title={task.done ? 'Reopen ' + itemName : 'Complete ' + itemName}
                    disabled={!editable || working}
                    onClick={() => void toggle(task)}
                  >
                    {task.done ? <CheckCircle2 size={19} /> : <Circle size={19} />}
                  </button>
                  <div>
                    <div className="work-task-title">{task.title}</div>
                    <div className="work-task-meta work-muted work-micro">
                      {assignee && <span>{assignee.name}</span>}
                      {task.due && <span>Due {dateLabel(task.due)}</span>}
                      {task.done && (
                        <span className="work-badge" data-tone="green">
                          Complete
                        </span>
                      )}
                    </div>
                  </div>
                  {editable && (
                    <div className="work-inline">
                      <button
                        className="work-icon-button"
                        aria-label={'Edit ' + task.title}
                        onClick={() => setEditor({ type: 'task', value: task })}
                      >
                        <Pencil size={14} />
                      </button>
                      <button
                        className="work-icon-button"
                        aria-label={'Remove ' + task.title}
                        onClick={() => setPendingDelete({ type: 'task', value: task })}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  )}
                </div>
              )
            })
          )}
        </div>
      </section>
    )
  }

  return (
    <div className="work-page">
      <PageHeader
        title="Projects"
        description="Manage client work, deadlines, and milestones."
        actions={
          <button className="btn primary" onClick={newProject}>
            <Plus size={16} /> New project
          </button>
        }
      />

      {data.projects.length > 0 && (
        <div className="work-toolbar">
          <label className="work-search">
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              aria-label="Search projects"
              placeholder="Search projects"
            />
          </label>
          <span className="work-muted work-small">
            {projects.length} {projects.length === 1 ? 'project' : 'projects'}
          </span>
        </div>
      )}

      {!project ? (
        <section className="work-panel work-empty">
          <FolderKanban size={24} />
          <strong>{search ? 'No matching projects' : 'No projects yet'}</strong>
          <p>
            {search
              ? 'Try a different project, owner, or deal name.'
              : 'Create a project to assign tasks and track progress.'}
          </p>
          {!search && (
            <button className="work-button" onClick={newProject}>
              <Plus size={15} /> New project
            </button>
          )}
        </section>
      ) : (
        <div className="work-project-layout">
          <aside className="work-panel work-project-list" aria-label="Projects">
            {projects.map((item) => {
              const projectTasks = data.tasks.filter((task) => task.projectId === item.id)
              const { complete, percent } = progress(projectTasks)
              return (
                <button
                  key={item.id}
                  className="work-project-option"
                  aria-pressed={item.id === project.id}
                  onClick={() => setSelectedId(item.id)}
                >
                  <strong className="work-truncate">{item.name}</strong>
                  <div className="work-progress">
                    <progress max={100} value={percent} aria-label={item.name + ' completion'} />
                  </div>
                  <span className="work-muted work-micro">
                    {complete}/{projectTasks.length} complete{item.due ? ' · ' + dateLabel(item.due) : ''}
                  </span>
                </button>
              )
            })}
          </aside>

          <div className="work-project-detail">
            <section
              className="work-panel work-project-summary"
              {...searchDestination(openId === project.id)}
            >
              <div className="work-project-title">
                <div>
                  <h2>{project.name}</h2>
                  {project.description && (
                    <p className="work-muted work-small work-prewrap">{project.description}</p>
                  )}
                </div>
                {canManageProject && (
                  <div className="work-inline">
                    <button
                      className="work-icon-button"
                      aria-label="Edit project"
                      onClick={() => setEditor({ type: 'project', value: project })}
                    >
                      <Pencil size={15} />
                    </button>
                    <button
                      className="work-icon-button"
                      aria-label="Remove project"
                      onClick={() => setPendingDelete({ type: 'project', value: project })}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                )}
              </div>
              <div className="work-project-meta work-muted work-small">
                {owner && (
                  <span>
                    <UserRound size={14} aria-hidden="true" /> {owner.name}
                  </span>
                )}
                {project.due && (
                  <span>
                    <CalendarDays size={14} aria-hidden="true" /> Due {dateLabel(project.due)}
                  </span>
                )}
                {deal &&
                  (me.role === 'admin' || me.access.includes('Pipeline') ? (
                    <button
                      className="work-text-button"
                      title="Open linked deal"
                      onClick={() => go('Pipeline', deal.id)}
                    >
                      <Link2 size={14} /> {deal.title}
                    </button>
                  ) : (
                    <span>
                      <Link2 size={14} aria-hidden="true" /> {deal.title}
                    </span>
                  ))}
              </div>
              <div className="work-progress">
                <div className="work-toolbar work-small">
                  <span>
                    {completion.complete} of {tasks.length} complete
                  </span>
                  <strong className="work-mono">{completion.percent}%</strong>
                </div>
                <progress max={100} value={completion.percent} aria-label="Project completion" />
              </div>
            </section>
            {taskList(false)}
            {taskList(true)}
          </div>
        </div>
      )}

      {editor && (
        <Modal
          title={
            editor.type === 'project'
              ? data.projects.some((item) => item.id === editor.value.id)
                ? 'Edit project'
                : 'New project'
              : editor.value.milestone
                ? 'Milestone'
                : 'Task'
          }
          onClose={() => {
            if (!working) setEditor(null)
          }}
        >
          <form onSubmit={(event) => void submit(event)}>
            <div className="form-grid">
              {editor.type === 'project' ? (
                <>
                  <label className="field span-2">
                    Project name
                    <input name="name" defaultValue={editor.value.name} required autoFocus />
                  </label>
                  <label className="field">
                    Owner
                    <select name="ownerId" defaultValue={editor.value.ownerId} disabled={!team}>
                      {members
                        .filter((member) => team || member.id === me.id)
                        .map((member) => (
                          <option key={member.id} value={member.id}>
                            {member.name}
                          </option>
                        ))}
                      {!members.some((member) => member.id === editor.value.ownerId) && (
                        <option value={editor.value.ownerId}>{owner?.name || 'Current owner'}</option>
                      )}
                    </select>
                  </label>
                  <label className="field">
                    Due date
                    <input type="date" name="due" defaultValue={editor.value.due} />
                  </label>
                  {picker.search}
                  <label className="field span-2">
                    Linked deal
                    <select name="dealId" defaultValue={editor.value.dealId}>
                      <option value="">No linked deal</option>
                      {picker.deals.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.title}
                        </option>
                      ))}
                      {editor.value.dealId &&
                        !picker.deals.some((item) => item.id === editor.value.dealId) && (
                          <option value={editor.value.dealId}>Current linked deal</option>
                        )}
                    </select>
                  </label>
                  <label className="field span-2">
                    Description
                    <textarea name="description" rows={3} defaultValue={editor.value.description} />
                  </label>
                </>
              ) : (
                <>
                  <label className="field span-2">
                    Title
                    <input name="title" defaultValue={editor.value.title} required autoFocus />
                  </label>
                  <label className="field">
                    Assigned to
                    <select name="assigneeId" defaultValue={editor.value.assigneeId} disabled={!team}>
                      {members.map((member) => (
                        <option key={member.id} value={member.id}>
                          {member.name}
                        </option>
                      ))}
                      {!members.some((member) => member.id === editor.value.assigneeId) && (
                        <option value={editor.value.assigneeId}>
                          {editor.value.assigneeId ? 'Current assignee' : 'Unassigned'}
                        </option>
                      )}
                    </select>
                  </label>
                  <label className="field">
                    Due date
                    <input type="date" name="due" defaultValue={editor.value.due} />
                  </label>
                  <label className="work-inline work-small span-2">
                    <input type="checkbox" name="done" defaultChecked={editor.value.done} /> Complete
                  </label>
                </>
              )}
            </div>
            <div className="modal-actions">
              <button className="btn" type="button" disabled={working} onClick={() => setEditor(null)}>
                Cancel
              </button>
              <button className="btn primary" type="submit" disabled={working}>
                {working ? 'Saving…' : 'Save'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {pendingDelete && (
        <Modal
          title={
            pendingDelete.type === 'project'
              ? 'Remove project'
              : pendingDelete.value.milestone
                ? 'Remove milestone'
                : 'Remove task'
          }
          onClose={() => {
            if (!working) setPendingDelete(null)
          }}
        >
          <p className="work-small">
            {pendingDelete.type === 'project' ? (
              <>
                Remove <strong>{pendingDelete.value.name}</strong> and its tasks and milestones?
              </>
            ) : (
              <>
                Remove <strong>{pendingDelete.value.title}</strong>?
              </>
            )}
          </p>
          <div className="modal-actions">
            <button className="btn" disabled={working} onClick={() => setPendingDelete(null)}>
              Cancel
            </button>
            <button className="btn primary" disabled={working} onClick={() => void remove()}>
              {working ? 'Removing…' : 'Remove'}
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}
