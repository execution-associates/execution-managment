import { Effect } from 'effect'
import { draftRules, parseSuggestion } from '../src/assistant'
import type { PersonalTool } from '../src/mcp-policy'
import type { Message, SocialPost, Workspace } from '../src/model'
import { providerFields, providerGuide, type Provider } from '../src/providers'
import { socialPlatforms, type SocialPlatform } from '../src/social'
import { scopeWorkspace } from './access'
import { Bindings, attempt, query, guard, run } from './effects'
import { financeRole, financeSummary } from './finance'
import { HttpError, requiredText } from './http'
import { keyGuard, type PersonalGrant } from './member-mcp'
import { operationQuestion, operationsData } from './operations'
import { writeWorkspaceEffect, type Env } from './platform'
import { addRecords, contactForEmail, dealPage } from './records'
import { agentReport } from './reports'
import { draftLandingPage, websiteCopy } from './site'
import { draftDestination } from './tiktok-destination'

const missing = () => new HttpError(404, 'Record unavailable.')
const invalid = () => new HttpError(400, 'Check the tool inputs.')
function optional(input: unknown, limit = 100) {
  return input === undefined || input === '' ? '' : requiredText(input, 'text', limit)
}
function isSocialPlatform(value: unknown): value is SocialPlatform {
  return typeof value === 'string' && Object.hasOwn(socialPlatforms, value)
}
function isProvider(value: unknown): value is Provider {
  return typeof value === 'string' && Object.hasOwn(providerFields, value)
}

