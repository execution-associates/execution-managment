import type { Task } from '../src/model'
import { parseRef, recordKinds, type Card, type RecordKind } from '../src/team-chat'
import { canAccess, scopeWorkspace } from './access'
import { visibleFile } from './file-catalog'
import { HttpError, json, readJsonObject } from './http'
import type { AuthContext, Env } from './platform'
import { contactPage, dealPage, lookup } from './records'
import { active, activeArgs, missing, scopeOf, visible } from './chat-access'

const discussed = ['contact', 'deal', 'project'] as const
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[\w.-]{1,100}$/.test(value)

// Opening a discussion creates it. The visible rule then decides, on every read, who may see the record.
export async function openDiscussion(request: Request, env: Env, auth: AuthContext) {
  const { kind, id } = await readJsonObject(request)
  if (!discussed.includes(kind as (typeof discussed)[number]) || !identifier(id)) throw missing()
  const key = 'record:' + kind + ':' + id
  const find = () =>
    env.DB.prepare(`SELECT c.id FROM chat_conversations c WHERE c.unique_key=? AND ${visible}`)
      .bind(key, scopeOf(auth))
      .first<string>('id')
  let conversation = await find()
  if (!conversation) {
    const card = (await resolve(env, auth, [kind + ':' + id]))[kind + ':' + id]
    if (!card) throw missing()
    await env.DB.prepare(
      `INSERT OR IGNORE INTO chat_conversations(id,kind,unique_key,record_kind,record_id,created_by,created_at)
       SELECT ?,'record',?,?,?,?,? WHERE ${active}`,
    )
      .bind(crypto.randomUUID(), key, kind as string, id, auth.member.id, Date.now(), ...activeArgs(auth))
      .run()
    conversation = await find()
  }
  if (!conversation) throw missing()
  return json({ id: conversation })
}

// A reference names a record by ID only. Each reader gets details only for records they may open.
async function resolve(env: Env, auth: AuthContext, refs: string[]) {
  const { member, state } = auth
  const wanted = new Map<RecordKind, string[]>(recordKinds.map((kind) => [kind, []]))
  for (const ref of refs) {
    const parsed = parseRef(ref)
    if (parsed) wanted.get(parsed.kind)!.push(parsed.id)
  }
  const cards: Record<string, Card | null> = Object.fromEntries(refs.map((ref) => [ref, null]))
  const ws = scopeWorkspace(state.workspace, member)
  const contacts = canAccess(member, 'Contacts') ? await lookup(env, 'contacts', wanted.get('contact')!) : []
  for (const c of contacts) cards['contact:' + c.id] = { title: c.name, detail: c.company || 'Contact' }
  const deals = canAccess(member, 'Pipeline') ? await lookup(env, 'deals', wanted.get('deal')!) : []
  for (const d of deals)
    if (member.role !== 'member' || d.ownerId === member.id)
      cards['deal:' + d.id] = {
        title: d.title,
        detail: [
          state.workspace.stages.find((s) => s.id === d.stageId)?.name,
          d.value ? '$' + d.value.toLocaleString('en-US') : '',
        ]
          .filter(Boolean)
          .join(' · '),
      }
  const projects = new Map(ws.projects.map((p) => [p.id, p]))
  for (const id of wanted.get('project')!) {
    const project = projects.get(id)
    if (project)
      cards['project:' + id] = { title: project.name, detail: project.due ? 'Due ' + project.due : 'Project' }
  }
  const state_ = (task: Task) => (task.done ? 'Done' : task.due ? 'Due ' + task.due : 'Open')
  for (const task of ws.tasks)
    if (wanted.get('task')!.includes(task.id))
      cards['task:' + task.id] = {
        title: task.title,
        detail: [state_(task), projects.get(task.projectId)?.name].filter(Boolean).join(' · '),
      }
  if (canAccess(member, 'Files') && wanted.get('file')!.length) {
    const { results } = await env.DB.prepare(
      `SELECT id,name,size FROM workspace_files WHERE id IN (SELECT value FROM json_each(?)) AND ${visibleFile}`,
    )
      .bind(JSON.stringify(wanted.get('file')), member.id, member.id)
      .all<{ id: string; name: string; size: number }>()
    for (const f of results) cards['file:' + f.id] = { title: f.name, detail: 'File' }
  }
  return cards
}
export async function cards(request: Request, env: Env, auth: AuthContext) {
  const { refs } = await readJsonObject(request)
  if (!Array.isArray(refs) || refs.length > 100 || refs.some((r) => typeof r !== 'string' || !parseRef(r)))
    throw new HttpError(400, 'Invalid record references.')
  return json({ cards: await resolve(env, auth, refs) })
}

export async function pickRecords(env: Env, auth: AuthContext, query: URLSearchParams) {
  const q = (query.get('q') ?? '').trim().toLowerCase().slice(0, 100)
  const { member } = auth
  const ws = scopeWorkspace(auth.state.workspace, member)
  const matches = (name: string) => name.toLowerCase().includes(q)
  const [contacts, deals, files] = await Promise.all([
    canAccess(member, 'Contacts') ? contactPage(env, q, 0, 6).then((r) => r.contacts) : [],
    canAccess(member, 'Pipeline') ? dealPage(env, member, '', q, 0, 6).then((r) => r.deals) : [],
    canAccess(member, 'Files')
      ? env.DB.prepare(
          `SELECT id,name,owner_id,drive_shared FROM workspace_files WHERE ${visibleFile} AND instr(lower(name),?)
           ORDER BY created_at DESC LIMIT 6`,
        )
          .bind(member.id, member.id, q)
          .all<{ id: string; name: string; owner_id: string; drive_shared: number }>()
          .then((r) => r.results)
      : [],
  ])
  return json({
    records: [
      ...contacts.map((c) => ({ ref: 'contact:' + c.id, title: c.name, detail: c.company || 'Contact' })),
      ...deals.map((d) => ({ ref: 'deal:' + d.id, title: d.title, detail: 'Deal' })),
      ...ws.projects
        .filter((p) => matches(p.name))
        .slice(0, 6)
        .map((p) => ({ ref: 'project:' + p.id, title: p.name, detail: 'Project' })),
      ...files.map((f) => ({
        ref: 'file:' + f.id,
        title: f.name,
        detail: f.drive_shared ? 'Team file' : 'Private file',
        // Only an owner can widen access, so only an owner is offered it.
        ...(!f.drive_shared && f.owner_id === member.id ? { restricted: true } : {}),
      })),
    ],
  })
}
