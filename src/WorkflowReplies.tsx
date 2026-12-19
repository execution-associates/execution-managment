import type { Member, Rule } from './model'
import { replyInboxAvailable } from './workflow-conditions'

type Selection = Pick<Rule, 'replyMode' | 'replyMemberId'>

export function replyLabel(mode: Rule['replyMode']) {
  if (mode === 'on-reply') return 'Wait for reply'
  if (mode === 'unless-reply') return 'Stop on reply'
  return ''
}

export default function WorkflowReplies({
  selection,
  members,
  onChange,
}: {
  selection: Selection
  members: Member[]
  onChange: (patch: Selection) => void
}) {
  const inboxes = members.filter(replyInboxAvailable)
  const { replyMode, replyMemberId } = selection
  return (
    <>
      <label className="field">
        <span>Reply condition</span>
        <select
          value={replyMode ?? ''}
          onChange={(event) => {
            const mode = (event.target.value || undefined) as Rule['replyMode']
            onChange({ replyMode: mode, replyMemberId: mode ? replyMemberId : undefined })
          }}
        >
          <option value="">Send as scheduled</option>
          <option value="unless-reply">Stop on reply</option>
          <option value="on-reply">Wait for reply</option>
        </select>
      </label>
      {replyMode && (
        <>
          <label className="field">
            <span>Inbox for replies</span>
            <select
              required
              value={replyMemberId ?? ''}
              onChange={(event) => onChange({ replyMemberId: event.target.value || undefined })}
            >
              <option value="">{inboxes.length ? 'Choose an inbox' : 'No active inboxes'}</option>
              {replyMemberId && !inboxes.some((member) => member.id === replyMemberId) && (
                <option disabled value={replyMemberId}>
                  Inbox unavailable
                </option>
              )}
              {inboxes.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.email}
                </option>
              ))}
            </select>
          </label>
          <p className="label-hint span-2">
            {!inboxes.length && 'Give a team member an email address and Inbox access first. '}
            {replyMode === 'on-reply'
              ? 'Send as soon as a reply arrives. Skip if none arrives by the scheduled time.'
              : 'Skip this step if a reply arrives before delivery. Set this on each follow-up you want to stop.'}{' '}
            Any incoming message from this contact on the same channel in the selected inbox since the trigger
            counts, even in another thread.
          </p>
        </>
      )}
    </>
  )
}
