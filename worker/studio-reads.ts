import { allowed, type AgentRight } from '../src/agent-permissions'
import type { Member } from '../src/model'
import { scopeWorkspace } from './access'
import { visibleFile } from './file-catalog'
import { contactPage, dealPage } from './records'
import { sessionWriteCondition, type AuthContext, type Env } from './platform'
import { HttpError, isObject } from './http'

const reads = {
  list_tasks: [
    'readProjects',
    'Visible tasks and milestones, owner, blocker, due date. Search q by task title.',
  ],
  list_projects: ['readProjects', 'Visible project names, IDs and due dates.'],
  list_events: [
    'readCalendar',
    'Own and shared CRM events. Filter with from and until (ISO timestamps, exclusive end). External busy times are not included.',
  ],
  list_pipeline: ['readPipeline', 'Visible sales pipeline and stage names and IDs.'],
  list_deals: ['readPipeline', 'Visible deal titles and values in USD. Optional stageId.'],
  list_contacts: ['readContacts', 'Search contact names, companies and tags.'],
  list_lists: ['readContacts', 'Look up exact saved contact list names.'],
  list_files: ['readFiles', 'Search accessible Drive file names. Returns metadata only.'],
  list_mail: [
    'readInbox',
    'Search own mailbox subjects and senders, newest first. No bodies. Use unread:true to find unread received mail.',
  ],
  read_mail: [
    'readMailBody',
    'Read a single message excerpt by id from the current user mailbox, only if requested.',
  ],
  list_payments: ['readPayments', 'Visible payment amounts, dates and status.'],
  list_social_posts: ['readSocial', 'Visible social captions and posting status.'],
  list_workflows: ['readWorkflows', 'Visible automation rules and status.'],
} as const satisfies Record<string, readonly [AgentRight, string]>
type Name = keyof typeof reads
const properties = (name: Name) => ({
  ...(name === 'list_mail' ? { unread: { type: 'boolean' } } : {}),
  ...Object.fromEntries(
    (name === 'read_mail'
      ? ['id']
      : ['q', ...(name === 'list_events' ? ['from', 'until'] : name === 'list_deals' ? ['stageId'] : [])]
    ).map((k) => [k, { type: 'string' }]),
  ),
})
export function studioTools(member: Member) {
  return (Object.keys(reads) as Name[])
    .filter((n) => allowed(member, reads[n][0]) && allowed(member, 'api'))
    .map((name) => ({
      type: 'function',
      function: {
        name,
        description: reads[name][1],
        parameters: {
          type: 'object',
          properties: properties(name),
          additionalProperties: false,
          ...(name === 'read_mail' ? { required: ['id'] } : {}),
        },
      },
    }))
}
export async function studioRead(env: Env, auth: AuthContext, tool: string, input: unknown) {
  const { member, state } = auth
  if (!studioTools(member).some((t) => t.function.name === tool))
    throw new HttpError(403, 'This CRM lookup is not permitted.')
  const name = tool as Name
  if (
    !isObject(input) ||
    Object.entries(input).some(
      ([k, v]) =>
        !Object.hasOwn(properties(name), k) ||
        (k === 'unread' ? typeof v !== 'boolean' : typeof v !== 'string' || v.length > 160),
    )
  )
    throw new HttpError(422, 'Invalid lookup filters.')
  const args = input as Record<string, string>
  const q = args.q?.trim().toLowerCase() || ''
  const match = (text: string) => text.toLowerCase().includes(q)
  const view = scopeWorkspace(state.workspace, member)
  const id = member.id
  const limit = 25
  function page<T>(rows: T[], count = rows.length) {
    return { rows: rows.slice(0, limit), more: count > limit }
  }
  switch (name) {
    case 'list_files': {
      const rows = await env.DB.prepare(
        'SELECT name,size,created_at AS createdAt FROM workspace_files WHERE ' +
          visibleFile +
          ' AND instr(lower(name),?) ORDER BY created_at DESC LIMIT 26',
      )
        .bind(id, id, q)
        .all()
      return page(rows.results)
    }
    case 'list_mail': {
      const rows = await env.DB.prepare(
        "SELECT id,is_read AS isRead,folder,json_extract(message,'$.subject') AS subject,json_extract(message,'$.from') AS sender,json_extract(message,'$.createdAt') AS date FROM mailbox WHERE member_id=? AND folder<>'trash' AND (?=0 OR (is_read=0 AND sent=0)) AND (instr(lower(coalesce(json_extract(message,'$.subject'),'')),?) OR instr(lower(coalesce(json_extract(message,'$.from'),'')),?)) ORDER BY position DESC LIMIT 26",
      )
        .bind(id, input.unread === true ? 1 : 0, q, q)
        .all()
      return page(rows.results)
    }
    case 'read_mail': {
      const found = await env.DB.prepare(
        "SELECT substr(json_extract(message,'$.body'),1,4000) AS excerpt FROM mailbox WHERE member_id=? AND folder<>'trash' AND id=?",
      )
        .bind(id, args.id || '')
        .first()
      return found ?? { error: 'No accessible message.' }
    }
    case 'list_lists':
      return page(
        (
          await env.DB.prepare(
            'SELECT name FROM crm_contact_lists WHERE instr(lower(name),?) ORDER BY name LIMIT 26',
          )
            .bind(q)
            .all()
        ).results,
      )
    case 'list_contacts': {
      const rows = state.embedded
        ? view.contacts.filter((c) => match([c.name, c.company, c.tags].join(' ')))
        : (await contactPage(env, q, 0, limit + 1)).contacts
      return page(rows.map(({ name, company, tags }) => ({ name, company, tags })))
    }
    case 'list_projects':
      return page(view.projects.filter((p) => match(p.name)).map(({ id, name, due }) => ({ id, name, due })))
    case 'list_tasks':
      return page(
        view.tasks
          .filter((t) => match(t.title))
          .map(({ id, title, due, assigneeId, projectId, blocker, done, milestone }) => ({
            id,
            title,
            due,
            projectId,
            mine: assigneeId === member.id,
            assignee: view.members.find((m) => m.id === assigneeId)?.name,
            blocker: blocker?.reason,
            done,
            milestone,
          })),
      )
    case 'list_events': {
      const start = args.from ? Date.parse(args.from) : -Infinity,
        end = args.until ? Date.parse(args.until) : Infinity
      if (!(end > start)) return { error: 'Enter a valid calendar window.' }
      return page(
        view.events
          .filter((e) => match(e.title) && Date.parse(e.end) > start && Date.parse(e.start) < end)
          .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
          .map(({ title, start, end, memberId }) => ({ title, start, end, mine: memberId === id })),
      )
    }
    case 'list_pipeline':
      return page(
        view.stages
          .filter((s) => match(s.name))
          .map(({ id, name, pipelineId, outcome }) => ({
            id,
            name,
            outcome,
            pipeline: view.pipelines.find((p) => p.id === pipelineId)?.name,
          })),
      )
    case 'list_deals': {
      const rows = state.embedded
        ? view.deals.filter((d) => match(d.title) && (!args.stageId || d.stageId === args.stageId))
        : (await dealPage(env, member, args.stageId || '', q, 0, limit + 1)).deals
      return page(rows.map(({ id, title, value, stageId }) => ({ id, title, value, stageId })))
    }
    case 'list_social_posts':
      return page(
        view.posts
          .filter((p) => match(p.text))
          .map(({ platform, status, text, scheduledAt }) => ({
            platform,
            status,
            text: text.slice(0, 400),
            scheduledAt,
          })),
      )
    case 'list_payments':
      return page(
        view.payments
          .filter((p) => match(p.status))
          .map(({ amount, status, createdAt }) => ({ amount, status, createdAt })),
      )
    case 'list_workflows':
      return page(
        view.rules
          .filter((r) => match(r.name))
          .map(({ name, enabled, trigger, channel }) => ({ name, enabled, trigger, channel })),
      )
  }
}

export async function readTurn(env: Env, auth: AuthContext, requests: unknown) {
  if (!Array.isArray(requests) || requests.length > 5)
    throw new HttpError(422, 'Narrow your request to fewer lookups.')
  const guard = sessionWriteCondition(auth)
  if (
    !(await env.DB.prepare('SELECT 1 WHERE ' + guard.sql)
      .bind(...guard.params)
      .first())
  )
    throw new HttpError(409, 'Access or workspace changed. Ask again.')
  const results = []
  for (const t of requests) {
    if (
      !isObject(t) ||
      typeof t.id !== 'string' ||
      !isObject(t.function) ||
      typeof t.function.name !== 'string' ||
      typeof t.function.arguments !== 'string'
    )
      throw new HttpError(422, 'Invalid model lookup.')
    let args: unknown
    try {
      args = JSON.parse(t.function.arguments)
    } catch {
      throw new HttpError(422, 'Invalid model lookup arguments.')
    }
    const data = await studioRead(env, auth, t.function.name, args)
    const content = JSON.stringify(data)
    results.push({
      role: 'tool',
      tool_call_id: t.id,
      content: content.length <= 13000 ? content : '{"error":"Use a narrower search."}',
    })
  }
  return results
}
