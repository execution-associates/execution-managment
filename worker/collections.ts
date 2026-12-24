import { HttpError, json, readJsonObject } from './http'
import { canAccess, type AuthContext, type Env } from './platform'
import { auditPage, changeField, changeObject, createField, createObject } from './collections-schema'
import {
  bulkEdit,
  createRecord,
  historyPage,
  listParams,
  listRecords,
  purgeRecord,
  readRecord,
  relatedRecords,
  revertRecord,
  setDeleted,
  updateRecord,
} from './collections-records'
import {
  defineObject,
  idPattern,
  numberParam,
  only,
  openContext,
  rowAccess,
  unavailable,
  type Builtins,
  type Guard,
} from './collections-store'

export type { Guard as CollectionGuard } from './collections-store'

const wrongMethod = () => new HttpError(405, 'This method is unavailable here.')

/**
 * Serves /api/collections and everything below it. See src/collections-model.ts for the contract.
 * The caller must already have authenticated the member and checked the request origin.
 * `guard` is trusted SQL that every write checks in its own transaction. A failed guard is 409.
 * `builtins` can hide links to contacts or deals beyond the member's own access, never widen it.
 */
export async function collectionsRoute(
  request: Request,
  env: Env,
  auth: AuthContext,
  guard?: Guard,
  builtins?: Builtins,
): Promise<Response> {
  // Custom objects live in Contacts. canAccess also refuses inactive members.
  if (!canAccess(auth.member, 'Contacts')) throw new HttpError(403, 'Missing Contacts access.')
  const url = new URL(request.url)
  const [, , root, key, area, id, action, ...rest] = url.pathname.replace(/\/$/, '').split('/')
  if (root !== 'collections' || rest.length || [key, area, id, action].includes('')) throw unavailable()
  const { method } = request
  const params = url.searchParams
  const ctx = await openContext(env, auth, guard, builtins)
  const archived = ctx.admin && params.get('archived') === 'true'

  if (key === undefined) {
    if (method === 'POST') return createObject(request, ctx)
    if (method !== 'GET') throw wrongMethod()
    const objects = [...ctx.objects.values()].filter(
      (o) => (archived && o.archived) || rowAccess(ctx, o).read !== 'none',
    )
    return json({ objects: objects.map((o) => defineObject(ctx, o, archived)) })
  }
  if (key === 'related' && area === undefined) {
    if (method !== 'GET') throw wrongMethod()
    return relatedRecords(ctx, url)
  }

  const object = ctx.objects.get(key)
  if (!object || (!ctx.admin && rowAccess(ctx, object).read === 'none')) throw unavailable()
  if (area === undefined) {
    if (method === 'GET') return json({ object: defineObject(ctx, object, archived) })
    if (method === 'PATCH' || method === 'DELETE') return changeObject(request, ctx, object)
    throw wrongMethod()
  }
  if (area === 'fields' && action === undefined) {
    if (id === undefined && method === 'POST') return createField(request, ctx, object)
    if (id !== undefined && (method === 'PATCH' || method === 'DELETE'))
      return changeField(request, ctx, object, id)
    throw wrongMethod()
  }
  if (area === 'audit' && id === undefined) {
    if (method !== 'GET') throw wrongMethod()
    return auditPage(request, ctx, object)
  }

  // Archived objects keep their records, but nobody can open them until the object is restored.
  if (object.archived) throw unavailable()
  if ((area === 'query' || area === 'bulk') && id === undefined) {
    if (method !== 'POST') throw wrongMethod()
    return area === 'bulk'
      ? bulkEdit(request, ctx, object)
      : listRecords(ctx, object, await readJsonObject(request, 200_000))
  }
  if (area !== 'records') throw unavailable()
  if (id === undefined) {
    if (method === 'GET') return listRecords(ctx, object, listParams(url))
    if (method === 'POST') return createRecord(request, ctx, object)
    throw wrongMethod()
  }
  if (!idPattern.test(id)) throw unavailable()
  if (action === undefined) {
    if (method === 'GET') return readRecord(ctx, object, id)
    if (method === 'PATCH') return updateRecord(request, ctx, object, id)
    if (method !== 'DELETE') throw wrongMethod()
    const revision = numberParam(params, 'revision')
    return params.get('permanent') === 'true'
      ? purgeRecord(ctx, object, id, revision)
      : setDeleted(ctx, object, id, revision, 'delete')
  }
  if (action === 'history') {
    if (method !== 'GET') throw wrongMethod()
    return historyPage(request, ctx, object, id)
  }
  if (action !== 'restore' && action !== 'revert') throw unavailable()
  if (method !== 'POST') throw wrongMethod()
  if (action === 'revert') return revertRecord(request, ctx, object, id)
  const body = await readJsonObject(request)
  only(body, ['revision'])
  return setDeleted(ctx, object, id, body.revision, 'restore')
}
