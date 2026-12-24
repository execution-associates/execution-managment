import PostalMime from 'postal-mime'
import type { Member } from '../src/model'
import { mailAddress, type MailMessage } from '../src/mail-compose'
import { emailPreview, stageFile } from './files'
import { fileObject } from './file-catalog'
import { digest } from './http'
import { messageIds, parseHeaderBlock } from './mail-thread'
import { quotaArgs, quotaSql, usedBytes } from './storage-quota'
import {
  historyLimit,
  providerNames,
  type Change,
  type Discovery,
  type MailSyncEnv,
  type RemoteMessage,
  type SyncProvider,
} from './mail-sync-providers'

export interface Account {
  id: string
  member_id: string
  member_email: string
  provider: SyncProvider
  address: string
  iv: string
  ciphertext: string
  since: number
  cursor: string
  failures: number
}
export interface Run {
  env: MailSyncEnv
  account: Account
  member: Member
  lease: string
}

// Every write re-checks the lease, so a disconnect or a newer run stops this one.
const held = 'EXISTS(SELECT 1 FROM mail_sync_accounts WHERE id=? AND lease=? AND ciphertext IS NOT NULL)'
const holds = ({ account, lease }: Run) => [account.id, lease]
// The commit itself re-checks the member, because access can end while mail downloads.
const memberSql = `EXISTS(SELECT 1 FROM workspace_state, json_each(workspace_state.document,'$.members') AS member
  WHERE workspace_state.id=1 AND json_extract(member.value,'$.id')=? AND json_extract(member.value,'$.active')=1
  AND lower(trim(json_extract(member.value,'$.email')))=?
  AND (json_extract(member.value,'$.role')='admin'
    OR EXISTS(SELECT 1 FROM json_each(member.value,'$.access') AS section WHERE section.value='Inbox')))`

/** Saves discovered changes together with the cursor that produced them. */
export async function saveDiscovery(run: Run, found: Discovery, relisting: boolean) {
  const { env, account } = run
  // Later changes win. One entry per message keeps the update order-independent.
  const merged = new Map<string, Change>()
  for (const change of found.changes) {
    const previous = merged.get(change.id)
    merged.set(change.id, { ...previous, ...change, add: change.add || Boolean(previous?.add) })
  }
  const rows = JSON.stringify([...merged.values()])
  const writes = [
    env.DB.prepare(
      `INSERT INTO mail_sync_messages(account_id,remote_id,state,sort)
       SELECT ?,json_extract(value,'$.id'),'pending',json_extract(value,'$.sort') FROM json_each(?)
       WHERE json_extract(value,'$.add')=1 AND ${held} ON CONFLICT(account_id,remote_id) DO NOTHING`,
    ).bind(account.id, rows, ...holds(run)),
    env.DB.prepare(
      `UPDATE mail_sync_messages SET remote_read=coalesce(c.is_read,remote_read), remote_star=coalesce(c.star,remote_star)
       FROM (SELECT json_extract(value,'$.id') AS id, json_extract(value,'$.read') AS is_read,
         json_extract(value,'$.star') AS star FROM json_each(?)) AS c
       WHERE account_id=? AND remote_id=c.id AND state IN ('done','recheck') AND ${held}`,
    ).bind(rows, account.id, ...holds(run)),
  ]
  // A Gmail listing carries no flags. Read them again for mail that is already here.
  if (relisting && account.provider === 'google')
    writes.push(
      env.DB.prepare(
        `UPDATE mail_sync_messages SET state='recheck' WHERE account_id=? AND state='done' AND message_id IS NOT NULL
         AND remote_id IN (SELECT json_extract(value,'$.id') FROM json_each(?)) AND ${held}`,
      ).bind(account.id, rows, ...holds(run)),
    )
  if (found.listed)
    writes.push(
      env.DB.prepare(
        `UPDATE mail_sync_messages SET state='skipped' WHERE account_id=? AND state='pending' AND remote_id IN
         (SELECT remote_id FROM mail_sync_messages WHERE account_id=? AND state='pending'
          ORDER BY sort DESC LIMIT -1 OFFSET ${historyLimit}) AND ${held}`,
      ).bind(account.id, account.id, ...holds(run)),
    )
  writes.push(
    env.DB.prepare('UPDATE mail_sync_accounts SET cursor=? WHERE id=? AND lease=?').bind(
      JSON.stringify(found.cursor),
      ...holds(run),
    ),
  )
  await env.DB.batch(writes)
}

