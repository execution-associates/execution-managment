import { declarativeCatalog } from '../src/modules/catalog'
import {
  checklistAction,
  checklistPermission,
  exactObject,
  exactPermissions,
  hasChecklistItem,
  type ModuleInstallation,
  type ModuleManifest,
} from '../src/modules/manifest'
import { HttpError, isObject, json, readJsonObject } from './http'
import type { AuthContext, Env } from './platform'

type Row = {
  module_id: string
  installation_id: string
  version: number
  permissions: string
  checked: string
}

function granted(row: Row, manifest: ModuleManifest) {
  return row.version === manifest.version && row.permissions === JSON.stringify(manifest.permissions)
}

function installation(row: Row, manifest: ModuleManifest): ModuleInstallation {
  const available = granted(row, manifest)
  const stored: unknown = available ? JSON.parse(row.checked) : null
  const checked: Record<string, true> = Object.create(null)
  if (isObject(stored)) {
    for (const [id, value] of Object.entries(stored)) {
      if (value === true && hasChecklistItem(manifest, id)) checked[id] = true
    }
  }
  return {
    moduleId: manifest.id,
    installationId: row.installation_id,
    version: row.version,
    available,
    checked,
  }
}

export async function moduleRoute(request: Request, env: Env, auth: AuthContext) {
  const { member } = auth
  if (!member.active) throw new HttpError(403, 'Active workspace membership required.')
  const owner = [member.id, member.email.trim().toLowerCase()] as const
  const list = async () => {
    const { results } = await env.DB.prepare(
      'SELECT module_id, installation_id, version, permissions, checked FROM personal_module_installations WHERE member_id = ? AND member_email = ?',
    )
      .bind(...owner)
      .all<Row>()
    return json({
      installations: declarativeCatalog.flatMap((manifest) => {
        const row = results.find((row) => row.module_id === manifest.id)
        return row ? [installation(row, manifest)] : []
      }),
    })
  }

  if (request.method === 'GET') return list()
  if (request.method !== 'POST') throw new HttpError(405, 'Use GET or POST.')
  const body = await readJsonObject(request, 2048)
  const manifest = declarativeCatalog.find((manifest) => manifest.id === body.moduleId)
  if (!manifest) throw new HttpError(404, 'Module unavailable.')
  const scope = [...owner, manifest.id] as const
  const permissions = JSON.stringify(manifest.permissions)
  const invalid = () => new HttpError(400, 'Invalid module request.')

  if (body.action === 'install') {
    if (!exactObject(body, ['action', 'moduleId', 'version', 'permissions'])) throw invalid()
    if (body.version !== manifest.version || !exactPermissions(body.permissions, manifest.permissions))
      throw new HttpError(409, 'Review the current module version and permissions before installing.')
    await env.DB.prepare(
      `INSERT INTO personal_module_installations (member_id, member_email, module_id, installation_id, version, permissions)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (member_id, member_email, module_id) DO NOTHING`,
    )
      .bind(...scope, crypto.randomUUID(), manifest.version, permissions)
      .run()
    return list()
  }

  if (typeof body.installationId !== 'string' || !/^[a-f\d-]{36}$/.test(body.installationId)) throw invalid()
  const target = [...scope, body.installationId] as const
  if (body.action === 'uninstall') {
    if (!exactObject(body, ['action', 'moduleId', 'installationId'])) throw invalid()
    await env.DB.prepare(
      'DELETE FROM personal_module_installations WHERE member_id = ? AND member_email = ? AND module_id = ? AND installation_id = ?',
    )
      .bind(...target)
      .run()
    return list()
  }

  if (
    body.action !== checklistAction ||
    !exactObject(body, ['action', 'moduleId', 'installationId', 'itemId', 'checked']) ||
    typeof body.checked !== 'boolean' ||
    !hasChecklistItem(manifest, body.itemId)
  )
    throw invalid()
  if (!manifest.permissions.includes(checklistPermission))
    throw new HttpError(403, 'Module action unavailable.')

  const path = '$."' + body.itemId + '"'
  const result = await env.DB.prepare(
    `UPDATE personal_module_installations
     SET checked = CASE WHEN ? = 1 THEN json_set(checked, ?, json('true')) ELSE json_remove(checked, ?) END
     WHERE member_id = ? AND member_email = ? AND module_id = ? AND installation_id = ?
       AND version = ? AND permissions = ?`,
  )
    .bind(Number(body.checked), path, path, ...target, manifest.version, permissions)
    .run()
  if (!result.meta.changes) throw new HttpError(409, 'Refresh the module and review its installation.')
  return list()
}
