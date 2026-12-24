import type { Member } from '../src/model'
import { decryptCredential, encryptCredential } from './credentials'
import { digest, HttpError, json, newToken, readJsonObject } from './http'
import { canAccess, readWorkspace, type AuthContext } from './platform'
import {
  authorizeUrl,
  client,
  discover,
  exchangeCode,
  fetchFlags,
  fetchMessage,
  mailboxAddress,
  providerNames,
  pushFlags,
  renew,
  revoke,
  syncCallback,
  SyncError,
  syncProviders,
  type Cursor,
  type Grant,
  type MailSyncEnv,
  type SyncProvider,
} from './mail-sync-providers'
import {
  agreed,
  pendingPushes,
  pullFlags,
  saveDiscovery,
  storeMessage,
  type Account,
  type Run,
} from './mail-sync-store'

export type { MailSyncEnv } from './mail-sync-providers'

const minute = 60_000
const accountsPerTick = 2
const messagesPerRun = 12
const flagsPerRun = 12
const maxAttempts = 8
const leaseMs = 3 * minute
const runMs = 40_000
const idleMs = 5 * minute
/** Lets a copy arriving through normal mail routing land first, so it is recognized. */
const settleMs = minute
const historyDays = [7, 30, 90]

const email = (member: Member) => member.email.trim().toLowerCase()
const isProvider = (value: unknown): value is SyncProvider => syncProviders.some((p) => p === value)
const accountName = (id: string) => 'mail-sync:' + id

function publicOrigin(env: MailSyncEnv, origin: string) {
  return origin.startsWith('https://') && env.PUBLIC_URL?.replace(/\/$/, '') === origin
}

function missingTable(error: unknown) {
  return error instanceof Error && /no such table/i.test(error.message)
}

async function openGrant(
  env: MailSyncEnv,
  account: Pick<Account, 'id' | 'iv' | 'ciphertext'>,
): Promise<Grant> {
  return JSON.parse(
    await decryptCredential(env, {
      name: accountName(account.id),
      iv: account.iv,
      ciphertext: account.ciphertext,
    }),
  )
}

async function access(run: Run, force = false) {
  const { env, account, lease } = run
  let grant: Grant
  try {
    grant = await openGrant(env, account)
  } catch {
    throw new SyncError('reconnect', 'The saved authorization cannot be read. Connect this account again.')
  }
  if (grant.client !== client(env, account.provider)?.id)
    throw new SyncError('reconnect', 'The server uses a different app now. Connect this account again.')
  if (!force && grant.expires > Date.now() + 2 * minute) return grant.access
  const next = await renew(env, account.provider, grant)
  const sealed = await encryptCredential(env, accountName(account.id), JSON.stringify(next))
  const saved = await env.DB.prepare(
    'UPDATE mail_sync_accounts SET iv=?,ciphertext=? WHERE id=? AND lease=? AND ciphertext IS NOT NULL',
  )
    .bind(sealed.iv, sealed.ciphertext, account.id, lease)
    .run()
  if (!saved.meta.changes) throw new SyncError('retry', 'Sync stopped.', 0, true)
  Object.assign(account, sealed)
  return next.access
}

const finishMessage = (run: Run, id: string, sql: string, ...values: (string | number)[]) =>
  run.env.DB.prepare(sql + ' WHERE account_id=? AND remote_id=?')
    .bind(...values, run.account.id, id)
    .run()

async function reconcile(run: Run, token: string, deadline: number) {
  await pullFlags(run)
  for (const push of await pendingPushes(run, flagsPerRun)) {
    if (Date.now() > deadline) return
    try {
      await pushFlags(run.account.provider, token, push.remote_id, {
        ...(push.read_changed ? { read: Boolean(push.is_read) } : {}),
        ...(push.star_changed ? { star: Boolean(push.star) } : {}),
      })
    } catch (error) {
      if (!(error instanceof SyncError) || error.kind !== 'gone') throw error
    }
    await agreed(run, push)
  }
}

