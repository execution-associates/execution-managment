// Queries on the synced busy times, kept apart so booking and display need no provider code.
import type { Env } from './platform'

export async function syncedEvents(env: Env, account: string, from: number, to: number) {
  const { results } = await env.DB.prepare(
    `SELECT e.uid, e.starts, e.ends, e.all_day, e.title, e.busy, c.name FROM calendar_sync_events e
    JOIN calendar_sync_calendars c ON c.id = e.calendar
    WHERE c.account = ? AND c.reads = 1 AND c.removing = 0 AND c.kind IN ('caldav','google')
    AND e.starts < ? AND e.ends > ? ORDER BY e.starts LIMIT 5000`,
  )
    .bind(account, new Date(to).toISOString(), new Date(from).toISOString())
    .all<{
      uid: string
      starts: string
      ends: string
      all_day: number
      title: string
      busy: number
      name: string
    }>()
  return results.map((r) => ({
    uid: r.uid,
    title: r.title,
    source: r.name,
    allDay: !!r.all_day,
    start: r.all_day ? r.starts.slice(0, 10) : r.starts,
    end: r.all_day ? r.ends.slice(0, 10) : r.ends,
    busy: !!r.busy,
  }))
}

// True when a calendar this member syncs from shows them busy during the range.
export async function syncedConflict(env: Env, account: string, start: string, end: string) {
  return !!(await env.DB.prepare(
    `SELECT 1 FROM calendar_sync_events e JOIN calendar_sync_calendars c ON c.id = e.calendar
    WHERE c.account = ? AND c.reads = 1 AND c.removing = 0 AND e.busy = 1 AND e.starts < ? AND e.ends > ? LIMIT 1`,
  )
    .bind(account, new Date(end).toISOString(), new Date(start).toISOString())
    .first())
}