export const runPersonalToolEffect = Effect.fn('personalTools.run')(function* (
  grant: PersonalGrant,
  name: PersonalTool,
  args: Record<string, unknown>,
  origin?: string,
) {
  const env = yield* Bindings
  const { member, state } = grant
  if (!grant.grants.includes(name)) return yield* Effect.fail(missing())
  const ws = state.workspace
  const key = keyGuard(grant)
  const guardCondition = {
    sql: key.sql + ' AND EXISTS(SELECT 1 FROM workspace_state WHERE id=1 AND revision=?)',
    params: [...key.params, state.revision],
  }
  const save = (patch: Partial<Workspace>) =>
    Effect.gen(function* () {
      const written = yield* writeWorkspaceEffect(state, { ...ws, ...patch }, { condition: key })
      if (!written)
        return yield* Effect.fail(new HttpError(409, 'Access or workspace changed. Review again.'))
      return written
    })
  const offset =
    typeof args.offset === 'number' && Number.isSafeInteger(args.offset) && args.offset > 0 ? args.offset : 0
  const readId = () => guard(() => requiredText(args.id, 'record ID', 100))
  const uid = crypto.randomUUID()
  const now = new Date().toISOString()
  const view = yield* guard(() => scopeWorkspace(ws, member))
  switch (name) {
    case 'list_contacts': {
      const q = yield* guard(() => optional(args.q).toLowerCase())
      if (state.embedded)
        return ws.contacts
          .filter((c) => c.name.toLowerCase().includes(q) || c.company.toLowerCase().includes(q))
          .slice(offset, offset + 100)
          .map(({ id, name, company }) => ({ id, name, company }))
      return (yield* query(() =>
        env.DB.prepare(
          'SELECT id,name,company FROM crm_contacts WHERE instr(lower(name),?) OR instr(lower(company),?) ORDER BY rowid DESC LIMIT 100 OFFSET ?',
        )
          .bind(q, q, offset)
          .all(),
      )).results
    }
    case 'get_contact':
    case 'update_contact': {
      const target = yield* readId()
      yield* addRecords(env, ws, [target])
      const contact = ws.contacts.find((c) => c.id === target)
      if (!contact) return yield* Effect.fail(missing())
      if (name === 'get_contact') return contact
      if (args.company === undefined && args.notes === undefined) return yield* Effect.fail(invalid())
      const updated = yield* guard(() => ({
        ...contact,
        company: args.company === undefined ? contact.company : optional(args.company, 500),
        notes: args.notes === undefined ? contact.notes : optional(args.notes, 3000),
      }))
      yield* save({ contacts: ws.contacts.map((c) => (c === contact ? updated : c)) })
      return { id: target, status: 'updated' }
    }
    case 'create_contact': {
      const email = yield* guard(() => optional(args.email, 320))
      if (email) {
        if (ws.contacts.some((c) => c.email.toLowerCase() === email.toLowerCase()))
          return yield* Effect.fail(new HttpError(409, 'Contact cannot be created.'))
        if (yield* contactForEmail(env, email))
          return yield* Effect.fail(new HttpError(409, 'Contact cannot be created.'))
      }
      const contact = yield* guard(() => ({
        id: uid,
        name: requiredText(args.name, 'name', 200),
        company: optional(args.company, 500),
        email,
        phone: optional(args.phone, 60),
        notes: optional(args.notes, 3000),
        smsConsent: false,
        emailConsent: false,
      }))
      yield* save({ contacts: [...ws.contacts, contact] })
      return { id: uid, status: 'created' }
    }
    case 'list_pipeline':
      return {
        pipelines: view.pipelines.map(({ id, name }) => ({ id, name })),
        stages: view.stages.map(({ id, name, pipelineId }) => ({ id, name, pipelineId })),
      }
    case 'list_deals': {
      const stage = yield* guard(() => optional(args.stageId))
      const rows = state.embedded
        ? view.deals.filter((d) => !stage || d.stageId === stage).slice(offset, offset + 100)
        : (yield* dealPage(env, member, stage, '', offset, 100)).deals
      return rows.map(({ id, title, value, stageId }) => ({ id, title, value, stageId }))
    }
    case 'move_deal': {
      const target = yield* readId()
      yield* addRecords(env, ws, [], [target])
      const deal = (yield* guard(() => scopeWorkspace(ws, member))).deals.find((d) => d.id === target)
      const stage = view.stages.find((s) => s.id === args.stageId)
      if (!deal || !stage) return yield* Effect.fail(missing())
      yield* addRecords(env, ws, [deal.contactId])
      yield* save({
        deals: ws.deals.map((d) => (d === deal ? { ...d, stageId: stage.id, updatedAt: now } : d)),
      })
      return { id: target, status: 'updated' }
    }
    case 'list_projects':
      return view.projects.map(({ id, name }) => ({ id, name }))
    case 'list_tasks':
      return view.tasks.map(({ id, title, due, done, projectId }) => ({
        id,
        title,
        due,
        done,
        projectId,
      }))
    case 'create_task': {
      const project = view.projects.find((p) => p.id === args.projectId)
      if (!project) return yield* Effect.fail(missing())
      const task = yield* guard(() => ({
        id: uid,
        title: requiredText(args.title, 'title', 200),
        projectId: project.id,
        assigneeId: member.id,
        due: optional(args.due, 10),
        done: false,
        milestone: false,
      }))
      yield* save({ tasks: [...ws.tasks, task] })
      return { id: uid, status: 'created' }
    }
    case 'set_task_done': {
      const task = yield* guard(() =>
        ws.tasks.find((t) => t.id === requiredText(args.id, 'record ID', 100) && t.assigneeId === member.id),
      )
      const done = args.done
      if (!task || typeof done !== 'boolean') return yield* Effect.fail(missing())
      yield* save({ tasks: ws.tasks.map((t) => (t === task ? { ...t, done } : t)) })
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
      const start = yield* guard(() => Date.parse(requiredText(args.start, 'start', 40)))
      const end = yield* guard(() => Date.parse(requiredText(args.end, 'end', 40)))
      if (!(end > start)) return yield* Effect.fail(invalid())
      const event = yield* guard(() => ({
        id: uid,
        title: requiredText(args.title, 'title', 200),
        start: new Date(start).toISOString(),
        end: new Date(end).toISOString(),
        memberId: member.id,
        shared: false,
        notes: optional(args.notes, 1500),
      }))
      yield* save({ events: [...ws.events, event] })
      return { id: uid, status: 'created' }
    }
    case 'list_files':
      return view.files.map(({ id, name, size, createdAt }) => ({ id, name, size, createdAt }))
    case 'list_mail': {
      const rows = yield* query(() =>
        env.DB.prepare(
          'SELECT message FROM mailbox WHERE member_id=? ORDER BY position DESC LIMIT 100 OFFSET ?',
        )
          .bind(member.id, offset)
          .all<{ message: string }>(),
      )
      return yield* guard(() =>
        rows.results.map((r) => {
          const { id, from, subject, createdAt } = JSON.parse(r.message) as Message
          return { id, from, subject, createdAt }
        }),
      )
    }
    case 'read_mail': {
      const mailId = yield* readId()
      const row = yield* query(() =>
        env.DB.prepare('SELECT message FROM mailbox WHERE member_id=? AND id=?')
          .bind(member.id, mailId)
          .first<{ message: string }>(),
      )
      if (!row) return yield* Effect.fail(missing())
      return { body: yield* guard(() => (JSON.parse(row.message) as Message).body) }
    }
    case 'list_payments':
      return view.payments.map(({ id, amount, status, createdAt }) => ({
        id,
        amount,
        status,
        createdAt,
      }))
    case 'list_workflows':
      return view.rules
    case 'draft_workflows': {
      const rules = yield* guard(() => {
        try {
          return draftRules(args.rules, ws)
        } catch {
          throw invalid()
        }
      })
      if (
        rules.some(
          (r) =>
            r.channel !== 'email' ||
            r.enabled ||
            r.replyMode ||
            (r.stageId && !grant.grants.includes('list_pipeline')),
        )
      )
        return yield* Effect.fail(invalid())
      yield* save({ rules: [...ws.rules, ...rules] })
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
      const platform = args.platform
      if (!isSocialPlatform(platform)) return yield* Effect.fail(invalid())
      const destination = yield* attempt(() => draftDestination(env, args))
      const text = yield* guard(() => requiredText(args.text, 'caption', 2200))
      const post: SocialPost = {
        id: uid,
        status: 'draft',
        platform,
        ...destination,
        text,
        scheduledAt: now,
        fileId: '',
      }
      yield* save({ posts: [...ws.posts, post] })
      return { status: 'draft', id: uid }
    }
    case 'integration_setup': {
      const provider = args.provider
      if (!origin || !isProvider(provider)) return yield* Effect.fail(invalid())
      return yield* guard(() => providerGuide(provider, origin))
    }
    case 'read_website':
      return yield* websiteCopy(env, args)
    case 'edit_website_draft':
      return yield* websiteCopy(env, args, guardCondition)
    case 'draft_landing_page':
      return yield* draftLandingPage(env, args, guardCondition)
    case 'list_team':
      return view.members.filter((m) => m.active).map(({ id, name }) => ({ id, name }))
    case 'request_onboarding':
    case 'request_offboarding': {
      const type = name === 'request_onboarding' ? 'onboard' : 'offboard'
      const team = yield* guard(() => {
        try {
          return parseSuggestion(JSON.stringify({ reply: 'Review request', team: { type, ...args } }), ws)
            .team
        } catch {
          throw invalid()
        }
      })
      if (!team || team.type !== type) return yield* Effect.fail(invalid())
      const memberId =
        team.type === 'offboard'
          ? ws.members.find((m) => m.active && m.name.trim().toLowerCase() === team.name.toLowerCase())?.id
          : undefined
      const result = yield* query(() =>
        env.DB.prepare(
          'UPDATE member_mcp SET pending=? WHERE member_id=? AND pending IS NULL AND ' + guardCondition.sql,
        )
          .bind(JSON.stringify({ id: uid, team, memberId }), member.id, ...guardCondition.params)
          .run(),
      )
      if (result.meta.changes !== 1)
        return yield* Effect.fail(new HttpError(409, 'Review pending requests and check access first.'))
      return {
        status: 'pending_review',
        next: 'Confirm in Profile → Personal MCP. No change has been made.',
      }
    }
    case 'run_report':
      return yield* agentReport(env, state, args)
    case 'finance_summary': {
      if (!(yield* financeRole(member))) return yield* missing()
      return yield* financeSummary(args)
    }
    case 'operations_summary': {
      const q = yield* guard(() =>
        operationQuestion({
          topic: 'both',
          days: args.days ?? 30,
          quiet: args.quiet ?? 14,
          rank: 'value',
        }),
      )
      return yield* operationsData(env, state, q)
    }
    default:
      return yield* Effect.fail(missing())
  }
})

export function runPersonalTool(
  env: Env,
  grant: PersonalGrant,
  name: PersonalTool,
  args: Record<string, unknown>,
  origin?: string,
) {
  return run(runPersonalToolEffect(grant, name, args, origin).pipe(Effect.provideService(Bindings, env)))
}
