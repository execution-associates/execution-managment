import { Effect, Option, Schema } from 'effect'
import { FetchHttpClient, HttpBody, HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http'
import { Failure } from './protocol'

/** A request the server refused, could not answer, or answered in an unexpected shape. */
export class ApiError extends Schema.TaggedError<ApiError>()('ApiError', {
  message: Schema.String,
  status: Schema.Number,
}) {}

/** The caller's AbortSignal stopped the request; keeps the DOMException name callers check. */
export class AbortedError extends Schema.TaggedError<AbortedError>()('AbortError', {
  message: Schema.String,
}) {}

export type ClientError = ApiError | AbortedError

export const run = <A, E>(program: Effect.Effect<A, E, HttpClient.HttpClient>): Promise<A> =>
  Effect.runPromise(Effect.provide(program, FetchHttpClient.layer))

const abortEffect = (signal: AbortSignal): Effect.Effect<never, AbortedError> =>
  Effect.callback<never, AbortedError>((resume) => {
    const stop = () => resume(Effect.fail(new AbortedError({ message: 'The request was cancelled.' })))
    if (signal.aborted) {
      stop()
      return
    }
    signal.addEventListener('abort', stop, { once: true })
    return Effect.sync(() => signal.removeEventListener('abort', stop))
  })

const withAbort = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  signal?: AbortSignal,
): Effect.Effect<A, E | AbortedError, R> => (signal ? Effect.raceFirst(effect, abortEffect(signal)) : effect)

const failure = (cause: unknown): ApiError => {
  const message = cause instanceof Error && cause.message ? cause.message : 'Could not reach the server.'
  return new ApiError({ message, status: 0 })
}

type Method = 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'GET'
type BinaryRequest = Pick<RequestInit, 'signal' | 'headers' | 'keepalive'> & {
  method?: Method
  body?: FormData | Blob
}

const expireSession = (status: number, path: string, session: boolean) => {
  if (session && status === 401 && path !== '/api/login') {
    window.dispatchEvent(new Event('workspace-session-expired'))
  }
}

/** Raw response for binary downloads and uploads, with session-expiry signaling. */
const sessionResponse = (
  path: string,
  init: BinaryRequest,
): Effect.Effect<Response, ClientError, HttpClient.HttpClient> => {
  const program = Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    let request = HttpClientRequest.make(init.method ?? 'GET')(path)
    if (init.headers) {
      for (const [key, value] of new Headers(init.headers)) {
        request = HttpClientRequest.setHeader(request, key, value)
      }
    }
    if (init.body instanceof Blob)
      request = HttpClientRequest.setBody(
        request,
        HttpBody.raw(init.body, { contentType: 'application/octet-stream' }),
      )
    else if (init.body) request = HttpClientRequest.bodyFormData(request, init.body)
    const response = yield* client.execute(request).pipe(Effect.mapError(failure))
    expireSession(response.status, path, true)
    const web = Option.getOrUndefined(HttpClientResponse.toWeb(response))
    if (!web)
      return yield* new ApiError({ message: 'The response could not be read.', status: response.status })
    return web
  })
  const timed = withAbort(program, init.signal ?? undefined)
  return init.keepalive === true
    ? Effect.provideService(timed, FetchHttpClient.RequestInit, { keepalive: true })
    : timed
}

/** Validates and serializes a request body against its shared schema. */
export const encodeBody = <S extends Schema.Constraint>(schema: S, value: S['Type']) =>
  Schema.encodeEffect(schema)(value).pipe(
    Effect.mapError(() => new ApiError({ message: 'The form could not be validated.', status: 0 })),
  )

const serverError = (text: string): string | undefined => {
  if (!text) return undefined
  try {
    const parsed = Schema.decodeUnknownOption(Failure)(JSON.parse(text))
    if (Option.isSome(parsed)) return parsed.value.error
  } catch {
    // A non-JSON failure body has no server message.
  }
  return undefined
}

const errorMessage = (status: number, text: string): string =>
  serverError(text) ?? 'Request failed (' + status + ')'

const parseJsonText = (text: string): { ok: true; value: unknown } | { ok: false } => {
  if (!text.trim()) return { ok: true, value: {} }
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false }
  }
}

/** Fails a non-2xx response with the server's error message, or returns the response. */
const requireOk = (
  response: Response,
  fallback = 'The request could not be completed.',
): Effect.Effect<Response, ApiError> =>
  Effect.gen(function* () {
    if (response.ok) return response
    const text = yield* Effect.tryPromise({
      try: () => response.text(),
      catch: () => new Error('body unavailable'),
    }).pipe(Effect.orElseSucceed(() => ''))
    return yield* new ApiError({
      message: serverError(text) ?? fallback,
      status: response.status,
    })
  })

