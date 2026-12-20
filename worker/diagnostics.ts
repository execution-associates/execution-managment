import * as Contracts from '../src/contracts'
import { Effect, Result } from 'effect'
import * as Fx from './effects'
import { sections } from './access'
import { HttpError, reply, readJsonObject } from './http'
import type { AuthContext, Env } from './platform'

// Optional diagnostics. Everything stored or sent is a count keyed by UTC day, one of two kinds
// and a module name from a fixed list. Nothing here accepts or keeps free text, URLs, member or
// customer data, addresses or installation identifiers.

type DiagnosticsEnv = Env & { DIAGNOSTICS_URL?: string }
type Settings = { enabled: number; share: number; last_shared_day: string | null }
type Row = { day: string; kind: string; section: string; count: number }
export type DiagnosticKind = (typeof diagnosticKinds)[number]
export type DiagnosticCounts = Record<DiagnosticKind, Record<string, number>>

export const diagnosticKinds = ['view', 'error'] as const
export const diagnosticSections: readonly string[] = sections
export const diagnosticSchema = 1
// Shared values are rounded down to one of these steps, which also bounds them.
export const diagnosticSteps = [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000] as const

const dailyLimit = 100_000
const reportDays = 30
const retentionDays = 35
const dayLength = 86_400_000
const dayPattern = /^\d{4}-\d{2}-\d{2}$/
const prunedDays = new WeakMap<D1Database, string>()

export function diagnosticDay(time = Date.now()) {
  return new Date(time).toISOString().slice(0, 10)
}

export function coarseCount(count: number) {
  let result = 0
  for (const step of diagnosticSteps) if (count >= step) result = step
  return result
}

/** Accepts only an HTTPS URL on a named host, without credentials, query or fragment. */
export function collectorUrl(value?: string) {
  if (!value || value.length > 300) return null
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return null
  }
  const host = url.hostname
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.port && url.port !== '443') ||
    host === 'localhost' ||
    !host.includes('.') ||
    host.includes(':') ||
    /^[\d.]+$/.test(host) ||
    /\.(local|localhost|internal|test|invalid)$/.test(host)
  )
    return null
  return url
}

/** Returns the validated counts of an outbound payload, or null. Used by the optional receiver. */
export function parseSharedReport(value: unknown): { day: string; counts: DiagnosticCounts } | null {
  if (!plain(value) || !sameKeys(value, ['v', 'day', 'counts'])) return null
  if (value.v !== diagnosticSchema || typeof value.day !== 'string' || !dayPattern.test(value.day))
    return null
  const time = Date.parse(value.day + 'T00:00:00Z')
  if (!Number.isFinite(time) || diagnosticDay(time) !== value.day) return null
  if (!plain(value.counts) || !sameKeys(value.counts, diagnosticKinds)) return null
  const counts = emptyCounts()
  for (const kind of diagnosticKinds) {
    const group = value.counts[kind]
    if (!plain(group) || Object.keys(group).length > 40) return null
    for (const [section, count] of Object.entries(group)) {
      if (!(diagnosticSteps as readonly unknown[]).includes(count)) return null
      // Modules this version does not know are dropped, so no arbitrary text is ever stored.
      if (diagnosticSections.includes(section)) counts[kind][section] = count as number
    }
  }
  return { day: value.day, counts }
}

