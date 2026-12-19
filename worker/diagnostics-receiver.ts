import { Effect } from 'effect'
import { attempt, query, run } from './effects'
import { diagnosticDay, diagnosticKinds, parseSharedReport } from './diagnostics'
import { HttpError, json, matchesSecret, readJson } from './http'

// Optional standalone collector for installations that opt in to sharing diagnostics.
// It adds validated step counts to per-day totals and stores nothing else: no addresses,
// headers, identifiers or text supplied by the caller.

interface ReceiverEnv {
  DB: D1Database
  READ_TOKEN?: string
}

const retentionDays = 400
const acceptedDays = 3
const reportLimit = 1_000_000
const dayLength = 86_400_000

const receive = Effect.fn('Diagnostics.receive')(function* (request: Request, env: ReceiverEnv) {
  const report = parseSharedReport(yield* attempt(() => readJson(request, 4096)))
  const today = diagnosticDay()
  if (!report || report.day > today || report.day < diagnosticDay(Date.now() - acceptedDays * dayLength)) {
    return yield* new HttpError(400, 'Invalid report.')
  }
  const statements = diagnosticKinds.flatMap((kind) =>
    Object.entries(report.counts[kind]).map(([section, count]) =>
      env.DB.prepare(
        `INSERT INTO usage (day, kind, section, total, reports) VALUES (?, ?, ?, ?, 1)
        ON CONFLICT(day, kind, section) DO UPDATE SET total = total + excluded.total, reports = reports + 1
        WHERE reports < ?`,
      ).bind(report.day, kind, section, count, reportLimit),
    ),
  )
  if (statements.length) yield* query(() => env.DB.batch(statements))
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } })
})

const aggregate = Effect.fn('Diagnostics.aggregate')(function* (request: Request, env: ReceiverEnv) {
  if (!env.READ_TOKEN || env.READ_TOKEN.length < 32)
    return yield* new HttpError(503, 'Reading is not configured.')
  const [scheme, token = ''] = (request.headers.get('Authorization') ?? '').split(' ')
  if (scheme !== 'Bearer' || !(yield* attempt(() => matchesSecret(token, env.READ_TOKEN)))) {
    return yield* new HttpError(401, 'Unauthorized.')
  }
  const requested = Number(new URL(request.url).searchParams.get('days') ?? 30)
  const days = Number.isInteger(requested) && requested >= 1 && requested <= retentionDays ? requested : 30
  const rows = yield* query(() =>
    env.DB.prepare(
      'SELECT day, kind, section, total, reports FROM usage WHERE day >= ? ORDER BY day, kind, section',
    )
      .bind(diagnosticDay(Date.now() - (days - 1) * dayLength))
      .all(),
  )
  return json({ days, rows: rows.results })
})

export default {
  fetch(request: Request, env: ReceiverEnv) {
    const { pathname } = new URL(request.url)
    const handler =
      pathname === '/v1/report' && request.method === 'POST'
        ? receive
        : pathname === '/v1/aggregate' && request.method === 'GET'
          ? aggregate
          : undefined
    if (!handler) return Promise.resolve(json({ error: 'Not found.' }, 404))
    return run(
      handler(request, env).pipe(
        Effect.catchTag('HttpError', (error) => Effect.succeed(json({ error: error.message }, error.status))),
        Effect.catchCause(() =>
          Effect.sync(() => {
            console.error('Diagnostics receiver failed.')
            return json({ error: 'The request could not be completed.' }, 500)
          }),
        ),
      ),
    )
  },
  scheduled(_event: unknown, env: ReceiverEnv) {
    return run(
      query(() =>
        env.DB.prepare('DELETE FROM usage WHERE day < ?')
          .bind(diagnosticDay(Date.now() - retentionDays * dayLength))
          .run(),
      ).pipe(Effect.asVoid),
    )
  },
}
