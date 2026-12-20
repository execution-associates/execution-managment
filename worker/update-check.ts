import * as Contracts from '../src/contracts'
import { Effect, Result, Schema } from 'effect'
import * as Fx from './effects'
import { version } from '../package.json'
import { categories, project, stableVersion, type Counts, type InstallInfo } from '../src/update-check'
import { HttpError, reply, readBoundedStream, readJsonObject } from './http'
import type { AuthContext, Env } from './platform'

const Release = Schema.Struct({
  tag_name: Schema.String,
  draft: Schema.Literal(false),
  prerelease: Schema.Literal(false),
})

export function installation(env: Env, auth: AuthContext): InstallInfo {
  const { state } = auth
  const counts = {} as Counts
  for (const k of categories) counts[k] = state.workspace[k].length
  counts.contacts = state.contactCount ?? counts.contacts
  counts.deals = state.dealCount ?? counts.deals
  return {
    host: env.RUNTIME_HOST ?? 'Unknown',
    receipt: {
      format: 'execution-managment-counts-v1',
      captured: Date.now(),
      version: 'v' + version,
      counts,
    },
  }
}

export function updateRoute(request: Request, env: Env, auth: AuthContext) {
  return Effect.gen(function* () {
    if (auth.member.role !== 'admin') return yield* new HttpError(403, 'Administrator access required.')
    if (request.method === 'GET') return yield* reply(Contracts.InstallInfo, installation(env, auth))
    if (request.method !== 'POST') return yield* new HttpError(405, 'Use GET or POST.')
    const { action } = yield* Fx.wait(readJsonObject(request, 256))
    if (action !== 'check') return yield* new HttpError(400, 'Choose Check for updates.')
    // No install details, authentication, incoming headers or cookies accompany this request.
    const releaseResult = yield* Effect.result(
      Effect.gen(function* () {
        const response: unknown = yield* Fx.attempt(() =>
          fetch('https://api.github.com/repos/' + project + '/releases/latest', {
            headers: { 'User-Agent': 'execution-managment-update', Accept: 'application/vnd.github+json' },
            redirect: 'error',
            signal: AbortSignal.timeout(8000),
          }),
        )
        if (!(response instanceof Response))
          return yield* Effect.fail(Fx.failure(Error('Invalid release response.')))
        if (!response.ok) {
          yield* Fx.attempt(() => response.body?.cancel() ?? Promise.resolve())
          return yield* Effect.fail(Fx.failure(Error()))
        }
        const text = new TextDecoder().decode(
          yield* Fx.attempt(() => readBoundedStream(response.body, 256000)),
        )
        const release = yield* Schema.decodeUnknownEffect(Release)(yield* Fx.validate(JSON.parse, text)).pipe(
          Effect.mapError(Fx.failure),
        )
        if (!stableVersion(release.tag_name)) return yield* Effect.fail(Fx.failure(Error()))
        return yield* reply(Contracts.UpdateInfo, {
          latest: release.tag_name,
          ...installation(env, auth),
        })
      }),
    )
    if (Result.isSuccess(releaseResult)) return releaseResult.success

    return yield* new HttpError(
      502,
      'Could not verify the latest stable release. Check GitHub directly or retry later.',
    )
  })
}