export function diagnosticsRoute(request: Request, env: Env, auth: AuthContext) {
  return Effect.gen(function* () {
    const { pathname } = new URL(request.url)
    const config = env as DiagnosticsEnv
    if (pathname === '/api/diagnostics/event') {
      if (request.method !== 'POST') return yield* new HttpError(405, 'Use POST.')
      const input = yield* Fx.wait(readJsonObject(request, 256))
      const kind = diagnosticKinds.find((value) => value === input.kind)
      const section = diagnosticSections.find((value) => value === input.section)
      if (!kind || !section) return yield* new HttpError(400, 'Unknown diagnostic event.')
      const { enabled } = yield* settings(env)
      if (enabled) {
        yield* Fx.query(() =>
          env.DB.prepare(
            `INSERT INTO diagnostics_counts (day, kind, section, count) VALUES (?, ?, ?, 1)
        ON CONFLICT(day, kind, section) DO UPDATE SET count = count + 1 WHERE count < ?`,
          )
            .bind(diagnosticDay(), kind, section, dailyLimit)
            .run(),
        )
      }
      return yield* reply(Contracts.DiagnosticsEvent, { enabled: Boolean(enabled) })
    }

    if (auth.member.role !== 'admin') return yield* new HttpError(403, 'Administrator access is required.')
    if (pathname === '/api/diagnostics') {
      if (request.method === 'DELETE') {
        yield* Fx.query(() => env.DB.prepare('DELETE FROM diagnostics_counts').run())
        return yield* reply(Contracts.DiagnosticsSummary, yield* summary(config))
      }
      if (request.method !== 'GET') return yield* new HttpError(405, 'Use GET or DELETE.')
      return yield* reply(Contracts.DiagnosticsSummary, yield* summary(config))
    }
    if (pathname === '/api/diagnostics/settings') {
      if (request.method !== 'POST') return yield* new HttpError(405, 'Use POST.')
      const input = yield* Fx.wait(readJsonObject(request, 256))
      const current = yield* settings(env)
      const enabled = typeof input.enabled === 'boolean' ? input.enabled : Boolean(current.enabled)
      const share = enabled && (typeof input.share === 'boolean' ? input.share : Boolean(current.share))
      if (share && !collectorUrl(config.DIAGNOSTICS_URL)) {
        return yield* new HttpError(
          400,
          'Set DIAGNOSTICS_URL to an HTTPS collector you operate before sharing.',
        )
      }
      // Opting in skips the current day, so nothing recorded before the opt-in is ever sent.
      yield* Fx.query(() =>
        env.DB.prepare(
          `INSERT INTO diagnostics_settings (id, enabled, share, last_shared_day) VALUES (1, ?1, ?2, ?3)
      ON CONFLICT(id) DO UPDATE SET enabled = ?1, share = ?2,
        last_shared_day = CASE WHEN ?2 = 1 AND share = 0 THEN ?3 ELSE last_shared_day END`,
        )
          .bind(enabled ? 1 : 0, share ? 1 : 0, diagnosticDay(Date.now() + dayLength))
          .run(),
      )
      return yield* reply(Contracts.DiagnosticsSummary, yield* summary(config))
    }
    return yield* new HttpError(404, 'Not found.')
  })
}

/** Daily housekeeping for the host cron. After the first call of a UTC day it returns at once. */
export function pruneDiagnostics(env: Env): Effect.Effect<void, Fx.RequestError> {
  return Effect.gen(function* () {
    const today = diagnosticDay()
    if (prunedDays.get(env.DB) === today) return
    const cleanupResult = yield* Effect.result(
      Effect.gen(function* () {
        yield* Fx.query(() =>
          env.DB.prepare('DELETE FROM diagnostics_counts WHERE day < ?')
            .bind(diagnosticDay(Date.now() - retentionDays * dayLength))
            .run(),
        )
        yield* shareCompletedDay(env as DiagnosticsEnv, today)
        prunedDays.set(env.DB, today)
      }),
    )
    if (Result.isFailure(cleanupResult)) {
      const error = cleanupResult.failure

      console.error('Diagnostics housekeeping failed.', error instanceof Error ? error.name : 'Unknown error')
    }
  })
}

