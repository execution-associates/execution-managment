import { allowed } from '../src/agent-permissions'
import { mailAddress } from '../src/mail-compose'
import type { Member, Workspace } from '../src/model'
import { canAccess } from './access'
import { HttpError, json, readJsonObject } from './http'
import { readWorkspace, sessionWriteCondition, type AuthContext, type Env } from './platform'
import { getProviderStatus, ProviderError, sendMessage } from './providers'

type AgendaStatus = 'review' | 'scheduled' | 'sending' | 'sent' | 'failed' | 'uncertain' | 'canceled'
interface Agenda {
  id: string
  member_id: string
  recipient: string
  schedule_at: number
  agenda_date: string
  time_zone: string
  calendar: 0 | 1
  tasks: 0 | 1
  provider: 'cloudflare' | 'resend'
  status: AgendaStatus
  next_attempt: number
  updated_at: number
  attempts: number
  provider_id: string | null
  error: string | null
}

const minute = 60_000
const hour = 60 * minute
const reviewLife = 15 * minute
const deliveryWindow = 2 * hour
const receiptLimit = 20
const sourceLimit = 75
const ownEmail = (member: Member) => mailAddress(member.email)?.toLowerCase()
const calendarAccess = (member: Member) => canAccess(member, 'Calendar') && allowed(member, 'readCalendar')
const taskAccess = (member: Member) => canAccess(member, 'Projects') && allowed(member, 'readProjects')
const maySend = (member: Member, agenda: Agenda) =>
  allowed(member, 'agenda') &&
  ownEmail(member) === agenda.recipient &&
  (!agenda.calendar || calendarAccess(member)) &&
  (!agenda.tasks || taskAccess(member))

export function agendaInstant(local: string, timeZone: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local) || !validDate(local.slice(0, 10)))
    throw new HttpError(400, 'Enter a valid send date and time.')
  const wall = Date.parse(local + ':00Z')
  if (!Number.isFinite(wall) || new Date(wall).toISOString().slice(0, 16) !== local)
    throw new HttpError(400, 'Enter a valid send date and time.')
  let clock: Intl.DateTimeFormat
  try {
    if (!/^[A-Za-z][A-Za-z0-9_+/-]{0,99}$/.test(timeZone)) throw new Error()
    clock = new Intl.DateTimeFormat('sv-SE', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
  } catch {
    throw new HttpError(400, 'Enter a valid IANA time zone, such as America/Los_Angeles.')
  }
  // A transition can produce two matching instants or leave the local time undefined.
  const matches = new Set<number>()
  for (let sample = wall - 36 * hour; sample <= wall + 36 * hour; sample += 6 * hour) {
    const offset = Date.parse(clock.format(sample).replace(' ', 'T') + ':00Z') - sample
    const candidate = wall - offset
    if (clock.format(candidate).replace(' ', 'T') === local) matches.add(candidate)
  }
  if (matches.size !== 1)
    throw new HttpError(
      400,
      'This local time is skipped or repeats because of a clock change. Choose another time.',
    )
  return [...matches][0]
}

function validDate(date: string) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().slice(0, 10) === date
  )
}

