import { BetterAuth, Database } from '@alchemy.run/better-auth'
import { RuntimeContext } from 'alchemy/RuntimeContext'
import { Effect } from 'effect'
import type { AuthFactory } from './better-auth'
import worker from './cloudflare'
import type { Env } from './platform'

// The stack has already bound both D1 and the redacted secret. No resource
// accessors are needed at request time. The existing CRM migration ledger owns
// the tables on D1 and SQLite, so never register a second schema writer.
const authFactory: AuthFactory = (options, secret, database) =>
  Effect.gen(function* () {
    const service = yield* BetterAuth({ ...options, secret, migrate: false })
    return yield* service.auth
  }).pipe(
    Effect.provideService(Database, { provider: 'sqlite', runtime: Effect.succeed(database) }),
    Effect.provide(RuntimeContext.phantom),
  )

export default {
  ...worker,
  fetch(request: Request, env: Env, context: ExecutionContext) {
    return worker.fetch(request, { ...env, authFactory }, context)
  },
} satisfies ExportedHandler<Env>
