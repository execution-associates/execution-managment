import {
  campaignAccess,
  asRule,
  senders,
  type Campaign,
  type CampaignRecord,
  type Sender,
} from '../src/campaigns'
import { previewAutomation, validateWorkflowDraft } from '../src/workflow-template'
import type { Contact, Member } from '../src/model'
import { sessionWriteCondition, type Env, type AuthContext } from './platform'
import { criteria, filterSql } from './contact-lists'
import { digest, HttpError, json, readJsonObject, requiredText, isObject } from './http'
import { getProviderStatus, ProviderError, sendMessage } from './providers'
import { isAutomationOptedOut, unsubscribeUrl } from './automation'

type Stored = {
  notice: string
  id: string
  owner_id: string
  owner_email: string
  revision: string
  config: string
  status: CampaignRecord['status']
}
const bad = (s: string) => new HttpError(400, s)
const conflict = () =>
  new HttpError(409, 'The campaign or workspace changed. Reopen campaigns and review it again.')
function delivery(env: Env) {
  const configured = getProviderStatus(env)
  const ready = (Object.keys(senders) as Sender[]).filter((k) => configured[k])
  const url = URL.parse(env.AUTOMATION_PUBLIC_URL || '')
  const blocker =
    env.AUTOMATION_SEND_ENABLED !== 'true'
      ? 'Ask your administrator to enable workflow delivery.'
      : !env.AUTOMATION_UNSUBSCRIBE_SECRET || url?.protocol !== 'https:' || url.username || url.password
        ? 'Ask your administrator to configure HTTPS unsubscribe links.'
        : ''
  const limit = Number(env.CAMPAIGN_BATCH_SIZE)
  return { ready, blocker, perRun: Number.isInteger(limit) && limit >= 1 && limit <= 75 ? limit : 10 }
}
function config(v: unknown): Campaign {
  if (!isObject(v) || typeof v.provider !== 'string' || !Object.hasOwn(senders, v.provider))
    throw bad('Choose an email provider.')
  const provider = v.provider as Sender
  const filters = criteria(v.filters)
  if (!filters.list) throw bad('Choose a contact list.')
  if (!Array.isArray(v.steps) || !v.steps.length || v.steps.length > 10) throw bad('Add one to ten emails.')
  const steps = v.steps.map((step, i) => {
    if (!isObject(step) || typeof step.wait !== 'number' || (i === 0 ? step.wait !== 0 : step.wait < 1))
      throw bad('Choose a delay of at least one minute between emails.')
    const value = {
      wait: step.wait,
      subject: requiredText(step.subject, 'subject', 250),
      body: requiredText(step.body, 'message', 10000),
    }
    if (/[\r\n]/.test(value.subject)) throw bad('Enter a single-line subject.')
    const error = validateWorkflowDraft(asRule(value, provider))
    if (error) throw bad('Email ' + (i + 1) + '. ' + error)
    return value
  })
  const start = v.start
  if (
    typeof start !== 'number' ||
    !Number.isSafeInteger(start) ||
    start < 0 ||
    start > Date.now() + 366 * 86400000
  )
    throw bad('Schedule within the next year.')
  const result = { name: requiredText(v.name, 'campaign name', 120), filters, steps, provider, start }
  if (new TextEncoder().encode(JSON.stringify(result)).length > 64000)
    throw bad('Shorten the sequence to fit 64 KB.')
  return result
}
const summary = `SELECT c.*,count(r.contact_id) total,coalesce(sum(r.step),0) accepted,
 count(CASE WHEN r.status='skipped' THEN 1 END) skipped,
 count(CASE WHEN r.status='failed' THEN 1 END) failed,
 count(CASE WHEN r.status='uncertain' THEN 1 END) uncertain
 FROM email_campaigns c LEFT JOIN campaign_recipients r ON c.id=r.campaign_id `
type Row = Stored & { total: number; accepted: number; skipped: number; failed: number; uncertain: number }
const owns = (row: Stored, member: Member) => row.owner_id === member.id && row.owner_email === member.email

function view(row: Row, member: Member): CampaignRecord {
  const { id, revision, status, total, accepted, skipped, failed, uncertain } = row
  return {
    id,
    revision,
    status,
    total,
    accepted,
    skipped,
    failed,
    uncertain,
    own: owns(row, member),
    notice: row.notice,
    config: JSON.parse(row.config),
  }
}