async function recheck(run: Run, token: string, deadline: number) {
  const { results } = await run.env.DB.prepare(
    "SELECT remote_id FROM mail_sync_messages WHERE account_id=? AND state='recheck' ORDER BY sort DESC LIMIT ?",
  )
    .bind(run.account.id, messagesPerRun)
    .all<{ remote_id: string }>()
  for (const { remote_id: id } of results) {
    if (Date.now() > deadline) return
    try {
      const flags = await fetchFlags(run.account.provider, token, id)
      await finishMessage(
        run,
        id,
        "UPDATE mail_sync_messages SET state='done',remote_read=?,remote_star=?",
        +flags.read,
        +flags.star,
      )
    } catch (error) {
      if (!(error instanceof SyncError) || error.kind !== 'gone') throw error
      await finishMessage(run, id, "UPDATE mail_sync_messages SET state='done'")
    }
  }
}

/** Imports the newest waiting messages. Returns false when storage is full. */
async function importWaiting(run: Run, token: string, deadline: number) {
  const { env, account } = run
  const { results } = await env.DB.prepare(
    "SELECT remote_id,attempts FROM mail_sync_messages WHERE account_id=? AND state='pending' ORDER BY attempts,sort DESC LIMIT ?",
  )
    .bind(account.id, messagesPerRun)
    .all<{ remote_id: string; attempts: number }>()
  let failures = 0
  for (const { remote_id: id, attempts } of results) {
    if (Date.now() > deadline) break
    if (attempts >= maxAttempts) {
      await finishMessage(run, id, "UPDATE mail_sync_messages SET state='skipped'")
      continue
    }
    // Counted first, so a message that ends the Worker cannot block the queue forever.
    await finishMessage(run, id, 'UPDATE mail_sync_messages SET attempts=?', attempts + 1)
    const uncount = () => finishMessage(run, id, 'UPDATE mail_sync_messages SET attempts=?', attempts)
    try {
      const remote = await fetchMessage(account.provider, token, id)
      if (!remote) {
        // Not in Inbox or Sent. Forget it, so a later move to Inbox is picked up.
        await env.DB.prepare(
          "DELETE FROM mail_sync_messages WHERE account_id=? AND remote_id=? AND state='pending'",
        )
          .bind(account.id, id)
          .run()
        continue
      }
      if (Date.now() - Date.parse(remote.date) < settleMs) {
        await uncount()
        continue
      }
      const outcome = await storeMessage(run, id, remote)
      if (outcome === 'full') {
        await uncount()
        return false
      }
      if (outcome === 'stopped') throw new SyncError('retry', 'Sync stopped.', 0, true)
    } catch (error) {
      if (!(error instanceof SyncError)) throw error
      if (error.kind === 'gone' || error.kind === 'large')
        await finishMessage(run, id, "UPDATE mail_sync_messages SET state='skipped'")
      else if (error.kind === 'retry' && !error.account && ++failures < 3) continue
      else {
        if (error.account || error.kind === 'reconnect') await uncount()
        throw error
      }
    }
  }
  return true
}

async function pass(run: Run) {
  const { env, account } = run
  const deadline = Date.now() + runMs
  let token = await access(run)
  const cursor: Cursor = JSON.parse(account.cursor)
  const relisting = account.provider === 'google' && (!cursor.history || Boolean(cursor.listing))
  const find = () => discover(account.provider, token, cursor, account.since)
  const found = await find().catch(async (error) => {
    if (!(error instanceof SyncError)) throw error
    if (error.kind === 'expired') {
      // Receipts stay, so listing again finds gaps without importing anything twice.
      await env.DB.prepare("UPDATE mail_sync_accounts SET cursor='{}' WHERE id=? AND lease=?")
        .bind(account.id, run.lease)
        .run()
      throw new SyncError('expired', 'The provider reset the sync position. Checking again shortly.')
    }
    if (!error.account || error.wait) throw error
    token = await access(run, true)
    return find()
  })
  await saveDiscovery(run, found, relisting)
  // A partial page can show an older state than the provider has now. Wait for the rest.
  if (found.complete) await reconcile(run, token, deadline)
  await recheck(run, token, deadline)
  const room = await importWaiting(run, token, deadline)
  const waiting = await env.DB.prepare(
    "SELECT 1 FROM mail_sync_messages WHERE account_id=? AND state IN ('pending','recheck') LIMIT 1",
  )
    .bind(account.id)
    .first()
  return { room, busy: Boolean(waiting) || !found.complete }
}

