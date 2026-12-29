import { useState } from 'react'
import type { CrmAction } from './assistant-crm'
import { asRule, senders, type CampaignRecord, type Delivery, type Letter, type Sender } from './campaigns'
import { fields, labels, takesValue } from './contact-filters'
import { previewAutomation } from './workflow-template'

export const crmReviewLabel: Record<CrmAction['type'], string> = {
  contactList: 'Create contact list',
  mailDraft: 'Save email draft',
  campaign: 'Review eligible audience',
}

export interface CampaignReview {
  row: CampaignRecord
  settings: Delivery
  listName: string
}

const sample = {
  id: 'sample',
  name: 'Alex Kim',
  company: 'Example Company',
  email: 'alex@example.org',
  phone: '',
  notes: '',
  emailConsent: true,
  smsConsent: false,
}

export function campaignTime(value: string | number) {
  return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'long' })
}

function CampaignEmails({ steps, provider }: { steps: Letter[]; provider?: Sender }) {
  return steps.map((step, index) => {
    const email = provider ? previewAutomation(asRule(step, provider), sample) : step
    return (
      <div className="studio-step" key={index}>
        {index > 0 && <small>{step.wait.toLocaleString()} minutes after the previous email</small>}
        <b>{email.subject}</b>
        <p style={{ whiteSpace: 'pre-wrap' }}>{email.body}</p>
      </div>
    )
  })
}

export function CrmProposal({ action }: { action: CrmAction }) {
  if (action.type === 'contactList') {
    const filters = action.kind === 'empty' ? undefined : action.filters
    return (
      <div className="studio-step">
        <b>{action.name}</b>
        <p>
          {action.kind === 'empty'
            ? 'Create an empty list.'
            : action.kind === 'smart'
              ? 'Create a smart list that updates as contacts match these filters.'
              : 'Create a list from the contacts currently matching these filters.'}
        </p>
        {filters?.q && <small>Search for {filters.q}</small>}
        {filters?.rules.length ? (
          <>
            <small>{filters.mode === 'all' ? 'Match all conditions' : 'Match any condition'}</small>
            <ul>
              {filters.rules.map((rule, i) => (
                <li key={i}>
                  {fields[rule.field]} {labels[rule.op]}
                  {takesValue(rule.op) ? ' ' + rule.value : ''}
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </div>
    )
  }
  if (action.type === 'mailDraft') {
    return (
      <div className="studio-step">
        <small>{action.to ? 'To ' + action.to : 'Add a recipient later in Inbox.'}</small>
        <b>{action.subject}</b>
        <p style={{ whiteSpace: 'pre-wrap' }}>{action.body}</p>
      </div>
    )
  }
  return (
    <>
      <div className="studio-step">
        <b>{action.name}</b>
        <small>
          {action.listName} · {senders[action.provider]}
        </small>
        <time dateTime={action.start}>{campaignTime(action.start)}</time>
      </div>
      <CampaignEmails steps={action.steps} />
    </>
  )
}

export function CampaignApproval({
  review,
  busy,
  onSchedule,
  onClose,
}: {
  review: CampaignReview
  busy: boolean
  onSchedule: () => void
  onClose: () => void
}) {
  const [approved, setApproved] = useState(false)
  const { row, settings, listName } = review
  const { config, total } = row
  const blocked =
    settings.blocker ||
    (!settings.ready.includes(config.provider)
      ? 'Connect ' + senders[config.provider] + ' in Settings.'
      : '') ||
    (config.start <= Date.now() ? 'The scheduled time has passed. Edit the saved campaign draft.' : '') ||
    (!total ? 'No matching contacts have email consent. Review the list before scheduling.' : '')
  return (
    <div className="studio-box">
      <h3>Review campaign schedule</h3>
      <div className="studio-step">
        <b>{config.name}</b>
        <small>
          {listName} · {senders[config.provider]}
        </small>
        <time dateTime={new Date(config.start).toISOString()}>{campaignTime(config.start)}</time>
        <small>
          {total.toLocaleString()} eligible {total === 1 ? 'recipient' : 'recipients'} with email consent
        </small>
      </div>
      <p>Sample for Alex Kim. An unsubscribe link is added on delivery.</p>
      <CampaignEmails steps={config.steps} provider={config.provider} />
      {blocked && <p role="status">{blocked} The campaign draft is saved.</p>}
      <label className="check">
        <input
          type="checkbox"
          checked={approved}
          disabled={busy || !!blocked}
          onChange={(event) => setApproved(event.target.checked)}
        />
        I approve this audience, schedule and all {config.steps.length}{' '}
        {config.steps.length === 1 ? 'email' : 'emails'}.
      </label>
      <div className="actions">
        <button className="btn primary" disabled={busy || !!blocked || !approved} onClick={onSchedule}>
          Schedule campaign
        </button>
        <button className="btn" disabled={busy} onClick={onClose}>
          Keep as draft
        </button>
      </div>
    </div>
  )
}
