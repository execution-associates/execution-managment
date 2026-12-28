import { salesforceTool } from './salesforce-tool'
import { importGuide } from './import-guide'
import { planProblem, projectBrief } from '../src/project-health'
import { financeRole, financeSummary } from './finance'
import { draftDestination } from './tiktok-destination'
import { providerFields, providerGuide, type Provider } from '../src/providers'
import { draftRules, parseSuggestion } from '../src/assistant'
import { isCollectionTool, isPlaybookTool, type PersonalTool } from '../src/mcp-policy'
import type { Message, Workspace } from '../src/model'
import { socialPlatforms, type SocialPlatform } from '../src/social'
import { scopeWorkspace } from './access'
import { HttpError, requiredText } from './http'
import { keyGuard, type PersonalGrant } from './member-mcp'
import { operationsData, operationQuestion } from './operations'
import { writeWorkspace, type Env } from './platform'
import { addRecords, contactForEmail, dealPage } from './records'
import { agentReport } from './reports'
import { draftLandingPage, websiteCopy } from './site'
import { runCollectionTool } from './collection-tools'
import { runDashboardTool } from './dashboard-tools'
import { runPlaybookTool } from './playbook-tools'

const missing = () => new HttpError(404, 'Record unavailable.')
const invalid = () => new HttpError(400, 'Check the tool inputs.')
export function projectDate(value: unknown) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw invalid()
  return value
}
function optional(input: unknown, limit = 100) {
  return input === undefined || input === '' ? '' : requiredText(input, 'text', limit)
}
export async function runPersonalTool(
  env: Env,
  grant: PersonalGrant,
  name: PersonalTool,
  args: Record<string, unknown>,
  origin?: string,
) {
  const { member, state } = grant
  if (!grant.grants.includes(name)) throw missing()
  if (name === 'import_salesforce') return salesforceTool(env,grant,args,origin)
  if (name === 'dashboard_schema' || name === 'preview_dashboard' || name === 'draft_dashboard')
    return runDashboardTool(env, grant, name, args)
  const ws = state.workspace
  const key = keyGuard(grant)
  const guard = {
    sql: key.sql + ' AND EXISTS(SELECT 1 FROM workspace_state WHERE id=1 AND revision=?)',
    params: [...key.params, state.revision],
  }
  if (isCollectionTool(name)) return runCollectionTool(env, grant, name, args, guard)
  if (isPlaybookTool(name)) return runPlaybookTool(env, grant, name, args, guard)
  const save = async (patch: Partial<Workspace>) => {
    if (
      !(await writeWorkspace(
        env,
        state,
        { ...ws, ...patch },
        { condition: key, recordAgent: { id: member.id, source: grant.oauth ? 'oauth' : 'key' } },
      ))
    )
      throw new HttpError(409, 'Access or workspace changed. Review again.')
  }
  const offset =
    typeof args.offset === 'number' && Number.isSafeInteger(args.offset) && args.offset > 0 ? args.offset : 0
  const id = () => requiredText(args.id, 'record ID', 100)
  const uid = crypto.randomUUID()
  const now = new Date().toISOString()
  const view = scopeWorkspace(ws, member)
  switch (name) {
    case 'list_contacts': {
      const q = optional(args.q).toLowerCase()
      if (state.embedded)
        return ws.contacts
          .filter((c) => c.name.toLowerCase().includes(q) || c.company.toLowerCase().includes(q))
          .slice(offset, offset + 100)
          .map(({ id, name, company }) => ({ id, name, company }))
      return (
        await env.DB.prepare(
          'SELECT id,name,company FROM crm_contacts WHERE instr(lower(name),?) OR instr(lower(company),?) ORDER BY rowid DESC LIMIT 100 OFFSET ?',
        )
          .bind(q, q, offset)
          .all()
      ).results
    }
    case 'get_contact':
    case 'update_contact': {
      const target = id()
      await addRecords(env, ws, [target])
      const contact = ws.contacts.find((c) => c.id === target)
      if (!contact) throw missing()
      if (name === 'get_contact') return contact
      if (args.company === undefined && args.notes === undefined) throw invalid()
      const updated = {
        ...contact,
        company: args.company === undefined ? contact.company : optional(args.company, 500),
        notes: args.notes === undefined ? contact.notes : optional(args.notes, 3000),
      }
      await save({ contacts: ws.contacts.map((c) => (c === contact ? updated : c)) })
      return { id: target, status: 'updated' }
    }
    case 'create_contact': {
      const email = optional(args.email, 320)
      if (
        email &&
        (ws.contacts.some((c) => c.email.toLowerCase() === email.toLowerCase()) ||
          (await contactForEmail(env, email)))
      )
        throw new HttpError(409, 'Contact cannot be created.')
      await save({
        contacts: [
          ...ws.contacts,
          {
            id: uid,
            name: requiredText(args.name, 'name', 200),
            company: optional(args.company, 500),
            email,
            phone: optional(args.phone, 60),
            notes: optional(args.notes, 3000),
            smsConsent: false,
            emailConsent: false,
          },
        ],
      })
      return { id: uid, status: 'created' }
    }
    case 'list_pipeline':
      return {
        pipelines: view.pipelines.map(({ id, name }) => ({ id, name })),
        stages: view.stages.map(({ id, name, pipelineId }) => ({ id, name, pipelineId })),
      }
    case 'list_deals': {
      const stage = optional(args.stageId)
      const rows = state.embedded
        ? view.deals.filter((d) => !stage || d.stageId === stage).slice(offset, offset + 100)
        : (await dealPage(env, member, stage, '', offset, 100)).deals
      return rows.map(({ id, title, value, stageId }) => ({ id, title, value, stageId }))
    }
    case 'move_deal': {
      const target = id()
      await addRecords(env, ws, [], [target])
      const deal = scopeWorkspace(ws, member).deals.find((d) => d.id === target)
      const stage = view.stages.find((s) => s.id === args.stageId)
      if (!deal || !stage) throw missing()
      await addRecords(env, ws, [deal.contactId])
      await save({
        deals: ws.deals.map((d) => (d === deal ? { ...d, stageId: stage.id, updatedAt: now } : d)),
      })
      return { id: target, status: 'updated' }
    }
    case 'list_projects':
      if (args.asOf !== undefined) {
        if (!grant.grants.includes('list_tasks'))
          throw new HttpError(403, 'Project health requires task read access.')
        return projectBrief(view.projects, view.tasks, projectDate(args.asOf), member.role === 'member')
      }
      return view.projects.map(({ id, name }) => ({ id, name }))
    case 'list_tasks': {
      const names = new Map(view.members.map((m) => [m.id, m.name]))
      return view.tasks.map((t) => ({
        ...t,
        assignee: names.get(t.assigneeId),
        followUp: t.blocker && names.get(t.blocker.ownerId),
      }))
    }
    case 'create_task': {
      const project = view.projects.find((p) => p.id === args.projectId)
      if (!project) throw missing()
      await save({
        tasks: [
          ...ws.tasks,
          {
            id: uid,
            title: requiredText(args.title, 'title', 200),
            projectId: project.id,
            assigneeId: member.id,
            due: optional(args.due, 10),
            done: false,
            milestone: false,
          },
        ],
      })
      return { id: uid, status: 'created' }
    }
    case 'set_task_done': {
      const task = ws.tasks.find((t) => t.id === id() && t.assigneeId === member.id)
      const done = args.done
      if (!task || typeof done !== 'boolean') throw missing()
      const tasks = ws.tasks.map((t) => (t === task ? { ...t, done } : t))
      const problem = planProblem(tasks)
      if (problem) throw new HttpError(409, problem)
      await save({ tasks })
      return { id: task.id, status: 'updated' }
    }
    case 'list_events':
      return view.events.map(({ id, title, start, end, shared, notes }) => ({
        id,
        title,
        start,
        end,
        shared,
        notes,
      }))
    case 'create_event': {
      const start = Date.parse(requiredText(args.start, 'start', 40)),
        end = Date.parse(requiredText(args.end, 'end', 40))
      if (!(end > start)) throw invalid()
      await save({
        events: [
          ...ws.events,
          {
            id: uid,
            title: requiredText(args.title, 'title', 200),
            start: new Date(start).toISOString(),
            end: new Date(end).toISOString(),
            memberId: member.id,
            shared: false,
            notes: optional(args.notes, 1500),
          },
        ],
      })
      return { id: uid, status: 'created' }
    }
    case 'list_files':
      return view.files.map(({ id, name, size, createdAt }) => ({ id, name, size, createdAt }))
    case 'list_mail': {
      const rows = await env.DB.prepare(
        "SELECT message FROM mailbox WHERE member_id=? AND folder<>'trash' ORDER BY position DESC LIMIT 100 OFFSET ?",
      )
        .bind(member.id, offset)
        .all<{ message: string }>()
      return rows.results.map((r) => {
        const { id, from, subject, createdAt } = JSON.parse(r.message) as Message
        return { id, from, subject, createdAt }
      })
    }
    case 'read_mail': {
      const row = await env.DB.prepare(
        "SELECT message FROM mailbox WHERE member_id=? AND folder<>'trash' AND id=?",
      )
        .bind(member.id, id())
        .first<{ message: string }>()
      if (!row) throw missing()
      return { body: (JSON.parse(row.message) as Message).body }
    }
    case 'list_payments':
      return view.payments.map(({ id, amount, status, createdAt }) => ({ id, amount, status, createdAt }))
    case 'list_workflows':
      return view.rules
    case 'draft_workflows': {
      let rules
      try {
        rules = draftRules(args.rules, ws)
      } catch {
        throw invalid()
      }
      if (
        rules.some(
          (r) =>
            r.channel !== 'email' ||
            r.enabled ||
            r.replyMode ||
            (r.stageId && !grant.grants.includes('list_pipeline')),
        )
      )
        throw invalid()
      await save({ rules: [...ws.rules, ...rules] })
      return { ids: rules.map((r) => r.id), status: 'paused' }
    }
    case 'list_social_posts':
      return view.posts.map(({ id, platform, text, scheduledAt, status }) => ({
        id,
        platform,
        text,
        scheduledAt,
        status,
      }))
    case 'draft_social_post': {
      if (typeof args.platform !== 'string' || !Object.hasOwn(socialPlatforms, args.platform)) throw invalid()
      await save({
        posts: [
          ...ws.posts,
          {
            id: uid,
            status: 'draft',
            platform: args.platform as SocialPlatform,
            ...(await draftDestination(env, args)),
            text: requiredText(args.text, 'caption', 2200),
            scheduledAt: now,
            fileId: '',
          },
        ],
      })
      return { status: 'draft', id: uid }
    }
    case 'integration_setup':
      if (origin && args.provider === 'import') return importGuide(origin, args)
      if (!origin || typeof args.provider !== 'string' || !Object.hasOwn(providerFields, args.provider))
        throw invalid()
      return providerGuide(args.provider as Provider, origin)
    case 'read_website':
      return websiteCopy(env, args)
    case 'edit_website_draft':
      return websiteCopy(env, args, guard)
    case 'draft_landing_page':
      return draftLandingPage(env, args, guard)
    case 'list_team':
      return view.members.filter((m) => m.active).map(({ id, name }) => ({ id, name }))
    case 'request_onboarding':
    case 'request_offboarding': {
      const type = name === 'request_onboarding' ? 'onboard' : 'offboard'
      let team
      try {
        team = parseSuggestion(JSON.stringify({ reply: 'Review request', team: { type, ...args } }), ws).team
      } catch {
        throw invalid()
      }
      if (!team || team.type !== type) throw invalid()
      const memberId =
        type === 'offboard'
          ? ws.members.find((m) => m.active && m.name.trim().toLowerCase() === team!.name.toLowerCase())?.id
          : undefined
      const result = await env.DB.prepare(
        'UPDATE member_mcp SET pending=? WHERE member_id=? AND pending IS NULL AND ' + guard.sql,
      )
        .bind(JSON.stringify({ id: uid, team, memberId }), member.id, ...guard.params)
        .run()
      if (result.meta.changes !== 1)
        throw new HttpError(409, 'Review pending requests and check access first.')
      return { status: 'pending_review', next: 'Confirm in Profile → Personal MCP. No change has been made.' }
    }
    case 'run_report':
      return agentReport(env, state, args)
    case 'finance_summary': {
      if (!(await financeRole(env, member))) throw missing()
      return financeSummary(env, args)
    }
    case 'operations_summary':
      return operationsData(
        env,
        state,
        operationQuestion({ topic: 'both', days: args.days ?? 30, quiet: args.quiet ?? 14, rank: 'value' }),
      )
    default:
      throw missing()
  }
}