function shareCompletedDay(env: DiagnosticsEnv, today: string) {
  return Effect.gen(function* () {
    const url = collectorUrl(env.DIAGNOSTICS_URL)
    if (!url) return
    const day = diagnosticDay(Date.now() - dayLength)
    // Claim the day first: a failed delivery is dropped, never retried or queued.
    const claim = yield* Fx.query(() =>
      env.DB.prepare(
        `UPDATE diagnostics_settings SET last_shared_day = ?
    WHERE id = 1 AND enabled = 1 AND share = 1 AND (last_shared_day IS NULL OR last_shared_day < ?)`,
      )
        .bind(today, today)
        .run(),
    )
    if (!claim.meta.changes) return
    const rows = yield* Fx.query(() =>
      env.DB.prepare('SELECT day, kind, section, count FROM diagnostics_counts WHERE day = ?')
        .bind(day)
        .all<Row>(),
    )
    const body = sharedReport(day, rows.results)
    if (!body) return
    const response = yield* Fx.wait(
      fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      }),
    )
    yield* Fx.wait(response.body?.cancel())
  })
}

function sharedReport(day: string, rows: Row[]) {
  const counts = emptyCounts()
  let any = false
  for (const row of rows) {
    const kind = diagnosticKinds.find((value) => value === row.kind)
    const count = coarseCount(row.count)
    if (!kind || !count || !diagnosticSections.includes(row.section)) continue
    counts[kind][row.section] = count
    any = true
  }
  return any ? { v: diagnosticSchema, day, counts } : null
}

function settings(env: Env): Effect.Effect<Settings, Fx.RequestError> {
  return Effect.gen(function* () {
    const row = yield* Fx.query(() =>
      env.DB.prepare(
        'SELECT enabled, share, last_shared_day FROM diagnostics_settings WHERE id = 1',
      ).first<Settings>(),
    )
    return row ?? { enabled: 1, share: 0, last_shared_day: null }
  })
}

function summary(env: DiagnosticsEnv) {
  return Effect.gen(function* () {
    const now = Date.now()
    const today = diagnosticDay(now)
    const week = diagnosticDay(now - 6 * dayLength)
    const [current, rows] = yield* Effect.all(
      [
        settings(env),
        Fx.query(() =>
          env.DB.prepare(
            'SELECT day, kind, section, count FROM diagnostics_counts WHERE day >= ? ORDER BY day',
          )
            .bind(diagnosticDay(now - (reportDays - 1) * dayLength))
            .all<Row>(),
        ),
      ],
      { concurrency: 2 },
    )
    const modules = diagnosticSections.map((section) => ({
      section,
      views: 0,
      errors: 0,
      views7: 0,
      errors7: 0,
    }))
    const latest = rows.results.findLast((row) => row.day < today)?.day
    for (const row of rows.results) {
      const entry = modules.find((value) => value.section === row.section)
      if (!entry) continue
      if (row.kind === 'view') {
        entry.views += row.count
        if (row.day >= week) entry.views7 += row.count
      } else if (row.kind === 'error') {
        entry.errors += row.count
        if (row.day >= week) entry.errors7 += row.count
      }
    }
    const url = collectorUrl(env.DIAGNOSTICS_URL)
    return {
      enabled: Boolean(current.enabled),
      share: Boolean(current.enabled && current.share && url),
      collector: url?.host ?? null,
      days: reportDays,
      modules,
      report: {
        report: 'execution-managment-diagnostics',
        schema: diagnosticSchema,
        generated: today,
        days: reportDays,
        recording: Boolean(current.enabled),
        modules: Object.fromEntries(
          modules
            .filter((entry) => entry.views || entry.errors)
            .map(({ section, ...counts }) => [section, counts]),
        ),
      },
      // What one daily delivery looks like, built from the most recent completed day.
      shared: latest
        ? sharedReport(
            latest,
            rows.results.filter((row) => row.day === latest),
          )
        : null,
    }
  })
}

function emptyCounts(): DiagnosticCounts {
  return { view: {}, error: {} }
}

function plain(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sameKeys(value: Record<string, unknown>, keys: readonly string[]) {
  const actual = Object.keys(value)
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key))
}
