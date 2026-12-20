import { Context, Effect, Schema } from 'effect'
import { ProviderError } from './providers'
import { HttpError, readJsonObject } from './http'
import type { AuthContext, Env } from './platform'

// Deliberately separate: public requests have bindings but can never resolve a member.
export class Bindings extends Context.Service<Bindings, Env>()('crm/Bindings') {}
export class Session extends Context.Service<Session, AuthContext>()('crm/Session') {}

export class DatabaseError extends Schema.TaggedError<DatabaseError>()('DatabaseError', {
  cause: Schema.Defect(),
}) {}
export class InfrastructureError extends Schema.TaggedError<InfrastructureError>()('InfrastructureError', {
  cause: Schema.Defect(),
}) {}
export class ImportError extends Schema.TaggedError<ImportError>()('ImportError', {
  message: Schema.String,
  status: Schema.Int,
  retryAfter: Schema.optional(Schema.Number),
}) {
  constructor(message: string, status: number, retryAfter?: number) {
    super({ message, status, retryAfter })
  }
}

export type RequestError = HttpError | InfrastructureError | DatabaseError | ProviderError | ImportError

export const failure = (cause: unknown) =>
  cause instanceof HttpError ||
  cause instanceof InfrastructureError ||
  cause instanceof DatabaseError ||
  cause instanceof ProviderError ||
  cause instanceof ImportError
    ? cause
    : new InfrastructureError({ cause })

/** Capture both statement preparation and execution failures, on D1 or SQLite. */
export const query = <A>(statement: () => PromiseLike<A>): Effect.Effect<A, DatabaseError> =>
  Effect.tryPromise({ try: statement, catch: (cause) => new DatabaseError({ cause }) })

/** Adapt a single host operation. Never serialize a driver/provider error to a client. */
export const attempt = <A>(operation: () => PromiseLike<A>) =>
  Effect.tryPromise({ try: operation, catch: failure })
export const guard = <A>(operation: () => A) => Effect.try({ try: operation, catch: failure })

/** Lift a synchronous parser or policy at its call site, preserving its input and output types. */
export const validate = <Args extends unknown[], A>(parse: (...args: Args) => A, ...args: Args) =>
  guard(() => parse(...args))

export const wait = <A>(value: PromiseLike<A> | A) => attempt(() => Promise.resolve(value))

export const body = <A>(
  schema: Schema.Decoder<A>,
  request: Request,
  maxBytes?: number,
  onExcessProperty: 'ignore' | 'error' = 'error',
) =>
  attempt(() => readJsonObject(request, maxBytes)).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(schema, { onExcessProperty })),
    Effect.catchTag('SchemaError', () => Effect.fail(new HttpError(400, 'Invalid request fields.'))),
  )

/** The host and provider callbacks expect rejected promises carrying the original error. */
export const run = <A, E>(program: Effect.Effect<A, E>) =>
  Effect.runPromise(
    Effect.mapError(program, (error) => (error instanceof InfrastructureError ? error.cause : error)),
  )