const columns = 'id,member_id,member_email,provider,address,iv,ciphertext,since,cursor,failures'

/** Runs one bounded pass. Returns false when another run already holds the account. */
async function syncAccount(env: MailSyncEnv, id: string, member: Member) {
  const lease = newToken()
  const now = Date.now()
  const account = await env.DB.prepare(
    `UPDATE mail_sync_accounts SET lease=?,locked_until=? WHERE id=? AND member_id=? AND member_email=?
     AND ciphertext IS NOT NULL AND status='active' AND locked_until<=? RETURNING ${columns}`,
  )
    .bind(lease, now + leaseMs, id, member.id, email(member), now)
    .first<Account>()
  if (!account) return false
  let status = 'active'
  let error: string | null = null
  let failures = 0
  let next = idleMs
  let ok = true
  try {
    const { room, busy } = await pass({ env, account, member, lease })
    if (!room) {
      error = 'Your storage is full. New mail syncs again after you free up space.'
      next = 60 * minute
    } else if (busy) next = minute - 5000
  } catch (e) {
    ok = false
    failures = account.failures + 1
    next = Math.min(idleMs * 2 ** Math.min(failures - 1, 6), 360 * minute)
    if (e instanceof SyncError) {
      error = e.message
      if (e.wait) next = Math.max(next, e.wait)
      if (e.kind === 'expired' && failures <= 3) next = minute
      if (e.kind === 'reconnect') status = 'reconnect'
    } else {
      // Never log addresses, message content or tokens.
      console.error('Mail sync failed.', e instanceof Error ? e.name : 'Unknown error')
      error = 'Sync could not finish. It will try again.'
    }
  }
  await env.DB.prepare(
    `UPDATE mail_sync_accounts SET lease=NULL,locked_until=0,status=?,error=?,failures=?,next_sync=?,
     last_sync=CASE WHEN ? THEN ? ELSE last_sync END WHERE id=? AND lease=?`,
  )
    .bind(status, error, failures, Date.now() + next, +ok, Date.now(), account.id, lease)
    .run()
  return true
}

/** Local disconnect always wins. Synced copies and receipts stay in the member's mailbox. */
async function disconnect(env: MailSyncEnv, id: string) {
  const [row, others] = await Promise.all([
    env.DB.prepare(`SELECT ${columns} FROM mail_sync_accounts WHERE id=? AND ciphertext IS NOT NULL`)
      .bind(id)
      .first<Account>(),
    // Google revokes the app for the whole Google account, including another member's grant.
    env.DB.prepare(
      `SELECT 1 FROM mail_sync_accounts AS other JOIN mail_sync_accounts AS mine ON mine.id=?
       AND other.provider=mine.provider AND other.address=mine.address
       WHERE other.id!=mine.id AND other.ciphertext IS NOT NULL LIMIT 1`,
    )
      .bind(id)
      .first(),
  ])
  await env.DB.prepare(
    `UPDATE mail_sync_accounts SET iv=NULL,ciphertext=NULL,status='disconnected',error=NULL,lease=NULL,locked_until=0
     WHERE id=?`,
  )
    .bind(id)
    .run()
  if (!row || others) return false
  try {
    return await revoke(row.provider, await openGrant(env, row))
  } catch {
    return false
  }
}

/** Scheduled entry point. Never throws, so it cannot hold up the other scheduled jobs. */
export async function syncMailAccounts(env: MailSyncEnv) {
  try {
    const { results: connected } = await env.DB.prepare(
      'SELECT id,member_id,member_email,provider,status,next_sync,locked_until FROM mail_sync_accounts WHERE ciphertext IS NOT NULL ORDER BY next_sync',
    ).all<
      Pick<Account, 'id' | 'member_id' | 'member_email' | 'provider'> & {
        status: string
        next_sync: number
        locked_until: number
      }
    >()
    const now = Date.now()
    await env.DB.prepare('DELETE FROM mail_sync_requests WHERE expires<=?').bind(now).run()
    if (!connected.length) return
    const members = (await readWorkspace(env))?.workspace.members
    if (!members) return
    let started = 0
    for (const account of connected) {
      const member = members.find((m) => m.id === account.member_id)
      if (!member || email(member) !== account.member_email || !canAccess(member, 'Inbox')) {
        await disconnect(env, account.id)
        continue
      }
      if (
        started >= accountsPerTick ||
        account.status !== 'active' ||
        account.next_sync > now ||
        account.locked_until > now ||
        !client(env, account.provider)
      )
        continue
      started++
      await syncAccount(env, account.id, member)
    }
  } catch (error) {
    // Before migration 0049 the feature is simply off.
    if (!missingTable(error))
      console.error('Mail sync schedule failed.', error instanceof Error ? error.name : 'Unknown error')
  }
}

