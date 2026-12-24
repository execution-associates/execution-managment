import { urlSafe } from './gmail'
import { HttpError, isObject, readBoundedStream } from './http'
import type { Env } from './platform'

export type MailSyncEnv = Env & {
  MAIL_GOOGLE_CLIENT_ID?: string
  MAIL_GOOGLE_CLIENT_SECRET?: string
  MAIL_MICROSOFT_CLIENT_ID?: string
  MAIL_MICROSOFT_CLIENT_SECRET?: string
}
export type SyncProvider = 'google' | 'microsoft'
export const syncProviders = ['google', 'microsoft'] as const
export const providerNames = { google: 'Gmail', microsoft: 'Outlook' } as const
export const syncCallback = '/api/mail-sync/callback'
/** Larger originals stay with the provider, which keeps a Worker inside its memory limit. */
export const maxSyncBytes = 10 * 1024 * 1024

export type Grant = { access: string; refresh: string; expires: number; client: string }
export type Flags = { read: boolean; star: boolean }
export type RemoteMessage = Flags & { raw: ArrayBuffer; sent: boolean; date: string }

/** retry: temporary. reconnect: the member must authorize again. gone and large: skip this message. expired: start over from a full listing. */
export class SyncError extends Error {
  constructor(
    readonly kind: 'retry' | 'reconnect' | 'gone' | 'large' | 'expired',
    message: string,
    readonly wait = 0,
    /** The account, not one message, is the problem. */
    readonly account = false,
  ) {
    super(message)
  }
}

// Neither scope is used to send. The send endpoints are never called from mail-sync.
const oauth = {
  google: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope: 'https://www.googleapis.com/auth/gmail.modify',
    required: 'https://www.googleapis.com/auth/gmail.modify',
    extra: { access_type: 'offline', prompt: 'select_account consent' },
  },
  microsoft: {
    authorize: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scope: 'offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.ReadWrite',
    required: 'mail.readwrite',
    extra: { prompt: 'select_account', response_mode: 'query' },
  },
} as const

export function client(env: MailSyncEnv, provider: SyncProvider) {
  const [id, secret] =
    provider === 'google'
      ? [env.MAIL_GOOGLE_CLIENT_ID, env.MAIL_GOOGLE_CLIENT_SECRET]
      : [env.MAIL_MICROSOFT_CLIENT_ID, env.MAIL_MICROSOFT_CLIENT_SECRET]
  return id && secret && (env.CREDENTIALS_KEY?.length ?? 0) >= 32 ? { id, secret } : null
}

export async function authorizeUrl(
  env: MailSyncEnv,
  provider: SyncProvider,
  origin: string,
  state: string,
  verifier: string,
) {
  const app = client(env, provider)
  if (!app) throw new HttpError(503, `Ask your administrator to configure ${providerNames[provider]} sync.`)
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return (
    oauth[provider].authorize +
    '?' +
    new URLSearchParams({
      client_id: app.id,
      redirect_uri: origin + syncCallback,
      response_type: 'code',
      scope: oauth[provider].scope,
      state,
      code_challenge: urlSafe(btoa(String.fromCharCode(...new Uint8Array(hash)))),
      code_challenge_method: 'S256',
      ...oauth[provider].extra,
    })
  )
}

async function send(url: string, init: RequestInit) {
  try {
    return await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(15000) })
  } catch {
    throw new SyncError('retry', 'The mail provider did not respond.')
  }
}

async function tokens(
  env: MailSyncEnv,
  provider: SyncProvider,
  fields: Record<string, string>,
  previous = '',
): Promise<Grant> {
  const app = client(env, provider)
  if (!app) throw new SyncError('retry', 'Mail sync is not configured on this server.', 0, true)
  const response = await send(oauth[provider].token, {
    method: 'POST',
    body: new URLSearchParams({ ...fields, client_id: app.id, client_secret: app.secret }),
  })
  const body: unknown = await response.json().catch(() => null)
  if (!response.ok || !isObject(body)) {
    const code = isObject(body) ? body.error : ''
    if (['invalid_grant', 'interaction_required', 'consent_required'].includes(String(code)))
      throw new SyncError('reconnect', 'Authorization ended. Connect this account again.')
    throw new SyncError('retry', 'The provider did not renew access.', 0, true)
  }
  const refresh = typeof body.refresh_token === 'string' && body.refresh_token ? body.refresh_token : previous
  const granted = typeof body.scope === 'string' ? body.scope.toLowerCase().split(/\s+/) : null
  const required = oauth[provider].required
  if (
    typeof body.access_token !== 'string' ||
    !body.access_token ||
    !refresh ||
    typeof body.expires_in !== 'number' ||
    (granted && !granted.some((s) => s === required || s.endsWith('/' + required))) ||
    (!granted && !previous)
  )
    throw new SyncError('reconnect', 'Mail permission is missing. Connect again and allow mail access.')
  return { access: body.access_token, refresh, expires: Date.now() + body.expires_in * 1000, client: app.id }
}