export async function campaigns(request: Request, env: Env, auth: AuthContext) {
  const m = auth.member
  if (!campaignAccess(m))
    throw new HttpError(403, 'Campaigns require manager access to Contacts and Workflows.')
  const db = env.DB
  if (request.method === 'GET') {
    const offset = Number(new URL(request.url).searchParams.get('offset') || 0)
    if (!Number.isSafeInteger(offset) || offset < 0) throw bad('Invalid page.')
    const { results } = await db
      .prepare(
        summary +
          `WHERE c.id IN (SELECT id FROM email_campaigns WHERE (?=1 OR (owner_id=? AND owner_email=?))
           ORDER BY updated DESC,id LIMIT 21 OFFSET ?)
    GROUP BY c.id ORDER BY c.updated DESC,c.id`,
      )
      .bind(Number(m.role === 'admin'), m.id, m.email, offset)
      .all<Row>()
    return json({
      settings: delivery(env),
      rows: results.slice(0, 20).map((row) => view(row, m)),
      more: results.length > 20,
    })
  }
  if (request.method !== 'POST') throw new HttpError(405, 'Use GET or POST.')
  const body = await readJsonObject(request, 128000)
  return updateCampaign(env, auth, body)
}

export function reviewScheduledCampaign(env: Env, auth: AuthContext, draft: Campaign, reviewId: string) {
  if (!campaignAccess(auth.member)) throw new HttpError(403, 'Campaign access required.')
  if (!(draft.start > Date.now())) throw bad('Choose a future time for this campaign.')
  return updateCampaign(env, auth, { action: 'review', config: draft }, reviewId)
}

async function updateCampaign(env: Env, auth: AuthContext, body: Record<string, unknown>, reviewId?: string) {
  const { member: m } = auth
  const db = env.DB
  const settings = delivery(env)
  const { action } = body
  const current =
    body.id === undefined
      ? null
      : await db
          .prepare('SELECT * FROM email_campaigns WHERE id=?')
          .bind(requiredText(body.id, 'campaign', 60))
          .first<Stored>()
  if (!current && (body.id !== undefined || action !== 'review')) throw conflict()
  if (current) {
    if (!owns(current, m) && (m.role !== 'admin' || !['pause', 'cancel', 'discard'].includes(String(action))))
      throw new HttpError(403, 'Only the campaign creator can edit or start it.')
    if (body.revision !== current.revision) throw conflict()
  }
  const now = Date.now(),
    id = current?.id ?? reviewId ?? crypto.randomUUID(),
    rev = crypto.randomUUID()
  const { sql: guard, params: proof } = sessionWriteCondition(auth, now)
  const match = [id, current?.revision ?? '', ...proof]
  let reviewedConfig: string | undefined
  if (action === 'review') {
    if (current && current.status !== 'draft') throw conflict()
    const value = config(body.config)
    reviewedConfig = JSON.stringify(value)
    const { where, bindings } = await filterSql(env, value.filters)
    // The revision gates every write, including replacement of a draft's frozen audience.
    // D1 batch and the VM adapter transact all three statements together.
    const save = current
      ? db
          .prepare(
            `UPDATE email_campaigns SET revision=?,config=?,updated=? WHERE id=? AND revision=? AND status='draft' AND ` +
              guard,
          )
          .bind(rev, reviewedConfig, now, ...match)
      : db
          .prepare(
            `INSERT INTO email_campaigns(id,owner_id,owner_email,revision,config,status,updated)
     SELECT ?,?,?,?,?,'draft',? WHERE ` +
              guard +
              ' ON CONFLICT(id) DO NOTHING',
          )
          .bind(id, m.id, m.email, rev, reviewedConfig, now, ...proof)
    const fresh = 'EXISTS(SELECT 1 FROM email_campaigns WHERE id=? AND revision=?)'
    await db.batch([
      save,
      db.prepare('DELETE FROM campaign_recipients WHERE campaign_id=? AND ' + fresh).bind(id, id, rev),
      db
        .prepare(
          `INSERT INTO campaign_recipients(campaign_id,contact_id,address,due)
    SELECT ?,min(c.id),c.email,? FROM crm_contacts c WHERE ` +
            fresh +
            ` AND (` +
            where +
            `)
     AND json_type(c.data,'$.emailConsent')='true' AND c.email LIKE '%_@_%._%' AND length(c.email)<=254
     GROUP BY c.email`,
        )
        .bind(id, value.start, id, rev, ...bindings),
    ])
  } else if (current) {
    const { status } = current
    if (action === 'discard' && status === 'draft') {
      const deleted = await db
        .prepare('DELETE FROM email_campaigns WHERE id=? AND revision=? AND ' + guard)
        .bind(...match)
        .run()
      if (!deleted.meta.changes) throw conflict()
      return json({ discarded: true })
    }
    const next =
      (action === 'launch' && status === 'draft') || (action === 'resume' && status === 'paused')
        ? 'active'
        : action === 'pause' && status === 'active'
          ? 'paused'
          : action === 'cancel' && ['active', 'paused'].includes(status)
            ? 'cancelled'
            : null
    if (!next) throw conflict()
    if (next === 'active') {
      const value = config(JSON.parse(current.config))
      if (settings.blocker) throw bad(settings.blocker)
      if (!settings.ready.includes(value.provider)) throw bad('Connect your email provider in Settings.')
      await filterSql(env, value.filters)
      if (status === 'draft') {
        if (!Number.isSafeInteger(body.approved) || !body.approved)
          throw bad('Approve the reviewed audience.')
        if (value.start && value.start <= now)
          throw bad('The scheduled time has passed. Edit the draft and review it again.')
      }
    }
    const approvals =
      action === 'launch' ? ' AND (SELECT count(*) FROM campaign_recipients WHERE campaign_id=?)=?' : ''
    const transition = db
      .prepare(
        "UPDATE email_campaigns SET status=?,updated=?,revision=?,notice='' WHERE id=? AND revision=? AND " +
          guard +
          approvals,
      )
      .bind(next, now, rev, ...match, ...(approvals ? [id, body.approved] : []))
    if (next === 'cancelled') {
      await db.batch([
        transition,
        db
          .prepare(
            `UPDATE campaign_recipients SET address=NULL WHERE campaign_id=?
        AND status='queued' AND EXISTS(SELECT 1 FROM email_campaigns WHERE id=? AND revision=?)`,
          )
          .bind(id, id, rev),
      ])
    } else await transition.run()
  }
  let row = await db
    .prepare(summary + ' WHERE c.id=? AND c.revision=? GROUP BY c.id')
    .bind(id, rev)
    .first<Row>()
  if (!row && reviewId && reviewedConfig) {
    row = await db
      .prepare(
        summary +
          " WHERE c.id=? AND c.owner_id=? AND c.owner_email=? AND c.status='draft' AND c.config=? AND " +
          guard +
          ' GROUP BY c.id',
      )
      .bind(id, m.id, m.email, reviewedConfig, ...proof)
      .first<Row>()
  }
  if (!row) throw conflict()
  return json({ row: view(row, m), settings })
}