const cookie = (value: string, ttl: number) =>
  `em_mail_sync=${value}; HttpOnly; Secure; SameSite=Lax; Path=${syncCallback}; Max-Age=${ttl}`

async function connect(
  env: MailSyncEnv,
  auth: AuthContext,
  origin: string,
  provider: SyncProvider,
  days: number,
) {
  if (!publicOrigin(env, origin))
    throw new HttpError(503, 'Open the CRM at its HTTPS PUBLIC_URL to connect a mailbox.')
  const existing = await env.DB.prepare(
    "SELECT 1 FROM mail_sync_accounts WHERE member_id=? AND provider=? AND ciphertext IS NOT NULL AND status='active'",
  )
    .bind(auth.member.id, provider)
    .first()
  if (existing) throw new HttpError(409, `Disconnect ${providerNames[provider]} before connecting it again.`)
  const state = newToken()
  const nonce = newToken()
  const verifier = newToken()
  const url = await authorizeUrl(env, provider, origin, state, verifier)
  await env.DB.batch([
    env.DB.prepare('DELETE FROM mail_sync_requests WHERE member_id=? OR expires<=?').bind(
      auth.member.id,
      Date.now(),
    ),
    env.DB.prepare('INSERT INTO mail_sync_requests VALUES(?,?,?,?,?,?,?)').bind(
      await digest(state + ':' + nonce),
      auth.member.id,
      auth.sessionHash,
      provider,
      verifier,
      days,
      Date.now() + 10 * minute,
    ),
  ])
  return json({ url }, 200, { 'Set-Cookie': cookie(nonce, 600) })
}

/**
 * Handles GET /api/mail-sync/callback before same-origin and session checks. The CRM session
 * cookie is Strict and absent on the return from the provider, so a separate Lax nonce ties
 * the return to the browser that started it, and the stored session is checked again.
 */
export async function mailSyncCallback(request: Request, env: MailSyncEnv) {
  const { origin, searchParams } = new URL(request.url)
  if (request.method !== 'GET' || !publicOrigin(env, origin))
    throw new HttpError(404, 'Mail sync is unavailable.')
  const finish = (ok: boolean) =>
    new Response(null, {
      status: 303,
      headers: {
        Location: origin + '/?mailsync=' + (ok ? 'connected' : 'failed') + '#Inbox',
        'Set-Cookie': cookie('', 0),
        'Referrer-Policy': 'no-referrer',
        'Cache-Control': 'no-store',
      },
    })
  const nonce = request.headers.get('cookie')?.match(/(?:^|;\s*)em_mail_sync=([\w-]{43})(?:;|$)/)?.[1]
  const state = searchParams.get('state') ?? ''
  const code = searchParams.get('code')
  if (!nonce || !/^[\w-]{43}$/.test(state)) return finish(false)
  try {
    const row = await env.DB.prepare(
      'DELETE FROM mail_sync_requests WHERE state_hash=? AND expires>? RETURNING member_id,session_hash,provider,verifier,days',
    )
      .bind(await digest(state + ':' + nonce), Date.now())
      .first<{
        member_id: string
        session_hash: string
        provider: SyncProvider
        verifier: string
        days: number
      }>()
    if (!row || !code || code.length > 4096) return finish(false)
    const session = await env.DB.prepare(
      'SELECT member_email FROM member_sessions WHERE token_hash=? AND member_id=? AND expires_at>? AND revoked_at IS NULL',
    )
      .bind(row.session_hash, row.member_id, new Date().toISOString())
      .first<{ member_email: string }>()
    const member = (await readWorkspace(env))?.workspace.members.find((m) => m.id === row.member_id)
    if (!session || !member || session.member_email !== email(member) || !canAccess(member, 'Inbox'))
      return finish(false)
    const grant = await exchangeCode(env, row.provider, origin, code, row.verifier)
    const address = await mailboxAddress(row.provider, grant.access)
    const id = await digest(['mail-sync', member.id, row.provider, address].join('\n'))
    const sealed = await encryptCredential(env, accountName(id), JSON.stringify(grant))
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE mail_sync_accounts SET iv=NULL,ciphertext=NULL,status='disconnected',lease=NULL WHERE member_id=? AND provider=? AND id!=?",
      ).bind(member.id, row.provider, id),
      env.DB.prepare(
        `INSERT INTO mail_sync_accounts(id,member_id,member_email,provider,address,iv,ciphertext,since)
         VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET member_email=excluded.member_email,iv=excluded.iv,
         ciphertext=excluded.ciphertext,since=excluded.since,cursor='{}',status='active',error=NULL,failures=0,
         next_sync=0,lease=NULL,locked_until=0`,
      ).bind(
        id,
        member.id,
        email(member),
        row.provider,
        address,
        sealed.iv,
        sealed.ciphertext,
        Date.now() - row.days * 1440 * minute,
      ),
    ])
    return finish(true)
  } catch (error) {
    console.error('Mail sync authorization failed.', error instanceof Error ? error.name : 'Unknown error')
    return finish(false)
  }
}

