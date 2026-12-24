import { eligible, type PlaybookTool } from '../src/mcp-policy'
import type { Contact, Deal } from '../src/model'
import {
  conditionFields,
  kindLabels,
  localItems,
  loopSources,
  newNode,
  newPlaybook,
  operatorLabels,
  playbookLimits,
  playbookProblems,
  previewPlaybook,
  readPlaybook,
  recordActions,
  sharedFields,
  textFields,
  type NodeKind,
} from '../src/workflow-playbooks'
import { workflowTriggers } from '../src/workflow-template'
import { HttpError } from './http'
import type { PersonalGrant } from './member-mcp'
import type { Env } from './platform'

const definition = { type: 'object', description: 'Playbook definition from playbook_schema.' }
const money = { type: 'number', minimum: 0, maximum: Number.MAX_SAFE_INTEGER }
export const playbookToolSchemas = {
  playbook_schema: { properties: {}, required: [] },
  preview_playbook: {
    properties: { playbook: definition, dealValue: money, paymentAmount: money },
    required: ['playbook'],
  },
  draft_playbook: { properties: { playbook: definition }, required: ['playbook'] },
}

function sampleAmount(value: unknown) {
  if (value === undefined) return 100
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > money.maximum)
    throw new HttpError(400, 'Use a nonnegative synthetic amount.')
  return value
}

const sampleDate = '2026-01-01T00:00:00.000Z'
const sampleContact: Contact = {
  id: 'sample-contact',
  name: 'Sample Contact',
  company: 'Example Company',
  email: 'contact@example.invalid',
  phone: '',
  notes: 'Synthetic contact notes.',
  tags: 'sample',
  smsConsent: false,
  emailConsent: false,
}

export async function runPlaybookTool(
  env: Env,
  grant: PersonalGrant,
  name: PlaybookTool,
  args: Record<string, unknown>,
  guard: { sql: string; params: unknown[] },
) {
  const { member, state } = grant
  if (!grant.grants.includes(name) || !eligible(member, name))
    throw new HttpError(403, 'This playbook tool is not permitted.')
  const { properties } = playbookToolSchemas[name]
  if (Object.keys(args).some((key) => !Object.hasOwn(properties, key)))
    throw new HttpError(400, 'Check the playbook tool inputs.')
  if (name === 'playbook_schema')
    return {
      triggers: workflowTriggers,
      limits: playbookLimits,
      actions: recordActions,
      loops: loopSources,
      conditionFields,
      operators: operatorLabels,
      sharedFields,
      templateFields: Object.fromEntries(textFields),
      stepExamples: Object.fromEntries(
        (Object.keys(kindLabels) as NodeKind[]).map((kind) => [kind, { ...newNode(kind), id: kind }]),
      ),
      example: { ...newPlaybook(), name: 'Example playbook', steps: [{ ...newNode('wait'), id: 'wait' }] },
    }

  let playbook
  try {
    playbook = readPlaybook(args.playbook)
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : 'Check the playbook.')
  }
  const savedDefinition = JSON.stringify(playbook)
  if (savedDefinition.length > 64_000) throw new HttpError(413, 'Shorten this playbook to fit 64 KB.')
  const { stages, members, projects } = state.workspace
  const problems = playbookProblems(playbook, { stages, members, projects })
  if (name === 'preview_playbook') {
    const value = sampleAmount(args.dealValue)
    const paymentAmount = sampleAmount(args.paymentAmount)
    if (problems.length) return { synthetic: true, problems, trace: [] }
    const stageId = playbook.stageId || 'sample-stage'
    const refs = {
      stages: [
        ...stages.map((stage) => ({ ...stage, name: 'Example stage' })),
        { id: 'sample-stage', name: 'Sample starting stage', outcome: 'open' as const, pipelineId: '', color: '' },
      ],
      members: members.map((teammate) => ({ ...teammate, name: 'Example teammate' })),
      projects: projects.map((project) => ({ ...project, name: 'Example project' })),
    }
    const deal: Deal = {
      id: 'sample-deal',
      title: 'Sample Deal',
      contactId: sampleContact.id,
      stageId,
      value,
      ownerId: '',
      updatedAt: sampleDate,
      notes: 'Synthetic deal notes.',
    }
    const contacts = [sampleContact, { ...sampleContact, id: 'sample-peer', name: 'Sample Peer' }]
    return {
      synthetic: true,
      problems,
      trace: await previewPlaybook(
        playbook,
        {
          refs,
          context: {
            contact: sampleContact,
            deal: playbook.trigger === 'contact.created' ? undefined : deal,
            amount: playbook.trigger === 'payment.received' ? paymentAmount : undefined,
          },
          loadItems: (node, context) => localItems(node, context, { contacts, deals: [deal], stages: refs.stages }),
        },
        Date.parse(sampleDate),
      ),
    }
  }

  if (problems.length) throw new HttpError(400, problems[0].message)
  const id = crypto.randomUUID()
  const revision = crypto.randomUUID()
  const result = await env.DB.prepare(
    `INSERT INTO workflow_playbooks (id,revision,status,trigger,stage_id,daily_limit,definition,owner_id,owner_email,updated_at)
     SELECT ?,?,'draft',?,?,?,?,?,?,? WHERE (SELECT count(*) FROM workflow_playbooks)<50 AND ${guard.sql}`,
  )
    .bind(
      id,
      revision,
      playbook.trigger,
      playbook.stageId,
      playbook.dailyLimit,
      savedDefinition,
      member.id,
      member.email,
      Date.now(),
      ...guard.params,
    )
    .run()
  if (result.meta.changes !== 1)
    throw new HttpError(409, 'Access or workspace changed, or the playbook limit was reached.')
  return { id, revision, status: 'draft' }
}