type Job = { campaign_id: string; contact_id: string; address: string; step: number }
async function deliver(env: Env, job: Job, now: number, settings: ReturnType<typeof delivery>) {
  const db = env.DB
  const id = job.campaign_id
  const row = await db
    .prepare("SELECT * FROM email_campaigns WHERE id=? AND status='active'")
    .bind(id)
    .first<Stored>()
  if (!row) return
  const value: Campaign = JSON.parse(row.config)
  const pause = (reason: string) =>
    db
      .prepare(
        "UPDATE email_campaigns SET status='paused', revision=?,updated=?,notice=? WHERE id=? AND revision=?",
      )
      .bind(crypto.randomUUID(), now, reason, id, row.revision)
  if (!settings.ready.includes(value.provider)) {
    await pause('Reconnect the sending account in Settings.').run()
    return
  }
  let query
  try {
    query = await filterSql(env, value.filters)
  } catch (e) {
    if (!(e instanceof HttpError && e.status === 404)) throw e
    await pause('The list was removed. Cancel this campaign and choose a new list.').run()
    return
  }
  const key = [id, job.contact_id, job.step]
  // A competing timer may have advanced this recipient or paused the campaign.
  const claim = await db
    .prepare(
      `UPDATE campaign_recipients SET status='sending', claimed=? WHERE campaign_id=? AND contact_id=?
  AND step=? AND status='queued' AND due<=? AND EXISTS(SELECT 1 FROM email_campaigns WHERE id=? AND revision=?)`,
    )
    .bind(now, ...key, now, id, row.revision)
    .run()
  if (!claim.meta.changes) return
  const update = `UPDATE campaign_recipients SET status=?,step=?,due=?,claimed=NULL,
   address=CASE WHEN ?='queued' AND EXISTS(SELECT 1 FROM email_campaigns WHERE id=campaign_id AND status!='cancelled') THEN address ELSE NULL END
 WHERE campaign_id=? AND contact_id=? AND step=? AND status='sending' AND claimed=?`
  const finish = (status: string, step = job.step, due = 0) =>
    db.prepare(update).bind(status, step, due, status, ...key, now)
  const item = await db
    .prepare('SELECT c.data FROM crm_contacts c WHERE c.id=? AND (' + query.where + ')')
    .bind(job.contact_id, ...query.bindings)
    .first<{ data: string }>()
  const letter = value.steps[job.step]
  const mail = item && previewAutomation(asRule(letter, value.provider), JSON.parse(item.data) as Contact)
  if (
    !mail?.eligible ||
    mail.recipient !== job.address ||
    (await isAutomationOptedOut(env, 'email', job.address))
  ) {
    await finish('skipped').run()
    return
  }
  const link = await unsubscribeUrl(env, 'email', job.address)
  const sender = await db
    .prepare(
      `SELECT m.value AS member FROM workspace_state w,json_each(w.document,'$.members') m
  WHERE w.id=1 AND json_extract(m.value,'$.id')=? AND EXISTS(SELECT 1 FROM email_campaigns WHERE id=? AND revision=?)`,
    )
    .bind(row.owner_id, id, row.revision)
    .first<{ member: string }>()
  const owner: Member | null = sender && JSON.parse(sender.member)
  if (!link || !owner || owner.email !== row.owner_email || !campaignAccess(owner)) {
    await db.batch([
      finish('queued', job.step, now),
      pause('Check the campaign creator’s account, Contacts and Workflows permissions.'),
    ])
    return
  }
  try {
    await sendMessage(env, value.provider, {
      id: id + '-' + (await digest(job.contact_id)) + '-' + job.step,
      to: job.address,
      subject: mail.subject,
      body: mail.body + '\n\nUnsubscribe: ' + link,
      unsubscribeUrl: link,
    })
  } catch (error) {
    // Explicit rate limits may be resumed by an operator. Never retry ambiguous provider outcomes.
    if (error instanceof ProviderError && (error.status === 429 || error.kind === 'retry')) {
      await db.batch([
        finish('queued', job.step, now + 60000),
        pause('Provider temporarily declined delivery. Check sending limits before resuming.'),
      ])
    } else {
      const rejected = error instanceof ProviderError && error.kind === 'permanent'
      await db.batch([
        finish(rejected ? 'failed' : 'uncertain'),
        pause(
          rejected
            ? 'Provider rejected a message. Check your sender configuration.'
            : 'Delivery could not be confirmed. Check your sender log.',
        ),
      ])
    }
    return
  }
  const next = value.steps[job.step + 1]
  await finish(
    next ? 'queued' : 'sent',
    job.step + 1,
    next ? Math.max(now, Date.now()) + next.wait * 60000 : 0,
  ).run()
}