function message(workspace: Workspace, agenda: Agenda) {
  const { agenda_date: date, time_zone: timeZone, member_id: memberId } = agenda
  const subject = 'Your agenda for ' + date
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
  const body = [subject, 'Time zone: ' + timeZone]
  if (agenda.calendar) {
    const dateKey = new Intl.DateTimeFormat('sv-SE', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format
    const events = workspace.events
      .filter((event) => {
        if (event.memberId !== memberId) return false
        const start = Date.parse(event.start)
        const end = Date.parse(event.end)
        return Number.isFinite(start) && end > start && dateKey(start) <= date && dateKey(end - 1) >= date
      })
      .sort((left, right) => Date.parse(left.start) - Date.parse(right.start))
    body.push('', 'Your calendar')
    for (const event of events.slice(0, sourceLimit))
      body.push(
        '- ' +
          format.format(Date.parse(event.start)) +
          ' to ' +
          format.format(Date.parse(event.end)) +
          ' · ' +
          cleanTitle(event.title),
      )
    if (!events.length) body.push('No events.')
    if (events.length > sourceLimit) body.push('Additional events are available in Calendar.')
  }
  if (agenda.tasks) {
    const tasks = workspace.tasks
      .filter((task) => task.assigneeId === memberId && !task.done && validDate(task.due) && task.due <= date)
      .sort((left, right) => left.due.localeCompare(right.due))
    body.push('', 'Your open tasks due by ' + date)
    for (const task of tasks.slice(0, sourceLimit))
      body.push('- ' + task.due + ' · ' + cleanTitle(task.title))
    if (!tasks.length) body.push('No open tasks due.')
    if (tasks.length > sourceLimit) body.push('Additional tasks are available in Projects.')
  }
  return { subject, body: body.join('\n') }
}

function cleanTitle(title: string) {
  return title.replace(/\s+/g, ' ').trim().slice(0, 200)
}

function receipt(agenda: Agenda) {
  return {
    id: agenda.id,
    recipient: agenda.recipient,
    sendAt: new Date(agenda.schedule_at).toISOString(),
    agendaDate: agenda.agenda_date,
    timeZone: agenda.time_zone,
    calendar: !!agenda.calendar,
    tasks: !!agenda.tasks,
    status: agenda.status,
    providerId: agenda.provider_id,
    error: agenda.error,
  }
}

export async function studioAgendaRoute(request: Request, env: Env, auth: AuthContext) {
  const { member, state } = auth
  if (!allowed(member, 'agenda')) throw new HttpError(403, 'Personal agenda access is required.')
  const recipient = ownEmail(member)
  if (!recipient) throw new HttpError(403, 'Your account needs a valid email address.')
  if (request.method === 'GET') {
    const rows = await env.DB.prepare(
      `SELECT * FROM studio_agenda WHERE member_id=? AND recipient=? AND status IN ('scheduled','sending')
       UNION ALL
       SELECT * FROM (
         SELECT * FROM studio_agenda WHERE member_id=? AND recipient=? AND status IN ('sent','failed','uncertain','canceled')
         ORDER BY updated_at DESC LIMIT ?
       )`,
    )
      .bind(member.id, recipient, member.id, recipient, receiptLimit)
      .all<Agenda>()
    return json({ receipts: rows.results.map(receipt) })
  }
  if (request.method !== 'POST') throw new HttpError(405, 'Use GET or POST.')
  const input = await readJsonObject(request, 4096)
  const now = Date.now()
  const guard = sessionWriteCondition(auth, now)
  if (input.action === 'review') {
    if (Object.keys(input).some((key) => !['action', 'sendLocal', 'agendaDate', 'timeZone'].includes(key)))
      throw new HttpError(400, 'Review requires a send date and time, agenda date, and time zone.')
    const { sendLocal, agendaDate, timeZone } = input
    if (
      typeof agendaDate !== 'string' ||
      !validDate(agendaDate) ||
      typeof sendLocal !== 'string' ||
      typeof timeZone !== 'string'
    )
      throw new HttpError(400, 'Enter an agenda date, a send time, and a time zone.')
    const sendAt = agendaInstant(sendLocal, timeZone)
    if (sendAt <= now || sendAt > now + 365 * 24 * hour)
      throw new HttpError(400, 'Choose a future send time within one year.')
    const calendar = +calendarAccess(member) as 0 | 1
    const tasks = +taskAccess(member) as 0 | 1
    if (!calendar && !tasks) throw new HttpError(403, 'Calendar or Projects access is required.')
    const providers = getProviderStatus(env)
    const provider = providers.cloudflare ? 'cloudflare' : providers.resend ? 'resend' : null
    if (!provider) throw new HttpError(503, 'Configure transactional email before scheduling an agenda.')
    // A replacement review invalidates earlier unapproved previews for this account.
    const id = crypto.randomUUID()
    const [, inserted] = await env.DB.batch<Agenda>([
      env.DB.prepare(
        `DELETE FROM studio_agenda WHERE member_id=? AND recipient=? AND status='review'
        AND ${guard.sql}`,
      ).bind(member.id, recipient, ...guard.params),
      env.DB.prepare(
        `INSERT INTO studio_agenda
        (id,member_id,recipient,schedule_at,agenda_date,time_zone,calendar,tasks,provider,status,next_attempt,updated_at)
        SELECT ?,?,?,?,?,?,?,?,?,'review',?,? WHERE ${guard.sql} RETURNING *`,
      ).bind(
        id,
        member.id,
        recipient,
        sendAt,
        agendaDate,
        timeZone,
        calendar,
        tasks,
        provider,
        sendAt,
        now,
        ...guard.params,
      ),
    ])
    const agenda = inserted.results[0]
    if (!agenda) throw new HttpError(409, 'Your workspace or session changed. Review again.')
    return json({ review: receipt(agenda), ...message(state.workspace, agenda) })
  }
  if (
    (input.action !== 'approve' && input.action !== 'cancel') ||
    Object.keys(input).some((key) => !['action', 'id'].includes(key)) ||
    typeof input.id !== 'string' ||
    !/^[0-9a-f-]{36}$/.test(input.id)
  )
    throw new HttpError(400, 'Choose a reviewed agenda or a scheduled agenda to cancel.')
  const agenda = await findAgenda(env, input.id, member.id, recipient)
  if (!agenda) throw new HttpError(404, 'Agenda unavailable. Review again to create a schedule.')
  if (input.action === 'approve') {
    if (!maySend(member, agenda)) throw new HttpError(403, 'Agenda permissions changed. Review again.')
    if (agenda.status !== 'review') {
      if (agenda.status === 'canceled') throw new HttpError(409, 'This agenda was canceled.')
      return json({ receipt: receipt(agenda) })
    }
    const updated = await env.DB.prepare(
      `UPDATE studio_agenda SET status='scheduled',updated_at=? WHERE id=? AND status='review'
       AND updated_at>? AND schedule_at>? AND ${guard.sql} RETURNING *`,
    )
      .bind(now, agenda.id, now - reviewLife, now, ...guard.params)
      .first<Agenda>()
    if (!updated) {
      const existing = await findAgenda(env, agenda.id, member.id, recipient)
      if (existing?.status === 'scheduled') return json({ receipt: receipt(existing) })
      throw new HttpError(409, 'This review expired or changed. Review again.')
    }
    return json({ receipt: receipt(updated) })
  }
  if (agenda.status === 'canceled') return json({ receipt: receipt(agenda) })
  const canceled = await env.DB.prepare(
    `UPDATE studio_agenda SET status='canceled',updated_at=?,error=NULL WHERE id=?
     AND status IN ('review','scheduled') AND ${guard.sql} RETURNING *`,
  )
    .bind(now, agenda.id, ...guard.params)
    .first<Agenda>()
  if (!canceled)
    throw new HttpError(409, 'The agenda changed or delivery has already started. Check its status.')
  return json({ receipt: receipt(canceled) })
}

function findAgenda(env: Env, id: string, memberId: string, recipient: string) {
  return env.DB.prepare('SELECT * FROM studio_agenda WHERE id=? AND member_id=? AND recipient=?')
    .bind(id, memberId, recipient)
    .first<Agenda>()
}

export async function dispatchStudioAgendas(env: Env, now = Date.now()) {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM studio_agenda WHERE status='review' AND updated_at<=?`).bind(
      now - reviewLife,
    ),
    env.DB.prepare(
      `UPDATE studio_agenda SET status='uncertain',updated_at=?,error=?
      WHERE status='sending' AND updated_at<=?`,
    ).bind(now, 'Delivery could not be confirmed.', now - 10 * minute),
    env.DB.prepare(
      `UPDATE studio_agenda SET status='failed',updated_at=?,error=?
      WHERE status='scheduled' AND schedule_at<=?`,
    ).bind(now, 'The delivery window passed.', now - deliveryWindow),
  ])
  const due = await env.DB.prepare(
    `SELECT * FROM studio_agenda WHERE status='scheduled' AND next_attempt<=?
     ORDER BY next_attempt LIMIT 10`,
  )
    .bind(now)
    .all<Agenda>()
  for (const agenda of due.results) await deliver(env, agenda, now)
}

async function deliver(env: Env, agenda: Agenda, now: number) {
  const state = await readWorkspace(env)
  if (!state) return
  const member = state.workspace.members.find((row) => row.id === agenda.member_id)
  const eligible = !!member && maySend(member, agenda)
  const configured = getProviderStatus(env)[agenda.provider]
  const error = !eligible
    ? 'Your account address or agenda permissions changed.'
    : !configured
      ? 'Transactional email is unavailable.'
      : null
  const next = error ? 'failed' : 'sending'
  const claimed = await env.DB.prepare(
    `UPDATE studio_agenda SET status=?,attempts=attempts+1,updated_at=?,error=? WHERE id=?
     AND status='scheduled' AND next_attempt<=?
     AND EXISTS(SELECT 1 FROM workspace_state WHERE id=1 AND revision=?) RETURNING *`,
  )
    .bind(next, now, error, agenda.id, now, state.revision)
    .first<Agenda>()
  if (!claimed || error) return
  const finish = (
    status: AgendaStatus,
    reason: string | null,
    providerId: string | null,
    nextAttempt = now,
  ) =>
    env.DB.prepare(
      `UPDATE studio_agenda SET status=?,updated_at=?,provider_id=?,error=?,next_attempt=?
       WHERE id=? AND status='sending' AND attempts=?`,
    )
      .bind(status, now, providerId, reason, nextAttempt, claimed.id, claimed.attempts)
      .run()
  let accepted: Awaited<ReturnType<typeof sendMessage>>
  try {
    accepted = await sendMessage(env, claimed.provider, {
      id: claimed.id,
      to: claimed.recipient,
      ...message(state.workspace, claimed),
    })
  } catch (failure) {
    if (failure instanceof ProviderError && failure.kind !== 'uncertain') {
      const nextAttempt = now + 5 * minute
      const retry =
        failure.kind === 'retry' && claimed.attempts < 3 && nextAttempt < claimed.schedule_at + deliveryWindow
      await finish(
        retry ? 'scheduled' : 'failed',
        retry
          ? 'Email provider temporarily rejected delivery. A retry is scheduled.'
          : 'Email provider rejected delivery.',
        null,
        nextAttempt,
      )
    } else {
      await finish('uncertain', 'Delivery could not be confirmed.', null)
    }
    return
  }
  await finish('sent', null, accepted.providerId)
}
