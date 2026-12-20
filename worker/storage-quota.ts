import type { Env } from './platform'
import { Effect } from 'effect'
import { query, run } from './effects'

export const quotaSql = `
      (SELECT coalesce(sum(size), 0) FROM workspace_files WHERE owner_id = ?) +
      (SELECT coalesce(sum(size), 0) FROM file_recovery WHERE owner_id = ?) +
      (SELECT coalesce(sum(size), 0) FROM social_media WHERE owner_id = ?) +
      (SELECT coalesce(sum(size),0) FROM file_uploads WHERE owner_id=? AND state!='done')`

export function quotaArgs(id: string) {
  return [id, id, id, id]
}
export function usedBytesEffect(env: Env, memberId: string) {
  return query(() =>
    env.DB.prepare('SELECT ' + quotaSql + ' AS total')
      .bind(...quotaArgs(memberId))
      .first<{ total: number }>(),
  ).pipe(Effect.map((row) => row?.total ?? 0))
}

export function usedBytes(env: Env, memberId: string) {
  return run(usedBytesEffect(env, memberId))
}
