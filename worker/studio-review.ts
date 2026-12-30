import type { AuthContext, Env } from './platform'
import { digest, HttpError } from './http'
import type { Suggestion, ChatTurn } from '../src/assistant'
import { reviewStudioRecord } from './studio-records'

// Reserve the session's review slot before calling the provider. A late reply or a
// repeated CLI poll must never bring an old approval back or reset its expiry.
export async function beginStudioReview(env: Env, auth: AuthContext, turn: string) {
  await env.DB.prepare(
    'INSERT OR REPLACE INTO studio_reviews(session_hash,fingerprint,revision,expires) VALUES (?,?,?,?)',
  )
    .bind(auth.sessionHash, 'pending:' + turn, auth.state.revision, Date.now() + 900000)
    .run()
}
const fingerprint = (auth: AuthContext, via: string, value: unknown) =>
  digest(JSON.stringify([auth.member.id, via, value]))
export async function currentStudioReview(env: Env, auth: AuthContext, proposal: unknown) {
  return !!(await env.DB.prepare(
    'SELECT 1 FROM studio_reviews WHERE session_hash=? AND fingerprint=? AND revision=? AND expires>? AND confirmation_id IS NULL',
  )
    .bind(auth.sessionHash, await fingerprint(auth, 'api', proposal), auth.state.revision, Date.now())
    .first())
}
export async function storeStudioReview(
  env: Env,
  auth: AuthContext,
  via: string,
  turn: string,
  proposal: Suggestion,
) {
  if (proposal.record) proposal.recordReview = await reviewStudioRecord(env, auth, proposal.record)
  if (proposal.record || proposal.pipeline || proposal.team || proposal.crmAction || proposal.rules) {
    const saved = await env.DB.prepare(
      'UPDATE studio_reviews SET fingerprint=? WHERE session_hash=? AND fingerprint=? AND revision=? AND expires>?',
    )
      .bind(
        await fingerprint(auth, via, proposal),
        auth.sessionHash,
        'pending:' + turn,
        auth.state.revision,
        Date.now(),
      )
      .run()
    if (!saved.meta.changes)
      throw new HttpError(409, 'This response was superseded or expired. Review the latest request.')
  }
  return proposal
}
export async function checkStudioReview(
  env: Env,
  auth: AuthContext,
  via: string,
  raw: unknown,
  confirmation: unknown,
) {
  const key = typeof confirmation === 'string' ? confirmation : ''
  const row = await env.DB.prepare(
    'UPDATE studio_reviews SET confirmation_id=? WHERE session_hash=? AND fingerprint=? AND revision=? AND expires>? AND (confirmation_id IS NULL OR confirmation_id=?) RETURNING revision',
  )
    .bind(key, auth.sessionHash, await fingerprint(auth, via, raw), auth.state.revision, Date.now(), key)
    .first<{ revision: number }>()
  if (!row)
    throw new HttpError(409, 'The proposal expired, changed or was replaced. Review a fresh proposal.')
  return row.revision
}
export function guardStudioReply(
  proposal: Suggestion,
  message: string,
  history: ChatTurn[],
  auth: AuthContext,
): Suggestion {
  const users = [...history.filter((t) => t.role === 'user').map((t) => t.content), message].join('\n')
  const action = proposal.crmAction
  const recipients =
    [...history.filter((t) => t.role === 'user').map((t) => t.content), message]
      .reverse()
      .find((line) => /@|\b(?:to me|to myself|email me|my own (?:email|address))\b/i.test(line)) ?? ''
  const proposed =
    proposal.record ||
    proposal.team ||
    action ||
    proposal.pipeline ||
    proposal.website ||
    proposal.rules ||
    proposal.appearance ||
    proposal.layout
  if (
    proposed &&
    /\b(cancel|never ?mind|stop|forget (it|that|the email)|do not (?:send|save|schedule|change)|don['’]?t (?:send|save|schedule|change)|just show|read.only|no changes)\b/i.test(
      message,
    )
  )
    return { reply: 'No change made. The previous proposal has been cleared.' }
  if (proposal.team?.type === 'onboard' && /\b(?:admin(?:istrator)?|manager|owner)\b/i.test(message))
    return {
      reply:
        'AI invitations give ordinary members Overview and Calendar access only. Use Team to assign a different role.',
    }
  if (action?.type === 'mailDraft') {
    if (/\b(?:to be filled in|insert tasks here|placeholder for tasks)\b/i.test(action.body))
      return {
        reply:
          'I could not fill in the task list. Please check your project read permission or narrow the request.',
      }
    if (
      /\b(?:to me|to myself|email me|my own (?:email|address))\b/i.test(recipients) &&
      !recipients.match(/[\w.+-]+@[\w.-]+/g)?.length
    ) {
      if (!auth.member.email)
        return { reply: 'Set your email address in your profile before creating a self-addressed draft.' }
      action.to = auth.member.email
    } else if (
      action.to &&
      !recipients
        .toLowerCase()
        .split(/[\s,;<>()"]+/)
        .some((s) => s.replace(/[.?!]$/, '') === action.to!.toLowerCase())
    )
      return { reply: 'Which email address should I use for this draft?' }
  }
  if (
    action?.type === 'campaign' &&
    (!users.toLowerCase().includes(action.listName.toLowerCase()) ||
      (/\b(?:switch|change|use|instead|actually|replace)\b/i.test(message) &&
        /\b(?:list|audience|recipients)\b/i.test(message) &&
        !message.toLowerCase().includes(action.listName.toLowerCase())) ||
      /\b(?:choose|decide|pick).{0,24}\blater\b/i.test(message))
  )
    return { reply: 'Please specify the saved list and exact delivery time before reviewing the campaign.' }
  if (proposed && !(proposal.appearance || proposal.layout))
    proposal.reply = 'Review this proposal below. No changes have been made.'
  else if (
    /\b(?:i(?:['’]ve| have)?|we(?:['’]ve| have)?)\s+(?:just |already |successfully )?(?:saved|emailed|sent|scheduled|invited|created|deleted|booked|confirmed|published|updated|moved|added|notified)\b|\b(?:was|has been|is now|is)\s+(?:successfully )?(?:saved|sent|scheduled|booked|published|updated|live)\b/i.test(
      proposal.reply,
    )
  )
    return { reply: 'I can’t verify that change. No action was executed by this chat reply.' }
  return proposal
}
