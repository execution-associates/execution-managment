import { canAccess, writeWorkspace, type Env, type AuthContext } from './platform'
import { json, readJsonObject, HttpError } from './http'

const missing = () => new HttpError(404, 'File not found.')
const changed = () =>
  new HttpError(409, 'Files or team access changed. Reopen sharing and check the current selection.')

export async function fileSharing(request: Request, env: Env, auth: AuthContext, id: string) {
  const { member, state, sessionHash } = auth
  if (!canAccess(member, 'Files')) throw missing()
  // Only owners may see the recipient list. Mail originals have no Drive visibility.
  const file = await env.DB.prepare(
    'SELECT drive_shared FROM workspace_files WHERE id=? AND owner_id=? AND drive_shared IS NOT NULL',
  )
    .bind(id, member.id)
    .first<{ drive_shared: number }>()
  if (!file) throw missing()
  const people = state.workspace.members.filter((m) => m.id !== member.id && canAccess(m, 'Files'))
  if (request.method === 'GET') {
    const { results } = await env.DB.prepare('SELECT member_id FROM file_shares WHERE file_id=?')
      .bind(id)
      .all<{ member_id: string }>()
    const selected = new Set(results.map((r) => r.member_id))
    return json({
      revision: state.revision,
      team: !!file.drive_shared,
      people: people.map((m) => ({ id: m.id, name: m.name, selected: selected.has(m.id) })),
    })
  }
  if (request.method !== 'POST') throw new HttpError(405, 'Use GET or POST.')
  const data = await readJsonObject(request, 128000)
  if (data.revision !== state.revision) throw changed()
  const { team, ids } = data
  const eligible = new Set(people.map((m) => m.id))
  if (
    typeof team !== 'boolean' ||
    !Array.isArray(ids) ||
    (team && ids.length) ||
    new Set(ids).size !== ids.length ||
    ids.some((v) => !eligible.has(v))
  )
    throw new HttpError(400, 'Choose individual teammates with Files access or the whole team.')
  const owner = 'id=? AND owner_id=? AND drive_shared IS NOT NULL'
  const applied = 'EXISTS (SELECT 1 FROM workspace_state WHERE id=1 AND last_write=?)'
  // The workspace only has a preview. Apply visibility to the indexed row even for older files.
  const saved = await writeWorkspace(env, state, state.workspace, {
    sessionHash,
    condition: { sql: 'EXISTS(SELECT 1 FROM workspace_files WHERE ' + owner + ')', params: [id, member.id] },
    writes: (writeId) => [
      env.DB.prepare('UPDATE workspace_files SET drive_shared=? WHERE ' + owner + ' AND ' + applied).bind(
        Number(team),
        id,
        member.id,
        writeId,
      ),
      env.DB.prepare('DELETE FROM file_shares WHERE file_id=? AND ' + applied).bind(id, writeId),
      env.DB.prepare(
        'INSERT INTO file_shares(file_id,member_id,version) SELECT ?,value,? FROM json_each(?) WHERE ' +
          applied,
      ).bind(id, writeId, JSON.stringify(ids), writeId),
    ],
  })
  if (!saved) throw changed()
  return json({ ok: true })
}
