import { allowed } from '../src/agent-permissions'
import type { Workspace } from '../src/model'
import { planProblem } from '../src/project-health'
import {
  parseStudioRecordAction,
  studioRecordPermission,
  studioRecordReadPermission,
  studioRecordSection,
  type StudioRecordAction,
} from '../src/studio-records'
import { canAccess, scopeWorkspace } from './access'
import { HttpError, json } from './http'
import { sessionWriteCondition, writeWorkspace, type AuthContext, type Env } from './platform'
import { addRecords, lookup } from './records'

type Review = { title: string; details: string[] }
type PreparedRecord = Review & { recordId: string; patch: Partial<Workspace> }

const missing = () => new HttpError(404, 'Record unavailable.')
const conflict = (message: string) => new HttpError(409, message)

async function prepareRecord(env: Env, auth: AuthContext, raw: StudioRecordAction): Promise<PreparedRecord> {
  let action: StudioRecordAction
  try {
    action = parseStudioRecordAction(raw)
  } catch {
    throw new HttpError(400, 'Check the record action and try again.')
  }
  const { member, state } = auth
  if (
    !canAccess(member, studioRecordSection(action)) ||
    !allowed(member, studioRecordPermission(action)) ||
    !allowed(member, studioRecordReadPermission(action))
  )
    throw new HttpError(403, 'This record action is outside your AI permissions.')

  const ws = state.workspace
  const view = scopeWorkspace(ws, member)
  switch (action.type) {
    case 'createTask': {
      const project = view.projects.find(({ id }) => id === action.projectId)
      if (!project) throw missing()
      const recordId = crypto.randomUUID()
      return {
        title: 'Create a task for yourself',
        details: [action.title, 'Project: ' + project.name, 'Due: ' + (action.due ?? 'No due date')],
        recordId,
        patch: {
          tasks: [
            ...ws.tasks,
            {
              id: recordId,
              title: action.title,
              projectId: project.id,
              assigneeId: member.id,
              due: action.due ?? '',
              done: false,
              milestone: false,
            },
          ],
        },
      }
    }
    case 'setTaskDone': {
      const task = ws.tasks.find(({ id, assigneeId }) => id === action.taskId && assigneeId === member.id)
      if (!task) throw missing()
      if (task.done === action.done) throw conflict('The task already has that status.')
      const tasks = ws.tasks.map((entry) => (entry === task ? { ...entry, done: action.done } : entry))
      const problem = planProblem(tasks)
      if (problem) throw conflict(problem)
      const project = view.projects.find(({ id }) => id === task.projectId)
      return {
        title: action.done ? 'Complete your task' : 'Reopen your task',
        details: [task.title, ...(project ? ['Project: ' + project.name] : [])],
        recordId: task.id,
        patch: { tasks },
      }
    }
    case 'createEvent': {
      const start = Date.parse(action.start)
      const end = Date.parse(action.end)
      if (
        view.events.some(
          (event) =>
            event.memberId === member.id && Date.parse(event.start) < end && Date.parse(event.end) > start,
        )
      )
        throw conflict('This overlaps an event already saved on your CRM calendar.')
      const recordId = crypto.randomUUID()
      return {
        title: 'Create a private calendar event',
        details: [
          action.title,
          'Starts: ' + action.start,
          'Ends: ' + action.end,
          ...(action.meetingUrl ? ['Video: ' + action.meetingUrl] : []),
          ...(action.notes ? ['Notes: ' + action.notes] : []),
        ],
        recordId,
        patch: {
          events: [
            ...ws.events,
            {
              id: recordId,
              title: action.title,
              start: new Date(start).toISOString(),
              end: new Date(end).toISOString(),
              memberId: member.id,
              shared: false,
              notes: action.notes ?? '',
              ...(action.meetingUrl ? { meetingUrl: action.meetingUrl } : {}),
            },
          ],
        },
      }
    }
    case 'moveDeal': {
      const next = view.stages.find(({ id }) => id === action.stageId)
      if (!next) throw missing()
      const move =
        ws.deals.find(({ id }) => id === action.dealId) ??
        (!state.embedded ? (await lookup(env, 'deals', [action.dealId]))[0] : undefined)
      if (!move || (member.role === 'member' && move.ownerId !== member.id)) throw missing()
      if (move.stageId === next.id) throw conflict('The deal is already in that stage.')
      const previous = view.stages.find(({ id }) => id === move.stageId)
      const label = (stage: Workspace['stages'][number]) => {
        const pipe = view.pipelines.find(({ id }) => id === stage.pipelineId)
        return pipe ? pipe.name + ' / ' + stage.name : stage.name
      }
      return {
        title: 'Move a deal',
        details: [
          move.title,
          'From: ' + (previous ? label(previous) : 'Unavailable stage'),
          'To: ' + label(next),
          'This move can trigger active workflows and playbooks.',
        ],
        recordId: move.id,
        patch: {
          deals: [
            ...ws.deals.filter(({ id }) => id !== move.id),
            { ...move, stageId: next.id, updatedAt: new Date().toISOString() },
          ],
        },
      }
    }
    case 'draftSocial': {
      const recordId = crypto.randomUUID()
      return {
        title: 'Save an unscheduled social draft',
        details: ['Platform: ' + action.platform, action.text],
        recordId,
        patch: {
          posts: [
            ...ws.posts,
            {
              id: recordId,
              text: action.text,
              platform: action.platform,
              status: 'draft',
              scheduledAt: '',
              fileId: '',
            },
          ],
        },
      }
    }
  }
}

export async function reviewStudioRecord(
  env: Env,
  auth: AuthContext,
  action: StudioRecordAction,
): Promise<Review> {
  const { title, details } = await prepareRecord(env, auth, action)
  return { title, details }
}

export async function applyStudioRecord(
  env: Env,
  auth: AuthContext,
  action: StudioRecordAction,
  reviewedRevision: number,
) {
  if (reviewedRevision !== auth.state.revision)
    throw conflict('The workspace changed. Request and review the proposal again.')
  const { title, details, recordId, patch } = await prepareRecord(env, auth, action)
  const state = auth.state
  let previous = state.workspace
  if (action.type === 'moveDeal' && !state.embedded) {
    const stored = patch.deals?.find(({ id }) => id === recordId)
    previous = { ...previous, deals: [...previous.deals], contacts: [...previous.contacts] }
    await addRecords(env, previous, stored?.contactId ? [stored.contactId] : [], [recordId])
    if (!previous.deals.some(({ id }) => id === recordId)) throw missing()
  }
  const saved = await writeWorkspace(
    env,
    { ...state, workspace: previous },
    { ...previous, ...patch },
    {
      sessionHash: auth.sessionHash,
      condition: sessionWriteCondition(auth),
    },
  )
  if (!saved) throw conflict('The workspace or your access changed. Review the proposal again.')
  return json({ ok: true, title, details, recordId })
}
