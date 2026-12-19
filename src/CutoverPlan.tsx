import { areas, choices, holdDeals, type Choice, type Plan } from './cutover'

type Props = { plan: Plan; update: (plan: Plan) => void; locked: boolean; deals: boolean }
export function CutoverPlan({ plan, update, locked, deals }: Props) {
  function preset(value: Choice) {
    update({ ...plan, decisions: Object.fromEntries(areas.map(({ id }) => [id, value])) })
  }
  return (
    <div className="imp-card">
      <h3>What would you keep if you could start over?</h3>
      <p>Optional. Pick a starting point or decide line by line. You can leave any question for later.</p>
      <div className="imp-guide-actions">
        <button type="button" disabled={locked} className="btn small" onClick={() => preset('keep')}>
          Keep all
        </button>
        <button type="button" disabled={locked} className="btn small" onClick={() => preset('change')}>
          Redesign all
        </button>
        <button type="button" disabled={locked} className="btn small" onClick={() => preset('drop')}>
          Records only
        </button>
        <button type="button" disabled={locked} className="btn small" onClick={() => preset('ask')}>
          Reset choices
        </button>
      </div>
      {locked && (
        <p className="imp-hint">
          This import has started. Its choices stay fixed while you resume. You can still add planning notes.
        </p>
      )}
      <div className="cutover-areas">
        {areas.map(({ id, name, example }) => (
          <div key={id} className="cutover-row">
            <label htmlFor={'cutover-' + id}>{name}</label>
            <select
              id={'cutover-' + id}
              disabled={locked}
              value={plan.decisions[id] ?? 'ask'}
              onChange={(e) =>
                update({ ...plan, decisions: { ...plan.decisions, [id]: e.target.value as Choice } })
              }
            >
              {Object.entries(choices).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <input
              aria-label={name + ' notes'}
              placeholder={example}
              value={plan.notes[id] ?? ''}
              maxLength={160}
              onChange={(e) => update({ ...plan, notes: { ...plan.notes, [id]: e.target.value } })}
            />
          </div>
        ))}
      </div>
      <p className="imp-hint">
        These choices guide the plan. Names, automations, bots and handoffs still need review and setup.{' '}
        {deals &&
          (holdDeals(plan)
            ? 'Deals will go to Imported for sorting. Source stages will be left out.'
            : 'You can approve creating stages when you map deals.')}
      </p>
      <label className="field">
        <span>What did your tools force you to do?</span>
        <textarea
          rows={2}
          maxLength={400}
          value={plan.workarounds}
          placeholder="We copied deals to a second pipeline just to send a reminder."
          onChange={(e) => update({ ...plan, workarounds: e.target.value })}
        />
      </label>
      <label className="field">
        <span>How would you like it to work instead?</span>
        <textarea
          rows={2}
          maxLength={400}
          value={plan.goals}
          placeholder="Keep one deal and remind the owner if nobody replies in two days."
          onChange={(e) => update({ ...plan, goals: e.target.value })}
        />
      </label>
      <p className="imp-hint">
        Notes stay in this window until you share the prompt. Copy the plan before closing if you want to keep
        the notes.
      </p>
    </div>
  )
}

export function PlanReview({ plan }: { plan: Plan }) {
  return (
    <div className="imp-card cutover-review">
      <h3>Your cutover plan</h3>
      <dl className="imp-summary">
        {areas.map(({ id, name }) => (
          <div className="imp-summary-row" key={id}>
            <dt>{name}</dt>
            <dd>
              {choices[plan.decisions[id] ?? 'ask']}
              {plan.notes[id]?.trim() && ' · ' + plan.notes[id]}
            </dd>
          </div>
        ))}
        {plan.workarounds.trim() && (
          <div className="imp-summary-row">
            <dt>Workarounds to avoid</dt>
            <dd>{plan.workarounds}</dd>
          </div>
        )}
        {plan.goals.trim() && (
          <div className="imp-summary-row">
            <dt>Desired outcome</dt>
            <dd>{plan.goals}</dd>
          </div>
        )}
      </dl>
      <p className="imp-hint">
        Import creates the records and approved stages listed above. Use the plan after import to review any
        other changes with your agent.
      </p>
    </div>
  )
}

export function TransitionNotice({
  finalPass = false,
  completed = false,
}: {
  finalPass?: boolean
  completed?: boolean
}) {
  return (
    <div className="cutover-transition">
      <h4>
        {finalPass
          ? completed
            ? 'Verify before switching off the old CRM'
            : 'Final import · new records only'
          : completed
            ? 'Keep the old CRM available until the final import'
            : 'Keep working while you move'}
      </h4>
      {!finalPass && (
        <p>
          Keep adding contacts and deals in the old CRM. Wait to create, rename or change fields, stages,
          automations and chatbots until the move is complete. Keep follow-ups active in only one system.
        </p>
      )}
      <ol>
        {finalPass && completed ? (
          <li>Confirm new leads are going to the new CRM and keep a backup of the old one.</li>
        ) : (
          <>
            <li>
              Pick a cutoff time. Pause old entries and capture any incoming leads during the switch. Back up
              the old CRM.
            </li>
            <li>
              Run a final import with a fresh export or API read. Use the same source, record IDs and field
              mappings.
            </li>
          </>
        )}
        <li>
          Compare totals and spot-check linked deals. Review skipped records and errors, then test forms,
          routing and follow-ups before switching off the old CRM.
        </li>
      </ol>
      <p>
        <strong>Existing records stay unchanged.</strong> Reconcile edits, stage moves, deletions and opt-outs
        separately before enabling any messages.
      </p>
      {!finalPass && completed && (
        <p>
          Return to Import contacts on this browser for the final import. Save any issues and your plan before
          closing.
        </p>
      )}
    </div>
  )
}