const localStar = "coalesce(json_extract(mailbox.message,'$.flagged'),0)"

/** Applies provider changes to this member's own copies. */
export async function pullFlags(run: Run) {
  const { env, account } = run
  const mine = `s.account_id=? AND s.state='done' AND s.message_id=mailbox.id AND mailbox.member_id=? AND ${held}`
  const args = [account.id, account.member_id, ...holds(run)]
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE mailbox SET is_read=s.remote_read FROM mail_sync_messages AS s
       WHERE s.remote_read!=s.base_read AND mailbox.sent=0 AND ${mine}`,
    ).bind(...args),
    env.DB.prepare(
      `UPDATE mailbox SET message=json_set(mailbox.message,'$.flagged',json(CASE s.remote_star WHEN 1 THEN 'true' ELSE 'false' END))
       FROM mail_sync_messages AS s WHERE s.remote_star!=s.base_star AND ${mine}`,
    ).bind(...args),
    env.DB.prepare(
      `UPDATE mail_sync_messages SET base_read=remote_read, base_star=remote_star
       WHERE account_id=? AND state='done' AND (base_read!=remote_read OR base_star!=remote_star) AND ${held}`,
    ).bind(account.id, ...holds(run)),
  ])
}

export interface Push {
  remote_id: string
  is_read: number
  star: number
  read_changed: number
  star_changed: number
}
/** Local read and star changes the provider has not seen. Sent mail syncs its star only. */
export async function pendingPushes({ env, account }: Run, limit: number) {
  const { results } = await env.DB.prepare(
    `SELECT s.remote_id, mailbox.is_read, ${localStar} AS star,
       (mailbox.sent=0 AND mailbox.is_read!=s.base_read) AS read_changed, ${localStar}!=s.base_star AS star_changed
     FROM mail_sync_messages AS s JOIN mailbox ON mailbox.id=s.message_id AND mailbox.member_id=?
     WHERE s.account_id=? AND s.state='done'
       AND ((mailbox.sent=0 AND mailbox.is_read!=s.base_read) OR ${localStar}!=s.base_star) LIMIT ?`,
  )
    .bind(account.member_id, account.id, limit)
    .all<Push>()
  return results
}

export async function agreed(run: Run, push: Push) {
  const read = push.read_changed ? push.is_read : null
  const star = push.star_changed ? push.star : null
  await run.env.DB.prepare(
    `UPDATE mail_sync_messages SET remote_read=coalesce(?1,remote_read), base_read=coalesce(?1,base_read),
       remote_star=coalesce(?2,remote_star), base_star=coalesce(?2,base_star)
     WHERE account_id=?3 AND remote_id=?4
       AND EXISTS(SELECT 1 FROM mail_sync_accounts WHERE id=?3 AND lease=?5)`,
  )
    .bind(read, star, run.account.id, push.remote_id, run.lease)
    .run()
}

type Parsed = Awaited<ReturnType<typeof PostalMime.parse>>
function addresses(list: Parsed['to']) {
  const found = (list ?? [])
    .flatMap((entry) => ('group' in entry && entry.group ? entry.group : [entry]))
    .map((entry) => mailAddress(entry.address ?? ''))
    .filter((value): value is string => Boolean(value))
  return [...new Set(found)].slice(0, 50)
}

async function rfcKey(memberId: string, sent: boolean, headers: Map<string, string>, from: string) {
  const [id] = messageIds(headers.get('message-id'))
  return id ? digest(JSON.stringify(['mail-sync', memberId, sent, id, from.toLowerCase()])) : null
}

const storedAt =
  "coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', json_extract(message, '$.createdAt')), '1970-01-01T00:00:00.000Z') || printf('m%020d',position)"
const day = 86_400_000

/**
 * Finds the copy this member already has: from another connected account, sent from
 * the CRM through the same Gmail account, or delivered by normal mail routing.
 */
async function existingCopy(
  run: Run,
  remoteId: string,
  sent: boolean,
  message: MailMessage,
  id: string,
  key: string,
) {
  const { env, member } = run
  const synced = await env.DB.prepare(
    "SELECT message_id FROM mail_sync_messages WHERE rfc_key=? AND message_id IS NOT NULL AND state!='pending' LIMIT 1",
  )
    .bind(key)
    .first<{ message_id: string }>()
  if (synced) return synced.message_id
  if (sent) {
    const providerIds = [remoteId, id.slice(1, -1)]
    const delivery = await env.DB.prepare(
      'SELECT message_id FROM inbox_mail_deliveries WHERE member_id=? AND provider_id IN (?,?) LIMIT 1',
    )
      .bind(member.id, ...providerIds)
      .first<{ message_id: string }>()
    if (delivery) return delivery.message_id
    // Admins already see accepted workflow mail in Sent.
    if (member.role === 'admin') {
      const workflow = await env.DB.prepare(
        "SELECT id FROM automation_outbox WHERE status='accepted' AND provider='gmail' AND provider_id IN (?,?) LIMIT 1",
      )
        .bind(...providerIds)
        .first<{ id: string }>()
      if (workflow) return 'workflow:' + workflow.id
    }
  }
  const at = Date.parse(message.createdAt)
  const { results } = await env.DB.prepare(
    `SELECT mailbox.id, coalesce(f.blob_id,f.id) AS blob FROM mailbox
     JOIN workspace_files AS f ON f.id=mailbox.id AND f.owner_id=mailbox.member_id AND f.media_type='message/rfc822'
     WHERE mailbox.member_id=? AND mailbox.folder IN ('inbox','archive','trash','junk') AND mailbox.sent=?
       AND ${storedAt} BETWEEN ? AND ? AND json_extract(message,'$.subject')=?
     LIMIT 10`,
  )
    .bind(
      member.id,
      +sent,
      new Date(at - 2 * day).toISOString(),
      new Date(at + 2 * day).toISOString(),
      message.subject,
    )
    .all<{ id: string; blob: string }>()
  for (const row of results) {
    const object = await fileObject(env, row.blob, { offset: 0, length: 65536 }).catch(() => null)
    if (!object) continue
    const headers = parseHeaderBlock(new TextDecoder().decode(await object.arrayBuffer()))
    const from = await PostalMime.parse('From: ' + (headers.get('from') ?? '') + '\r\n\r\n').catch(() => null)
    if ((await rfcKey(member.id, sent, headers, from?.from?.address ?? '')) === key) return row.id
  }
  return null
}

/**
 * Stores one message as a private copy. It never writes the workspace document, so no
 * workflow, reply trigger, support ticket, alert or outgoing mail can follow from it.
 */
export async function storeMessage(run: Run, remoteId: string, remote: RemoteMessage) {
  const { env, account, member, lease } = run
  const { raw, sent } = remote
  const label = providerNames[account.provider] + ' · ' + account.address
  const head = raw.slice(0, 128 * 1024)
  const headers = parseHeaderBlock(new TextDecoder().decode(head))
  const envelope = await PostalMime.parse(head, {
    maxNestingDepth: 20,
    maxPartCount: 200,
    maxHeadersSize: 128 * 1024,
  }).catch(() => null)
  const to = addresses(envelope?.to)
  const cc = addresses(envelope?.cc)
  const bcc = addresses(envelope?.bcc)
  const preview = await emailPreview(raw, {
    sender: '',
    recipient: account.address,
    subject: headers.get('subject')?.slice(0, 512) || '(No subject)',
    contentType: '',
    transferEncoding: '',
  })
  const id = crypto.randomUUID()
  const root = ['references', 'in-reply-to', 'message-id'].flatMap((name) => messageIds(headers.get(name)))[0]
  const message: MailMessage = {
    id,
    memberId: member.id,
    provider: account.provider,
    from: sent ? account.address : headers.get('from')?.slice(0, 512) || 'Unknown sender',
    ...(sent ? { direction: 'sent' as const } : {}),
    to: to[0] ?? account.address,
    ...preview,
    ...(sent && to.length + cc.length > 1 ? { cc: [...to.slice(1), ...cc] } : {}),
    ...(sent && bcc.length ? { bcc } : {}),
    createdAt: remote.date,
    read: sent || remote.read,
    flagged: remote.star,
    sourceFolders: [label],
    fileIds: [id],
    ...(root ? { threadRoot: await digest(root) } : {}),
  }
  // Sent mail has no unread state of its own here.
  const read = +(sent || remote.read)
  const star = +remote.star
  const [messageId] = messageIds(headers.get('message-id'))
  const key = await rfcKey(member.id, sent, headers, envelope?.from?.address ?? '')
  const copy = key && (await existingCopy(run, remoteId, sent, message, messageId, key))
  const receipt = `UPDATE mail_sync_messages SET state='done',message_id=?,rfc_key=?,
      remote_read=?,remote_star=?,base_read=?,base_star=?
    WHERE account_id=? AND remote_id=? AND state='pending' AND ${held}`
  const flags = [read, star, read, star]
  if (copy) {
    // Read or starred on either side wins, so linking never marks mail unread.
    const linked = `id=? AND member_id=? AND EXISTS(SELECT 1 FROM mail_sync_messages WHERE account_id=? AND remote_id=? AND message_id=?)`
    const target = [copy, member.id, account.id, remoteId, copy]
    const writes = [env.DB.prepare(receipt).bind(copy, key, ...flags, account.id, remoteId, ...holds(run))]
    if (read) writes.push(env.DB.prepare('UPDATE mailbox SET is_read=1 WHERE ' + linked).bind(...target))
    if (star)
      writes.push(
        env.DB.prepare(
          "UPDATE mailbox SET message=json_set(message,'$.flagged',json('true')) WHERE " + linked,
        ).bind(...target),
      )
    await env.DB.batch(writes)
    return 'linked'
  }
  const quota = member.quotaGB * 1024 ** 3
  if ((await usedBytes(env, member.id)) + raw.byteLength > quota) return 'full'
  // A random ID per attempt keeps an abandoned blob from ever replacing a stored one.
  // The blob stays in file_cleanup until the same transaction that stores the message.
  await stageFile(env, id, raw)
  const saved = 'EXISTS(SELECT 1 FROM mail_sync_messages WHERE account_id=? AND message_id=?)'
  const mark = [account.id, id]
  await env.DB.batch([
    env.DB.prepare(`${receipt} AND ${memberSql} AND (${quotaSql})+?<=?`).bind(
      id,
      key,
      ...flags,
      account.id,
      remoteId,
      account.id,
      lease,
      member.id,
      account.member_email,
      ...quotaArgs(member.id),
      raw.byteLength,
      quota,
    ),
    env.DB.prepare(
      `INSERT INTO workspace_files(id,owner_id,name,media_type,size,created_at,drive_shared)
       SELECT ?,?,'original-message.eml','message/rfc822',?,?,NULL WHERE ${saved}`,
    ).bind(id, member.id, raw.byteLength, remote.date, ...mark),
    env.DB.prepare(
      `INSERT INTO mailbox(id,member_id,sent,is_read,message,folder) SELECT ?,?,?,?,?,'inbox' WHERE ${saved}`,
    ).bind(id, member.id, +sent, read, JSON.stringify(message), ...mark),
    env.DB.prepare(
      `INSERT INTO mail_import_labels(member_id,label,message_id) SELECT ?,?,? WHERE ${saved}`,
    ).bind(member.id, label, id, ...mark),
    env.DB.prepare(
      'DELETE FROM file_cleanup WHERE id=? AND EXISTS(SELECT 1 FROM workspace_files WHERE id=?)',
    ).bind(id, id),
  ])
  const stored = await env.DB.prepare('SELECT 1 FROM mail_sync_messages WHERE account_id=? AND message_id=?')
    .bind(...mark)
    .first()
  return stored ? 'stored' : 'stopped'
}