/** Reads a JSON response through its schema, turning a mismatch into an ApiError. */
const decodeJson = <S extends Schema.Decoder<unknown>>(
  schema: S,
  response: Response,
): Effect.Effect<S['Type'], ApiError> =>
  Effect.gen(function* () {
    const text = yield* Effect.tryPromise({
      try: () => response.text(),
      catch: (cause) =>
        new ApiError({
          message:
            cause instanceof Error && cause.message ? cause.message : 'The response could not be read.',
          status: response.status,
        }),
    })
    const parsed = parseJsonText(text)
    if (!parsed.ok)
      return yield* new ApiError({
        message: 'The server returned an unreadable response.',
        status: response.status,
      })
    return yield* Schema.decodeUnknownEffect(schema)(parsed.value).pipe(
      Effect.mapError(
        () =>
          new ApiError({
            message: 'The server returned an unexpected response.',
            status: response.status,
          }),
      ),
    )
  })

/** Binary fetch that also turns an HTTP refusal into a typed error. */
export const binaryResponse = (
  path: string,
  init: BinaryRequest,
  fallback?: string,
): Effect.Effect<Response, ClientError, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const response = yield* sessionResponse(path, init)
    return yield* requireOk(response, fallback)
  })

/** Sends a non-JSON body (form, upload) and decodes the JSON response through its schema. */
export const sendResponse = <S extends Schema.Decoder<unknown>>(
  schema: S,
  path: string,
  init: BinaryRequest,
  fallback?: string,
): Effect.Effect<S['Type'], ClientError, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const response = yield* binaryResponse(path, init, fallback)
    return yield* decodeJson(schema, response)
  })

interface RequestOptions {
  method?: Method
  body?: unknown
  signal?: AbortSignal
  keepalive?: boolean
  session?: boolean
}

/**
 * The one way screens call the app's JSON API: same-origin `/api/<url>` over the
 * Effect HttpClient, checking success through `schema` and failures through Failure.
 */
export const request = <S extends Schema.Decoder<unknown>>(
  schema: S,
  url: string,
  options: RequestOptions = {},
): Effect.Effect<S['Type'], ClientError, HttpClient.HttpClient> => {
  const path = '/api/' + url
  const method = options.method ?? (options.body === undefined ? 'GET' : 'POST')
  const program = Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    let req = HttpClientRequest.make(method)(path)
    if (options.body !== undefined)
      req = yield* HttpClientRequest.bodyJson(req, options.body).pipe(Effect.mapError(failure))
    const response = yield* client.execute(req).pipe(Effect.mapError(failure))
    expireSession(response.status, path, options.session ?? true)
    const text = yield* response.text.pipe(Effect.mapError(failure))
    if (response.status < 200 || response.status >= 300) {
      return yield* new ApiError({
        message: errorMessage(response.status, text),
        status: response.status,
      })
    }
    const parsed = parseJsonText(text)
    if (!parsed.ok)
      return yield* new ApiError({
        message: 'The server returned an unreadable response.',
        status: response.status,
      })
    return yield* Schema.decodeUnknownEffect(schema)(parsed.value).pipe(
      Effect.mapError(
        () =>
          new ApiError({
            message: 'The server returned an unexpected response.',
            status: response.status,
          }),
      ),
    )
  })
  const timed = withAbort(program, options.signal)
  return options.keepalive === true
    ? Effect.provideService(timed, FetchHttpClient.RequestInit, { keepalive: true })
    : timed
}

export const http = {
  get: <S extends Schema.Decoder<unknown>>(schema: S, url: string, signal?: AbortSignal) =>
    request(schema, url, { method: 'GET', signal }),
  post: <S extends Schema.Decoder<unknown>>(schema: S, url: string, body?: unknown, signal?: AbortSignal) =>
    request(schema, url, { method: 'POST', body: body ?? {}, signal }),
  put: <S extends Schema.Decoder<unknown>>(schema: S, url: string, body: unknown, signal?: AbortSignal) =>
    request(schema, url, { method: 'PUT', body, signal }),
  delete: <S extends Schema.Decoder<unknown>>(schema: S, url: string, signal?: AbortSignal) =>
    request(schema, url, { method: 'DELETE', signal }),
}
