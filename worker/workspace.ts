import { Effect, Schema } from 'effect'
import { WorkspaceUpdate } from '../src/protocol'
import { Snapshot } from '../src/model'
import { mergeScopedWorkspace, scopeWorkspace, validateWorkspace } from './access'
import { Bindings, Session, guard, wait } from './effects'
import { HttpError, reply, readJsonObject } from './http'
import { fullSnapshotEffect, writeWorkspaceEffect } from './platform'
import { addRecords } from './records'

export const workspaceRoute = Effect.fn('Workspace.route')(function* (request: Request) {
  const auth = yield* Session
  const env = yield* Bindings
  if (request.method === 'GET')
    return yield* reply(Snapshot, yield* fullSnapshotEffect(auth.state, auth.member))
  if (request.method !== 'PUT') return yield* new HttpError(405, 'Use GET or PUT.')
  const body = yield* wait(readJsonObject(request, 4_000_000))
  if (!Schema.is(WorkspaceUpdate.fields.revision)(body.revision)) {
    return yield* new HttpError(400, 'A workspace revision is required.')
  }
  if (body.revision !== auth.state.revision)
    return yield* new HttpError(409, 'The workspace changed. Refresh and try again.')
  const incoming = yield* guard(() => validateWorkspace(body.workspace))

  const base = auth.state.workspace
  const linkIds = [
    ...new Set(
      incoming.projects
        .filter(
          (p) =>
            p.dealId &&
            !base.deals.some((d) => d.id === p.dealId) &&
            !base.projects.some((old) => old.id === p.id && old.dealId === p.dealId),
        )
        .map((p) => p.dealId),
    ),
  ]
  if (linkIds.length) {
    const original = scopeWorkspace(
      { ...base, contacts: [...base.contacts], deals: [...base.deals] },
      auth.member,
    )
    yield* addRecords(env, base, [], linkIds)
    const expanded = scopeWorkspace(base, auth.member)
    if (
      linkIds.some(
        (id) => !expanded.deals.some((d) => d.id === id) && !incoming.deals.some((d) => d.id === id),
      )
    )
      return yield* new HttpError(400, 'Choose an accessible deal for this project.')
    incoming.deals.push(
      ...expanded.deals.filter(
        (d) =>
          !original.deals.some((old) => old.id === d.id) && !incoming.deals.some((row) => row.id === d.id),
      ),
    )
    incoming.contacts.push(
      ...expanded.contacts.filter(
        (c) =>
          !original.contacts.some((old) => old.id === c.id) &&
          !incoming.contacts.some((row) => row.id === c.id),
      ),
    )
  }
  const merged = yield* guard(() => mergeScopedWorkspace(auth.state.workspace, incoming, auth.member))
  const { workspace, contactCount = 0, dealCount = 0 } = auth.state
  if (
    (contactCount > workspace.contacts.length || dealCount > workspace.deals.length) &&
    (['contacts', 'deals'] as const).some((k) => {
      const old = new Set<unknown>(workspace[k])
      return merged[k].length !== old.size || merged[k].some((r) => !old.has(r))
    })
  )
    return yield* new HttpError(
      409,
      'Use the contact or deal editor to change paged records. Refresh to continue.',
    )
  const next = yield* writeWorkspaceEffect(auth.state, merged, {
    sessionHash: auth.sessionHash,
    retainSessionFor: auth.member.id,
  })
  if (!next) return yield* new HttpError(409, 'The workspace changed. Refresh and try again.')
  const member = merged.members.find((item) => item.id === auth.member.id && item.active)
  return yield* reply(Snapshot, yield* fullSnapshotEffect(next, member ?? auth.member))
})
