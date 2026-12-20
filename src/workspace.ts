import { Effect } from 'effect'
import { Snapshot, type Workspace } from './model'
import { Empty, MailCount, Ok } from './contracts'
import { encodeBody, http, request } from './client'
import { AuthProviders, ContactPage, DealPage, Login, WorkspaceUpdate } from './protocol'

export type LoginInput = typeof Login.Type

export const login = (input: LoginInput) =>
  Effect.gen(function* () {
    const body = yield* encodeBody(Login, input)
    return yield* request(Snapshot, 'login', { method: 'POST', body })
  })

export const loadAuthProviders = (signal: AbortSignal) =>
  request(AuthProviders, 'auth/providers', { signal, session: false })

export const loginWithCloudflare = () =>
  request(Snapshot, 'auth/cloudflare', { method: 'POST', body: {}, session: false })

export const loadWorkspace = () => http.get(Snapshot, 'workspace')

export const saveWorkspace = (revision: number, workspace: Workspace) =>
  Effect.gen(function* () {
    const body = yield* encodeBody(WorkspaceUpdate, { revision, workspace })
    return yield* http.put(Snapshot, 'workspace', body)
  })

export const logout = () => http.post(Empty, 'logout', {})

export const changePassword = (currentPassword: unknown, newPassword: unknown) =>
  request(Ok, 'password', {
    method: 'POST',
    body: { currentPassword, newPassword },
  })

export const loadMailCount = () => http.get(MailCount, 'mail/count')

export const searchContacts = (query: string, signal?: AbortSignal) =>
  http.get(ContactPage, 'contacts?limit=30&q=' + encodeURIComponent(query), signal)

export const searchDeals = (query: string, signal?: AbortSignal) =>
  http.get(DealPage, 'deals?limit=30&q=' + encodeURIComponent(query), signal)