export function exchangeCode(
  env: MailSyncEnv,
  provider: SyncProvider,
  origin: string,
  code: string,
  verifier: string,
) {
  return tokens(env, provider, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: origin + syncCallback,
    code_verifier: verifier,
  })
}

export function renew(env: MailSyncEnv, provider: SyncProvider, grant: Grant) {
  return tokens(env, provider, { grant_type: 'refresh_token', refresh_token: grant.refresh }, grant.refresh)
}

/** Microsoft has no per-app revocation endpoint, so only Google can be revoked from here. */
export async function revoke(provider: SyncProvider, grant: Grant) {
  if (provider !== 'google') return false
  const response = await send('https://oauth2.googleapis.com/revoke', {
    method: 'POST',
    body: new URLSearchParams({ token: grant.refresh }),
  }).catch(() => null)
  return Boolean(response?.ok)
}

const google = 'https://gmail.googleapis.com/gmail/v1/users/me/'
const graph = 'https://graph.microsoft.com/v1.0/me'

/** One authorized API call. Every failure becomes a SyncError. */
async function call(access: string, url: string, body?: { method: 'POST' | 'PATCH'; data: unknown }) {
  const microsoft = url.startsWith(graph)
  if (!microsoft && !url.startsWith(google)) throw new SyncError('expired', 'Unexpected provider address.')
  const response = await send(url, {
    method: body?.method ?? 'GET',
    headers: {
      Authorization: 'Bearer ' + access,
      ...(microsoft ? { Prefer: 'IdType="ImmutableId", odata.maxpagesize=100' } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body.data) } : {}),
  })
  if (response.ok) return response
  const { status } = response
  const detail = await response.text().catch(() => '')
  const wait = Math.min(Number(response.headers.get('Retry-After')) || 0, 3600) * 1000
  if (status === 404) throw new SyncError('gone', 'The message is no longer available.')
  if (status === 410 || /syncState(NotFound|Invalid)|resyncRequired/i.test(detail))
    throw new SyncError('expired', 'The sync position expired.')
  if (status === 401) throw new SyncError('retry', 'The provider asked for fresh access.', 0, true)
  if (status === 429 || (status === 403 && /rateLimit|quota/i.test(detail)))
    throw new SyncError('retry', 'The provider is limiting requests. Sync continues later.', wait, true)
  if (status === 403)
    throw new SyncError(
      'retry',
      'The provider refused access. Ask your administrator to check the API and permissions.',
      0,
      true,
    )
  throw new SyncError('retry', 'The provider returned an error. Sync continues later.', wait)
}

async function data(access: string, url: string): Promise<Record<string, unknown>> {
  const body: unknown = await (await call(access, url)).json().catch(() => null)
  if (!isObject(body)) throw new SyncError('retry', 'The provider returned an unexpected response.')
  return body
}

const objects = (value: unknown) => (Array.isArray(value) ? value.filter(isObject) : [])
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
const text = (value: unknown) => (typeof value === 'string' ? value : '')

export async function mailboxAddress(provider: SyncProvider, access: string) {
  const body = await data(
    access,
    provider === 'google' ? google + 'profile' : graph + '?$select=mail,userPrincipalName',
  )
  const address = provider === 'google' ? body.emailAddress : body.mail || body.userPrincipalName
  if (typeof address !== 'string' || !/^[^\s<>@]{1,64}@[^\s<>@]{1,250}$/.test(address))
    throw new SyncError('retry', 'The provider did not return a mailbox address.')
  return address.toLowerCase()
}

/** A remote message found while listing or following changes. Omitted flags did not change. */
export type Change = { id: string; add: boolean; sort: number } & Partial<Flags>
export type Cursor = {
  /** Gmail: where change history starts, the current page and the listing progress. */
  history?: string
  page?: string
  listing?: boolean
  listed?: number
  /** Outlook: the next or delta link per folder. */
  links?: Partial<Record<Folder, string>>
  /** Folders with further pages waiting. */
  more?: Folder[]
}
type Folder = 'inbox' | 'sentitems'
const folders: Folder[] = ['inbox', 'sentitems']
export const historyLimit = 1000
const pagesPerRun = 4

export interface Discovery {
  changes: Change[]
  cursor: Cursor
  /** False while more pages wait, so flags are not reconciled from a partial view. */
  complete: boolean
  /** The first full listing just finished. */
  listed: boolean
}

