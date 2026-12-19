import { sessionFetch } from './ui'

type State = {
  id: string
  name: string
  size: number
  partSize: number
  nextPart: number
  complete: boolean
  expires: number
  shared: boolean
}
export type UploadProgress = { name: string; size: number; sent: number; message: string }
class Failed extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}
const endpoint = '/api/files/uploads'
async function control(path: string, method: string, body?: unknown): Promise<State> {
  const r = await sessionFetch(endpoint + path, {
    method,
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  })
  const result = (await r.json().catch(() => null)) as State & { error?: string }
  if (!r.ok) throw new Failed(result?.error || 'Could not update upload.', r.status)
  return result
}
function send(path: string, chunk: Blob, progress: (n: number) => void, signal: AbortSignal) {
  return new Promise<State>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const abort = () => xhr.abort()
    xhr.open('PUT', endpoint + path)
    xhr.setRequestHeader('Content-Type', 'application/octet-stream')
    xhr.responseType = 'json'
    xhr.upload.onprogress = (e) => progress(e.loaded)
    xhr.onload = () =>
      xhr.status === 200 && xhr.response
        ? resolve(xhr.response)
        : reject(new Failed(xhr.response?.error || 'Part upload failed.', xhr.status))
    xhr.onabort = () => reject(new Error('Upload cancelled.'))
    xhr.onerror = xhr.ontimeout = () => reject(new Error('Connection lost.'))
    xhr.timeout = 14 * 60000
    xhr.onloadend = () => signal.removeEventListener('abort', abort)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) reject(new Error('Upload cancelled.'))
    else xhr.send(chunk)
  })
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
export async function uploadLarge(
  file: File,
  owner: string,
  shared: boolean,
  folder: string,
  signal: AbortSignal,
  report: (value: UploadProgress) => void,
) {
  const key = await resumeKey(file, owner, shared, folder)
  const update = (sent: number, message: string) =>
    report({ name: file.name, size: file.size, sent, message })
  update(0, 'Checking upload')
  let state: State | undefined
  let saved: string | null = null
  try {
    saved = localStorage.getItem(key)
  } catch {}
  if (saved && /^[a-f0-9-]{36}$/.test(saved)) {
    try {
      state = await control('/' + saved, 'GET')
    } catch (e) {
      if (!(e instanceof Failed && e.status === 404)) throw e
    }
    if (state && (state.size !== file.size || state.shared !== shared)) throw Error('Upload details changed.')
  }
  if (!state) {
    state = await control('', 'POST', { name: file.name, size: file.size, type: file.type, shared })
    try {
      localStorage.setItem(key, state.id)
    } catch {}
  }
  const path = '/' + state.id
  let retries = 0
  while (!state.complete) {
    if (signal.aborted) {
      await control(path, 'DELETE')
      try {
        localStorage.removeItem(key)
      } catch {}
      throw Error('Upload cancelled.')
    }
    const offset = Math.min(file.size, (state.nextPart - 1) * state.partSize)
    const label = offset === file.size ? 'Finishing' : offset ? 'Resuming' : 'Uploading'
    update(offset, label)
    try {
      if (retries) state = await control(path, 'GET')
      if (state.complete) break
      const start: number = (state.nextPart - 1) * state.partSize
      state =
        start >= file.size
          ? await control(path + '/complete', 'POST')
          : await send(
              path + '/' + state.nextPart,
              file.slice(start, start + state.partSize),
              (n) => update(start + n, 'Uploading'),
              signal,
            )
      retries = 0
    } catch (e) {
      if (signal.aborted) continue
      if (e instanceof Failed && e.status > 0 && e.status < 500 && ![408, 409, 429].includes(e.status))
        throw e
      if (++retries > 5)
        throw Error('Upload interrupted. Select the same file in this folder within 24 hours to resume.')
      update(offset, 'Reconnecting')
      await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** retries))
    }
  }
  try {
    localStorage.removeItem(key)
  } catch {}
  return state.id
}