async function status(request: Request, env: MailSyncEnv, auth: AuthContext) {
  const { origin } = new URL(request.url)
  const { results } = await env.DB.prepare(
    `SELECT provider,address,status,error,last_sync AS lastSync,
       (SELECT count(*) FROM mail_sync_messages WHERE account_id=a.id AND state='pending') AS waiting,
       (SELECT count(*) FROM mail_sync_messages WHERE account_id=a.id AND state='skipped') AS skipped
     FROM mail_sync_accounts AS a WHERE member_id=? AND ciphertext IS NOT NULL ORDER BY provider`,
  )
    .bind(auth.member.id)
    .all()
  return json({
    configured: Object.fromEntries(
      syncProviders.map((p) => [p, publicOrigin(env, origin) && Boolean(client(env, p))]),
    ),
    accounts: results,
  })
}

/** Signed-in /api/mail-sync. Every query is limited to the caller's own connections. */
export async function mailSyncRoute(request: Request, env: MailSyncEnv, auth: AuthContext) {
  if (!canAccess(auth.member, 'Inbox')) throw new HttpError(403, 'Inbox access is required.')
  if (request.method !== 'GET' && request.method !== 'POST') throw new HttpError(405, 'Use GET or POST.')
  try {
    if (request.method === 'GET') return await status(request, env, auth)
    const { action, provider, days = 30 } = await readJsonObject(request, 4096)
    if (!isProvider(provider)) throw new HttpError(400, 'Choose Gmail or Outlook.')
    if (action === 'connect') {
      if (typeof days !== 'number' || !historyDays.includes(days))
        throw new HttpError(400, 'Choose 7, 30 or 90 days of history.')
      return await connect(env, auth, new URL(request.url).origin, provider, days)
    }
    const account = await env.DB.prepare(
      'SELECT id,status FROM mail_sync_accounts WHERE member_id=? AND provider=? AND ciphertext IS NOT NULL',
    )
      .bind(auth.member.id, provider)
      .first<{ id: string; status: string }>()
    if (!account) throw new HttpError(404, `${providerNames[provider]} is not connected.`)
    if (action === 'disconnect') return json({ revoked: await disconnect(env, account.id) })
    if (action !== 'sync') throw new HttpError(400, 'Choose connect, sync or disconnect.')
    if (account.status !== 'active') throw new HttpError(409, 'Connect this account again to continue.')
    if (!client(env, provider)) throw new HttpError(503, 'Mail sync is not configured on this server.')
    if (!(await syncAccount(env, account.id, auth.member)))
      throw new HttpError(409, 'A sync is already running. Refresh in a minute.')
    return await status(request, env, auth)
  } catch (error) {
    if (missingTable(error))
      throw new HttpError(
        503,
        'Mail sync needs the latest database migration. Ask an administrator to apply it.',
      )
    throw error
  }
}