export function discover(provider: SyncProvider, access: string, cursor: Cursor, since: number) {
  return provider === 'google' ? googleChanges(access, cursor, since) : graphChanges(access, cursor, since)
}

async function googleChanges(access: string, start: Cursor, since: number): Promise<Discovery> {
  const changes: Change[] = []
  let cursor = { ...start }
  if (!cursor.history) {
    // Record the position before listing so mail that arrives meanwhile is not missed.
    const history = text((await data(access, google + 'profile')).historyId)
    if (!/^\d+$/.test(history)) throw new SyncError('retry', 'Gmail did not return a sync position.')
    cursor = { history, listing: true, listed: 0 }
  }
  for (let page = 0; page < pagesPerRun; page++) {
    const listing = cursor.listing
    const query = new URLSearchParams(
      listing
        ? { q: '{in:inbox in:sent} after:' + Math.floor(since / 1000), maxResults: '250' }
        : { startHistoryId: cursor.history!, maxResults: '250' },
    )
    if (!listing)
      for (const type of ['messageAdded', 'labelAdded', 'labelRemoved']) query.append('historyTypes', type)
    if (cursor.page) query.set('pageToken', cursor.page)
    const body = await data(access, google + (listing ? 'messages?' : 'history?') + query).catch((error) => {
      if (!listing && error instanceof SyncError && error.kind === 'gone')
        throw new SyncError('expired', 'The sync position expired.')
      throw error
    })
    if (listing) {
      let position = cursor.listed ?? 0
      for (const row of objects(body.messages))
        if (text(row.id)) changes.push({ id: text(row.id), add: true, sort: Date.now() - ++position })
      cursor.listed = position
    } else {
      for (const record of objects(body.history)) {
        for (const kind of ['messagesAdded', 'labelsAdded', 'labelsRemoved'] as const)
          for (const entry of objects(record[kind])) {
            const id = isObject(entry.message) ? text(entry.message.id) : ''
            if (!id) continue
            const labels = strings(
              kind === 'messagesAdded' && isObject(entry.message) ? entry.message.labelIds : entry.labelIds,
            )
            const on = kind === 'labelsAdded'
            changes.push({
              id,
              add: kind !== 'labelsRemoved' && labels.some((l) => l === 'INBOX' || l === 'SENT'),
              sort: Date.now(),
              ...(kind !== 'messagesAdded' && labels.includes('UNREAD') ? { read: !on } : {}),
              ...(kind !== 'messagesAdded' && labels.includes('STARRED') ? { star: on } : {}),
            })
          }
      }
    }
    const next = text(body.nextPageToken)
    if (next && !(listing && cursor.listed! >= historyLimit)) {
      cursor.page = next
      continue
    }
    delete cursor.page
    if (listing) return { changes, cursor: { history: cursor.history }, complete: true, listed: true }
    return {
      changes,
      cursor: { history: text(body.historyId) || cursor.history },
      complete: true,
      listed: false,
    }
  }
  return { changes, cursor, complete: false, listed: false }
}

const flagged = (value: unknown) => isObject(value) && value.flagStatus === 'flagged'

async function graphChanges(access: string, start: Cursor, since: number): Promise<Discovery> {
  const changes: Change[] = []
  const links = { ...start.links }
  const first = !start.links || (start.listing ?? false)
  let waiting = start.more?.length ? [...start.more] : [...folders]
  const cursor = (): Cursor => ({ links, more: waiting, ...(first ? { listing: true } : {}) })
  for (let page = 0; page < pagesPerRun && waiting.length; page++) {
    const folder = waiting[0]
    const url =
      links[folder] ??
      `${graph}/mailFolders/${folder}/messages/delta?` +
        new URLSearchParams({
          $select: 'receivedDateTime,isRead,flag,isDraft',
          $filter: 'receivedDateTime ge ' + new Date(since).toISOString().slice(0, 19) + 'Z',
        })
    const body = await data(access, url).catch((error) => {
      if (error instanceof SyncError && error.kind === 'gone')
        throw new SyncError('expired', 'The sync position expired.')
      throw error
    })
    for (const row of objects(body.value)) {
      const id = text(row.id)
      // A removal means deleted or moved. The CRM copy stays either way.
      if (!id || row['@removed'] || row.isDraft === true) continue
      const received = Date.parse(text(row.receivedDateTime))
      changes.push({
        id,
        add: received >= since,
        sort: received || 0,
        ...(typeof row.isRead === 'boolean' ? { read: row.isRead } : {}),
        ...(isObject(row.flag) ? { star: flagged(row.flag) } : {}),
      })
    }
    const next = text(body['@odata.nextLink'])
    const link = next || text(body['@odata.deltaLink'])
    if (!link.startsWith(graph + '/')) throw new SyncError('retry', 'Outlook returned an unexpected link.')
    links[folder] = link
    if (!next) waiting = waiting.slice(1)
  }
  if (waiting.length) return { changes, cursor: cursor(), complete: false, listed: false }
  return { changes, cursor: { links }, complete: true, listed: first }
}

