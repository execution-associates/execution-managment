import type { Env } from './platform'

export async function usedBytes(env: Env, memberId: string) {
  const row = await env.DB.prepare(
    `SELECT
      (SELECT coalesce(sum(size), 0) FROM workspace_files WHERE owner_id = ?) +
      (SELECT coalesce(sum(size), 0) FROM file_recovery WHERE owner_id = ?) +
      (SELECT coalesce(sum(size), 0) FROM social_media WHERE owner_id = ?) AS total`,
  )
    .bind(memberId, memberId, memberId)
    .first<{ total: number }>()
  return row?.total ?? 0
}
