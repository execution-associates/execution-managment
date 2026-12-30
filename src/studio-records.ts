import { allowed } from './agent-permissions'
import type { Member, Section } from './model'
import { captionLimits, type SocialPlatform } from './social'
import { videoHref } from './video-link'

type DraftPlatform = Exclude<SocialPlatform, 'TikTok'>
export type StudioRecordAction =
  | { type: 'createTask'; projectId: string; title: string; due?: string }
  | { type: 'setTaskDone'; taskId: string; done: boolean }
  | { type: 'createEvent'; title: string; start: string; end: string; notes?: string; meetingUrl?: string }
  | { type: 'moveDeal'; dealId: string; stageId: string }
  | { type: 'draftSocial'; platform: DraftPlatform; text: string }

const actions = {
  createTask: {
    section: 'Projects',
    read: 'readProjects',
    write: 'writeTasks',
    example: '{"type":"createTask","projectId":"visible project ID","title":"...","due":"YYYY-MM-DD"}',
  },
  setTaskDone: {
    section: 'Projects',
    read: 'readProjects',
    write: 'writeTasks',
    example: '{"type":"setTaskDone","taskId":"your own task ID","done":true}',
  },
  createEvent: {
    section: 'Calendar',
    read: 'readCalendar',
    write: 'writeCalendar',
    example:
      '{"type":"createEvent","title":"...","start":"2027-01-15T09:00:00-08:00","end":"2027-01-15T09:30:00-08:00","notes":"...","meetingUrl":"https://example.com/room"}',
  },
  moveDeal: {
    section: 'Pipeline',
    read: 'readPipeline',
    write: 'moveDeals',
    example: '{"type":"moveDeal","dealId":"visible deal ID","stageId":"visible stage ID"}',
  },
  draftSocial: {
    section: 'Social',
    read: 'readSocial',
    write: 'draftSocial',
    example: '{"type":"draftSocial","platform":"LinkedIn","text":"caption"}',
  },
} as const

export const studioRecordSection = (action: StudioRecordAction): Section => actions[action.type].section
export const studioRecordPermission = (action: StudioRecordAction) => actions[action.type].write
export const studioRecordReadPermission = (action: StudioRecordAction) => actions[action.type].read

export function studioRecordInstruction(member: Member) {
  const available = Object.values(actions).filter(
    ({ section, read, write }) =>
      (member.role === 'admin' || member.access.includes(section)) &&
      allowed(member, read) &&
      allowed(member, write),
  )
  if (!available.length) return ''
  return [
    'For an explicitly requested record change, return a short reply and one "record" action using a schema below. Use verified IDs from CRM lookups. Ask for clarification when the target or event time is ambiguous. Never claim a record has changed. The CRM must review and confirm it.',
    'Task creation assigns the signed-in user. Due is optional. Use done:false to reopen a task.',
    'Events are private. Start and end require explicit local dates and UTC offsets. Omit absent notes and meetingUrl. Use a video URL only when supplied by the user. No invitations or availability promises.',
    'Social drafts have no schedule or destination account. Supported platforms are LinkedIn, Instagram, Facebook, X and Google Business Profile.',
    ...available.map(({ example }) => example),
  ].join('\n')
}

function invalid(): never {
  throw new Error('Check the record action and try again.')
}

function fields(value: Record<string, unknown>, keys: string[]) {
  if (!Object.keys(value).every((key) => keys.includes(key))) invalid()
}

function title(value: unknown, max = 200) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) invalid()
  return value.trim()
}

function id(value: unknown) {
  if (typeof value !== 'string' || !/^[\w.-]{1,100}$/.test(value)) invalid()
  return value
}

function date(value: unknown) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    invalid()
  return value
}

function instant(value: unknown) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/.test(
      value,
    ) ||
    /[+-]14:(?!00$)[0-5]\d$/.test(value) ||
    !Number.isFinite(Date.parse(value))
  )
    invalid()
  date(value.slice(0, 10))
  return value
}

function isDraftPlatform(value: unknown): value is DraftPlatform {
  return typeof value === 'string' && value !== 'TikTok' && Object.hasOwn(captionLimits, value)
}

export function parseStudioRecordAction(input: unknown): StudioRecordAction {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid()
  const value = input as Record<string, unknown>
  switch (value.type) {
    case 'createTask':
      fields(value, ['type', 'projectId', 'title', 'due'])
      return {
        type: value.type,
        projectId: id(value.projectId),
        title: title(value.title),
        ...(value.due === undefined ? {} : { due: date(value.due) }),
      }
    case 'setTaskDone':
      fields(value, ['type', 'taskId', 'done'])
      if (typeof value.done !== 'boolean') invalid()
      return { type: value.type, taskId: id(value.taskId), done: value.done }
    case 'createEvent': {
      fields(value, ['type', 'title', 'start', 'end', 'notes', 'meetingUrl'])
      const start = instant(value.start)
      const end = instant(value.end)
      if (Date.parse(end) <= Date.parse(start)) invalid()
      const meetingUrl = value.meetingUrl === undefined ? undefined : videoHref(value.meetingUrl)
      if (meetingUrl === '') invalid()
      return {
        type: value.type,
        title: title(value.title),
        start,
        end,
        ...(value.notes === undefined ? {} : { notes: title(value.notes, 1500) }),
        ...(meetingUrl ? { meetingUrl } : {}),
      }
    }
    case 'moveDeal':
      fields(value, ['type', 'dealId', 'stageId'])
      return { type: value.type, dealId: id(value.dealId), stageId: id(value.stageId) }
    case 'draftSocial':
      fields(value, ['type', 'platform', 'text'])
      if (!isDraftPlatform(value.platform)) invalid()
      return {
        type: value.type,
        platform: value.platform,
        text: title(value.text, Math.min(2200, captionLimits[value.platform])),
      }
    default:
      return invalid()
  }
}
