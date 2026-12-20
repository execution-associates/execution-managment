import { Effect, Result } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { ApiError, http, request, sendResponse } from './client'
import { Ok, UploadStatus } from './contracts'

export type UploadProgress = { name: string; size: number; sent: number; message: string }
const endpoint = 'files/uploads'

// Fetch has no upload progress events. Override only the transport for a part;
// HttpClient still owns interruption, session expiry and response validation.
const withProgress =
  (progress: (sent: number) => void): typeof fetch =>
  async (url, init) => {
    if (init?.signal?.aborted || !(init?.body instanceof Blob)) throw new Error('Upload cancelled.')
    const { promise, resolve, reject } = Promise.withResolvers<Response>()
    const xhr = new XMLHttpRequest()
    const abort = () => xhr.abort()
    xhr.open('PUT', String(url))
    new Headers(init.headers).forEach((value, name) => xhr.setRequestHeader(name, value))
    xhr.upload.onprogress = (e) => progress(e.loaded)
    xhr.onload = () => resolve(new Response(xhr.responseText || null, { status: xhr.status }))
    xhr.onabort = () => reject(new Error('Upload cancelled.'))
    xhr.onerror = xhr.ontimeout = () => reject(new Error('Connection lost.'))
    xhr.timeout = 14 * 60000
    xhr.onloadend = () => init.signal?.removeEventListener('abort', abort)
    init.signal?.addEventListener('abort', abort, { once: true })
    xhr.send(init.body)
    return promise
  }

// Persist only an opaque fingerprint and server session ID. Re-selecting the same
// file after a reload lets the server supply the next confirmed byte offset.
async function resumeKey(file: File, owner: string, shared: boolean, folder: string) {
  const sample = new Blob([
    JSON.stringify([owner, shared, folder, file.name, file.type, file.size, file.lastModified]),
    file.slice(0, 65536),
    file.slice(-65536),
  ])
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', await sample.arrayBuffer()))
  return 'crm.upload.' + Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('')
}

export const uploadLarge = Effect.fn('uploadLarge')(function* (
  file: File,
  owner: string,
  shared: boolean,
  folder: string,
  signal: AbortSignal,
  report: (value: UploadProgress) => void,
) {
  const key = yield* Effect.tryPromise({
    try: () => resumeKey(file, owner, shared, folder),
    catch: () => new ApiError({ message: 'Could not prepare this file for upload.', status: 0 }),
  })
  const update = (sent: number, message: string) =>
    report({ name: file.name, size: file.size, sent, message })
  update(0, 'Checking upload')
  let state: typeof UploadStatus.Type | undefined
  let saved: string | null = null
  try {
    saved = localStorage.getItem(key)
  } catch {}
  if (saved && /^[a-f0-9-]{36}$/.test(saved)) {
    const previous = yield* Effect.result(http.get(UploadStatus, endpoint + '/' + saved))
    if (Result.isFailure(previous)) {
      if (previous.failure._tag !== 'ApiError' || previous.failure.status !== 404)
        return yield* previous.failure
    } else {
      state = previous.success
      if (state.size !== file.size || state.shared !== shared)
        return yield* new ApiError({ message: 'Upload details changed.', status: 409 })
    }
  }
  if (!state) {
    state = yield* http.post(UploadStatus, endpoint, {
      name: file.name,
      size: file.size,
      type: file.type,
      shared,
    })
    try {
      localStorage.setItem(key, state.id)
    } catch {}
  }
  const path = endpoint + '/' + state.id
  let retries = 0
  while (!state.complete) {
    if (signal.aborted) {
      yield* http.delete(Ok, path)
      try {
        localStorage.removeItem(key)
      } catch {}
      return yield* new ApiError({ message: 'Upload cancelled.', status: 0 })
    }
    const offset = Math.min(file.size, (state.nextPart - 1) * state.partSize)
    const label = offset === file.size ? 'Finishing' : offset ? 'Resuming' : 'Uploading'
    update(offset, label)
    const current: typeof UploadStatus.Type = state
    const result = yield* Effect.result(
      Effect.gen(function* () {
        const confirmed = retries ? yield* http.get(UploadStatus, path, signal) : current
        if (confirmed.complete) return confirmed
        const start = (confirmed.nextPart - 1) * confirmed.partSize
        if (start >= file.size) return yield* request(UploadStatus, path + '/complete', { method: 'POST' })
        return yield* sendResponse(
          UploadStatus,
          '/api/' + path + '/' + confirmed.nextPart,
          { method: 'PUT', body: file.slice(start, start + confirmed.partSize), signal },
          'Part upload failed.',
        ).pipe(
          Effect.provideService(
            FetchHttpClient.Fetch,
            withProgress((n) => update(start + n, 'Uploading')),
          ),
        )
      }),
    )
    if (Result.isSuccess(result)) {
      state = result.success
      retries = 0
      continue
    }
    if (signal.aborted) continue
    const error = result.failure
    if (
      error._tag !== 'ApiError' ||
      (error.status > 0 && error.status < 500 && ![408, 409, 429].includes(error.status))
    )
      return yield* error
    if (++retries > 5)
      return yield* new ApiError({
        message: 'Upload interrupted. Select the same file in this folder within 24 hours to resume.',
        status: error.status,
      })
    update(offset, 'Reconnecting')
    yield* Effect.sleep(500 * 2 ** retries)
  }
  try {
    localStorage.removeItem(key)
  } catch {}
  return state.id
})
