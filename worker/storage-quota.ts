import type { Env } from './platform'

export const quotaSql = `
      (SELECT coalesce(sum(size), 0) FROM workspace_files WHERE owner_id = ?) +
      (SELECT coalesce(sum(size), 0) FROM file_recovery WHERE owner_id = ?) +
      (SELECT coalesce(sum(size), 0) FROM social_media WHERE owner_id = ?) +
      (SELECT coalesce(sum(size),0) FROM file_uploads WHERE owner_id=? AND state!='done') +
      (SELECT coalesce(sum(size),0) FROM sign_requests WHERE owner_id=?)`

export function quotaArgs(id: string) {
  return [id, id, id, id, id]
}
export async function usedBytes(env: Env, memberId: string) {
  const row = await env.DB.prepare('SELECT ' + quotaSql + ' AS total')
    .bind(...quotaArgs(memberId))
    .first<{ total: number }>()
  return row?.total ?? 0
}