export async function dispatchCampaigns(env: Env, now = Date.now()) {
  const settings = delivery(env)
  const db = env.DB
  await db
    .prepare(
      "UPDATE campaign_recipients SET status='uncertain',address=NULL WHERE status='sending' AND claimed<?",
    )
    .bind(now - 600000)
    .run()
  if (!settings.blocker) {
    // Read only due rows of live campaigns. Large drafts and paused queues cost no recipient scans.
    const live = await db
      .prepare(
        `SELECT id FROM email_campaigns c WHERE status='active'
       AND EXISTS(SELECT 1 FROM campaign_recipients WHERE campaign_id=c.id AND status='queued' AND due<=?)
       ORDER BY updated LIMIT ?`,
      )
      .bind(now, settings.perRun)
      .all<{ id: string }>()
    let remaining = settings.perRun
    for (const [i, row] of live.results.entries()) {
      const jobs = await db
        .prepare(
          `SELECT campaign_id,contact_id,address,step FROM campaign_recipients
        WHERE campaign_id=? AND status='queued' AND due<=? ORDER BY due LIMIT ?`,
        )
        .bind(row.id, now, Math.ceil(remaining / (live.results.length - i)))
        .all<Job>()
      for (const job of jobs.results) await deliver(env, job, now, settings)
      remaining -= jobs.results.length
    }
  }
  await db
    .prepare(
      `UPDATE email_campaigns SET status='complete',updated=? WHERE status='active'
  AND NOT EXISTS(SELECT 1 FROM campaign_recipients WHERE campaign_id=email_campaigns.id AND status IN ('queued','sending'))`,
    )
    .bind(now)
    .run()
}