const tooLarge = () => new SyncError('large', 'This message is too large to sync.')
async function bounded(response: Response, limit: number) {
  if (Number(response.headers.get('Content-Length')) > limit) {
    await response.body?.cancel()
    throw tooLarge()
  }
  try {
    return await readBoundedStream(response.body, limit)
  } catch (error) {
    if (error instanceof HttpError) throw tooLarge()
    throw new SyncError('retry', 'The provider closed the connection.')
  }
}

const labelFlags = (labels: string[]) => ({
  read: !labels.includes('UNREAD'),
  star: labels.includes('STARRED'),
})

/** Returns null for mail outside Inbox and Sent, such as drafts, spam and Trash. */
export async function fetchMessage(
  provider: SyncProvider,
  access: string,
  id: string,
): Promise<RemoteMessage | null> {
  const path = encodeURIComponent(id)
  if (provider === 'google') {
    const response = await call(access, google + 'messages/' + path + '?format=raw')
    const bytes = await bounded(response, Math.ceil(maxSyncBytes / 3) * 4 + 65536)
    let body: unknown
    try {
      body = JSON.parse(new TextDecoder().decode(bytes))
    } catch {
      throw new SyncError('retry', 'Gmail returned an unexpected message.')
    }
    if (!isObject(body) || !text(body.raw) || !Number.isFinite(Number(body.internalDate)))
      throw new SyncError('retry', 'Gmail returned an unexpected message.')
    const labels = strings(body.labelIds)
    if (
      labels.some((l) => l === 'DRAFT' || l === 'SPAM' || l === 'TRASH') ||
      !labels.some((l) => l === 'INBOX' || l === 'SENT')
    )
      return null
    const decoded = atob(text(body.raw).replace(/-/g, '+').replace(/_/g, '/'))
    const raw = new Uint8Array(decoded.length)
    for (let i = 0; i < decoded.length; i++) raw[i] = decoded.charCodeAt(i)
    if (raw.byteLength > maxSyncBytes) throw tooLarge()
    return {
      raw: raw.buffer,
      sent: labels.includes('SENT') && !labels.includes('INBOX'),
      date: new Date(Number(body.internalDate)).toISOString(),
      ...labelFlags(labels),
    }
  }
  const base = graph + '/messages/' + path
  const [meta, sentFolder] = await Promise.all([
    data(access, base + '?$select=receivedDateTime,isRead,flag,isDraft,parentFolderId'),
    data(access, graph + '/mailFolders/sentitems?$select=id'),
  ])
  const date = Date.parse(text(meta.receivedDateTime))
  if (meta.isDraft === true) return null
  if (!Number.isFinite(date)) throw new SyncError('retry', 'Outlook returned an unexpected message.')
  return {
    raw: await bounded(await call(access, base + '/$value'), maxSyncBytes),
    sent: Boolean(text(sentFolder.id)) && meta.parentFolderId === sentFolder.id,
    date: new Date(date).toISOString(),
    read: meta.isRead === true,
    star: flagged(meta.flag),
  }
}

export async function fetchFlags(provider: SyncProvider, access: string, id: string): Promise<Flags> {
  const path = 'messages/' + encodeURIComponent(id)
  if (provider === 'google')
    return labelFlags(strings((await data(access, google + path + '?format=minimal')).labelIds))
  const body = await data(access, graph + '/' + path + '?$select=isRead,flag')
  return { read: body.isRead === true, star: flagged(body.flag) }
}

/** Changes only the read state or star. */
export async function pushFlags(provider: SyncProvider, access: string, id: string, flags: Partial<Flags>) {
  const path = 'messages/' + encodeURIComponent(id)
  let response: Response
  if (provider === 'google') {
    const addLabelIds = [
      ...(flags.read === false ? ['UNREAD'] : []),
      ...(flags.star === true ? ['STARRED'] : []),
    ]
    const removeLabelIds = [
      ...(flags.read === true ? ['UNREAD'] : []),
      ...(flags.star === false ? ['STARRED'] : []),
    ]
    response = await call(access, google + path + '/modify', {
      method: 'POST',
      data: { addLabelIds, removeLabelIds },
    })
  } else
    response = await call(access, graph + '/' + path, {
      method: 'PATCH',
      data: {
        ...(flags.read === undefined ? {} : { isRead: flags.read }),
        ...(flags.star === undefined ? {} : { flag: { flagStatus: flags.star ? 'flagged' : 'notFlagged' } }),
      },
    })
  await response.body?.cancel()
}
