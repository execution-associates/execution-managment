import { useEffect, useState } from 'react'
import DealReviews from './DealReviews'
import { ArrowUpRight, ChevronRight, Hourglass, RefreshCw } from 'lucide-react'
import { Schema } from 'effect'
import { type PageProps, Rule } from '../model'
import { http, run } from '../client'
import { Ok, OperationsAnalysis, StageSamples } from '../contracts'
import { CopyButton } from '../ui'
import { clientNames, useDraft } from '../use-draft'
import { previewAutomation } from '../workflow-template'
import {
  day,
  defaults,
  localQuestion,
  localOperations,
  operationsPrompt,
  parseQuery,
  ranked,
  reminder,
  reminderText,
  windows,
  type Analysis,
  type Question,
  type StageSample,
  type StageStats,
} from './operations'
import './reports.css'
import './operations.css'

type Props = Pick<PageProps, 'save' | 'data' | 'demo' | 'go' | 'refresh'>
const path = 'reports/operations'
const sameRule = Schema.toEquivalence(Rule)
const cash = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
const date = (n: number) =>
  new Date(n).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
const problem = (e: unknown) => (e instanceof Error ? e.message : 'Could not load this analysis.')
function Payments({ report, days, go }: { report: Analysis; days: number; go: Props['go'] }) {
  const { current, previous, difference, volume, size } = report.payments
  const max = Math.max(current.paid, previous.paid, 1)
  const comparable = previous.count && current.count
  return (
    <section className="rp-card ops-money">
      <header>
        <h3>Paid checkouts</h3>
        <button className="btn small" onClick={() => go('Payments')}>
          Payments <ArrowUpRight size={14} />
        </button>
      </header>
      <div className="ops-total">{cash(current.paid)}</div>
      <strong>
        {difference > 0 ? 'Up ' : difference < 0 ? 'Down ' : 'No change · '}
        {cash(Math.abs(difference))} from the previous {days} days
      </strong>
      {[current, previous].map((r, i) => (
        <div key={i} className="stack">
          <div className="ops-line">
            <span>
              {i ? 'Previous' : 'Last'} {days} days
            </span>
            <b>{cash(r.paid)}</b>
          </div>
          <div className="ops-meter">
            <div
              style={{ width: (r.paid / max) * 100 + '%', background: i ? 'var(--muted)' : 'var(--gold)' }}
            />
          </div>
          <small>
            {r.count} paid · {r.count ? cash(r.paid / r.count) : '—'} average · {r.pending} pending ·{' '}
            {r.failed} failed or expired
          </small>
        </div>
      ))}
      <div className="rp-note">
        {comparable ? (
          <>
            <strong>
              {Math.abs(volume) > Math.abs(size)
                ? 'Payment count had the bigger effect.'
                : Math.abs(volume) < Math.abs(size)
                  ? 'Average payment had the bigger effect.'
                  : 'Both factors had equal impact.'}
            </strong>
            <p>
              Count contributed {cash(volume)} at the prior average. The change in average contributed{' '}
              {cash(size)} at the current count.
            </p>
            <details>
              <summary>Check the math</summary>
              <p>
                ({current.count} − {previous.count}) × {cash(previous.paid / previous.count)} = {cash(volume)}
              </p>
              <p>
                {current.count} × ({cash(current.paid / current.count)} −{' '}
                {cash(previous.paid / previous.count)}) = {cash(size)}
              </p>
              <small>Computed before rounding.</small>
            </details>
          </>
        ) : (
          <p>At least one window has no paid checkouts. There is no comparable average yet.</p>
        )}
      </div>
      <small>
        Grouped by checkout creation time and current status. Recent checkouts have had less time to clear.
        These figures cannot establish a cause or show settlement dates.
      </small>
    </section>
  )
}
function Action({ stageId, days, data, save, go }: Props & { stageId: string; days: number }) {
  const stage = data.stages.find((s) => s.id === stageId)
  const [provider, setProvider] = useState<'slack' | 'mattermost'>('slack')
  const [body, write] = useState(reminderText)
  const [confirm, review] = useState<Rule>()
  const [created, remember] = useState<Rule>()
  const [busy, loading] = useState(false)
  const [error, fail] = useState('')
  const similar = data.rules.filter(
    (r) =>
      r.stageId === stageId &&
      r.trigger === 'deal.stage_changed' &&
      !r.excludeStage &&
      r.channel === 'chat' &&
      r.provider === provider,
  )
  if (!stage || stage.outcome !== 'open') return <p>This stage has changed. Refresh the workspace.</p>
  const preview =
    confirm &&
    previewAutomation(
      confirm,
      undefined,
      {
        id: 'example-42',
        title: 'Example',
        ownerId: '',
        contactId: '',
        stageId,
        value: 1500,
        notes: '',
        updatedAt: '',
      },
      { stageName: stage.name },
    )
  function draft() {
    try {
      review(reminder(stageId, stage!.name, days, provider, body))
      fail('')
    } catch (e) {
      fail(problem(e))
    }
  }
  async function commit() {
    if (!confirm || busy || similar.length) return
    loading(true)
    try {
      if (await save({ rules: [...data.rules, confirm] })) {
        remember(confirm)
        review(undefined)
        fail('')
      } else fail('Could not save. Refresh to check for changes.')
    } finally {
      loading(false)
    }
  }
  async function undo() {
    if (!created || busy) return
    const original = data.rules.find((r) => r.id === created.id)
    if (!original || original.enabled || !sameRule(original, created)) {
      fail('The draft changed. Review it in Workflows.')
      return
    }
    loading(true)
    try {
      if (await save({ rules: data.rules.filter((r) => r.id !== created.id) })) {
        remember(undefined)
        fail('')
      } else fail('Could not remove the draft. Check Workflows.')
    } finally {
      loading(false)
    }
  }
  return (
    <div className="ops-action stack">
      <h4>Prevent another stalled handoff</h4>
      <p>
        For future moves into <b>{stage.name}</b>, remind the team after {days} days if the deal is still
        there. This skips deals already here and deals created directly in this stage. No customer messages.
      </p>
      {created ? (
        <>
          <strong>Saved paused. No messages sent.</strong>
          <div className="actions">
            <button
              className="btn primary"
              disabled={busy}
              onClick={() => go('Workflows', 'rule:' + created.id)}
            >
              Review workflow
            </button>
            <button className="btn" disabled={busy} onClick={() => void undo()}>
              Undo draft
            </button>
          </div>
        </>
      ) : (
        <>
          <label>
            Team destination
            <select
              disabled={busy}
              value={provider}
              onChange={(e) => {
                setProvider(e.target.value as typeof provider)
                review(undefined)
                fail('')
              }}
            >
              <option value="slack">Slack</option>
              <option value="mattermost">Mattermost</option>
            </select>
          </label>
          {similar.length ? (
            <>
              <p>
                A team reminder for this stage and provider already exists. Check it before adding another.
              </p>
              {similar.map((r) => (
                <button key={r.id} className="btn" onClick={() => go('Workflows', 'rule:' + r.id)}>
                  {r.name} · {r.enabled ? 'Enabled' : 'Paused'}
                </button>
              ))}
            </>
          ) : (
            <>
              <label>
                Internal message
                <textarea
                  rows={3}
                  value={body}
                  disabled={busy}
                  onChange={(e) => {
                    write(e.target.value)
                    review(undefined)
                  }}
                />
              </label>
              {!confirm ? (
                <button className="btn" onClick={draft}>
                  Preview team reminder
                </button>
              ) : (
                <>
                  <div className="rp-note">
                    <strong>
                      Example only · {provider} · day {days}
                    </strong>
                    <p>{preview?.body}</p>
                  </div>
                  <small>
                    Connect the provider and verify delivery settings in Workflows before enabling.
                  </small>
                  <button
                    className="btn primary"
                    disabled={busy || !preview?.eligible}
                    onClick={() => void commit()}
                  >
                    Save paused workflow
                  </button>
                  {!preview?.eligible && <p role="alert">{preview?.reason}</p>}
                </>
              )}
            </>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
function Evidence({ s, q, ...props }: Props & { s: StageStats; q: Question }) {
  const [rows, set] = useState<StageSample[]>()
  const [error, fail] = useState('')
  const { data, demo, go } = props
  useEffect(() => {
    const controller = new AbortController()
    if (demo) {
      set(
        data.deals
          .filter((d) => d.stageId === s.stageId && Date.parse(d.updatedAt) <= Date.now() - q.quiet * day)
          .sort((a, b) => b.value - a.value)
          .slice(0, 20)
          .map((d) => ({ ...d, since: Date.parse(d.updatedAt), measured: 0 })),
      )
    } else
      void run(
        http.post(
          StageSamples,
          path,
          { action: 'sample', query: q, stageId: s.stageId },
          controller.signal,
        ),
      )
        .then((rows) => set(rows))
        .catch((e) => {
          if (!controller.signal.aborted) fail(problem(e))
        })
    return () => controller.abort()
  }, [s.stageId, demo, data, q])
  return (
    <div className="stack">
      <small>
        {s.tracked} of {s.total} open deals have measured entry times.{' '}
        {s.exits
          ? s.exits +
            ' completed visits in the last ' +
            q.days +
            ' days averaged ' +
            s.meanDays!.toFixed(1) +
            ' days.'
          : 'No measured exits in this window.'}
      </small>
      {error ? (
        <p role="alert">{error}</p>
      ) : !rows ? (
        <p>Checking deals…</p>
      ) : rows.length ? (
        <DealReviews {...props} rows={rows} q={q} stageId={s.stageId} />
      ) : (
        <p>No matching deals remain.</p>
      )}
      <button className="btn small" onClick={() => go('Pipeline', s.stageId)}>
        Open full stage
      </button>
      <Action {...props} stageId={s.stageId} days={q.quiet} />
    </div>
  )
}
export default function Operations(props: Props & { chart?: (q: Question) => void }) {
  const { demo, data } = props
  const [question, ask] = useState('')
  const [query, change] = useState<Question>(defaults)
  const [report, set] = useState<Analysis>()
  const [selection, pick] = useState('')
  const [client, choose] = useState('')
  const ai = useDraft(!demo)
  const [working, busy] = useState(false)
  const [error, fail] = useState('')
  const [version, refresh] = useState(0)
  const [erase, confirm] = useState(false)
  const [json, paste] = useState('')
  useEffect(() => {
    const c = new AbortController()
    fail('')
    set(undefined)
    if (demo) set(localOperations(data, query, Date.now()))
    else
      void run(http.post(OperationsAnalysis, path, { action: 'analyze', query }, c.signal))
        .then((v) => {
          if (!c.signal.aborted) set(v)
        })
        .catch((e) => {
          if (!c.signal.aborted) fail(problem(e))
        })
    return () => c.abort()
  }, [query, version, demo])
  function apply(q: Question) {
    change(q)
    pick('')
    confirm(false)
  }
  async function submit(external = false) {
    busy(true)
    fail('')
    try {
      apply(
        external
          ? parseQuery(json)
          : client
            ? parseQuery(JSON.stringify((await ai.ask(client, 'operations', question)).query))
            : localQuestion(question),
      )
    } catch (e) {
      fail(external ? 'Paste the complete query JSON.' : problem(e))
    } finally {
      busy(false)
    }
  }
  async function timing(action: 'start' | 'erase') {
    busy(true)
    fail('')
    try {
      await run(http.post(Ok, path, { action, confirm: erase }))
      confirm(false)
      refresh((v) => v + 1)
    } catch (e) {
      fail(problem(e))
    } finally {
      busy(false)
    }
  }
  const stages = ranked(report?.stages || [], query.rank)
  const stageLabel = (s: StageStats) => {
    const stage = data.stages.find((t) => t.id === s.stageId)
    return [data.pipelines.find((p) => p.id === stage?.pipelineId)?.name, stage?.name || 'Unknown stage']
      .filter(Boolean)
      .join(' / ')
  }
  const candidates = stages.filter((s) => s.aged + s.quiet > 0)
  const total = candidates.reduce((n, s) => n + s.agedValue + s.quietValue, 0)
  return (
    <div className="ops stack">
      <div className="ops-head stack">
        <div className="actions">
          {['Why did payments change over 30 days?', 'Where are deals stuck for 14 days?'].map((p) => (
            <button
              disabled={working}
              key={p}
              className="btn small"
              onClick={() => {
                ask(p)
                apply(localQuestion(p))
              }}
            >
              {p}
            </button>
          ))}
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
          className="stack"
        >
          <label>
            Ask about your business
            <input
              value={question}
              maxLength={800}
              disabled={working}
              onChange={(e) => ask(e.target.value)}
              placeholder="Which stages have the most quiet deals?"
            />
          </label>
          <div className="actions">
            <select
              aria-label="Question interpreter"
              value={client}
              onChange={(e) => choose(e.target.value)}
              disabled={working}
            >
              <option value="">Local analysis</option>
              {ai.clients.map((k) => (
                <option key={k} value={k}>
                  {clientNames[k]}
                </option>
              ))}
            </select>
            <button className="btn primary" disabled={!question.trim() || working}>
              Analyze
            </button>
            {working && client && (
              <button className="btn" type="button" onClick={ai.cancel}>
                Cancel
              </button>
            )}
          </div>
        </form>
        <small>
          {client
            ? 'Only your question and the query format go to the model. Omit client details.'
            : 'Local analysis uses no AI service. Choose a connected model for more flexible wording.'}{' '}
          The CRM calculates every figure.
        </small>
        <details>
          <summary>Use an external agent</summary>
          <div className="stack">
            <CopyButton value={operationsPrompt + '\nRequest: ' + question} label="Copy analysis prompt" />
            <label>
              Query JSON
              <textarea value={json} onChange={(e) => paste(e.target.value)} maxLength={1200} />
            </label>
            <button className="btn" disabled={working || !json.trim()} onClick={() => void submit(true)}>
              Run query
            </button>
          </div>
        </details>
      </div>
      <div className="ops-options">
        <label>
          Show
          <select
            value={query.topic}
            onChange={(e) => apply({ ...query, topic: e.target.value as Question['topic'] })}
          >
            <option value="both">Both</option>
            <option value="payments">Payments</option>
            <option value="pipeline">Pipeline</option>
          </select>
        </label>
        <label>
          Compare
          <select value={query.days} onChange={(e) => apply({ ...query, days: Number(e.target.value) })}>
            {windows.map((d) => (
              <option key={d} value={d}>
                {d} days
              </option>
            ))}
          </select>
        </label>
        <label>
          Flag after
          <select value={query.quiet} onChange={(e) => apply({ ...query, quiet: Number(e.target.value) })}>
            {windows.map((d) => (
              <option key={d} value={d}>
                {d} days
              </option>
            ))}
          </select>
        </label>
        <label>
          Rank by
          <select
            value={query.rank}
            onChange={(e) => apply({ ...query, rank: e.target.value as Question['rank'] })}
          >
            <option value="value">Value</option>
            <option value="count">Count</option>
          </select>
        </label>
      </div>
      {error && <p role="alert">{error}</p>}
      {report ? (
        <>
          <div className="actions">
            <small>As of {new Date(report.now).toLocaleString()}</small>
            <button className="btn small" onClick={() => refresh((v) => v + 1)}>
              <RefreshCw size={14} />
              Recheck
            </button>
          </div>
          <div className={query.topic === 'both' ? 'rp-grid' : 'stack'}>
            {query.topic !== 'pipeline' && <Payments report={report} days={query.days} go={props.go} />}
            {query.topic !== 'payments' && (
              <section className="rp-card">
                <header>
                  <h3>Pipeline to review</h3>
                  {props.chart && (
                    <button className="btn small" onClick={() => props.chart?.(query)}>
                      Chart flagged deals
                    </button>
                  )}
                </header>
                <div className="ops-total">{cash(total)}</div>
                <strong>
                  {candidates.reduce((n, s) => n + s.aged + s.quiet, 0)} flagged across {candidates.length}{' '}
                  {candidates.length === 1 ? 'stage' : 'stages'}
                </strong>
                <small>
                  Measured deals have spent at least {query.quiet} days in stage. Quiet deals lack a recorded
                  entry and haven’t been updated for that long. Flagged value sums these open deals.
                </small>
                {!!candidates.length && (
                  <p>
                    Start with <b>{stageLabel(candidates[0])}</b>. Review up to 20 deals per stage, largest
                    first.
                  </p>
                )}
                {candidates.map((s) => (
                  <div className="stack" key={s.stageId}>
                    <button
                      className="ops-stage"
                      aria-expanded={selection === s.stageId}
                      onClick={() => pick(s.stageId === selection ? '' : s.stageId)}
                    >
                      <span>
                        <strong>{stageLabel(s)}</strong>
                        <small>
                          {s.aged} measured · {s.quiet} quiet · {s.total} open
                        </small>
                      </span>
                      <b>{cash(s.agedValue + s.quietValue)}</b>
                      <ChevronRight size={17} />
                    </button>
                    {s.stageId === selection && <Evidence {...props} q={query} s={s} />}
                  </div>
                ))}
                {report.stages.some((s) => s.exits > 0) && (
                  <details>
                    <summary>Completed visits in open stages</summary>
                    {report.stages
                      .filter((s) => s.exits)
                      .map((s) => (
                        <p key={s.stageId}>
                          {stageLabel(s)} · {s.exits} visits · {s.meanDays?.toFixed(1)} days average
                        </p>
                      ))}
                  </details>
                )}
                <div className="ops-action stack">
                  <h4>
                    <Hourglass size={16} /> Stage timing
                  </h4>
                  <small>
                    {report.started ? 'Recording since ' + date(report.started) + '. ' : 'Off by default. '}
                    Tracks future stage entries and exits across the workspace. Stores only deal and stage IDs
                    and times. Imports have no assumed history.
                  </small>
                  {demo ? (
                    <small>Available on a connected workspace.</small>
                  ) : !report.started ? (
                    <button className="btn" disabled={working} onClick={() => void timing('start')}>
                      Start measuring stages
                    </button>
                  ) : erase ? (
                    <>
                      <p>
                        Stop tracking and delete timing history for everyone? Deals and workflows stay in
                        place.
                      </p>
                      <div className="actions">
                        <button disabled={working} className="btn" onClick={() => confirm(false)}>
                          Cancel
                        </button>
                        <button disabled={working} className="btn" onClick={() => void timing('erase')}>
                          Stop and erase history
                        </button>
                      </div>
                    </>
                  ) : (
                    <button className="btn" onClick={() => confirm(true)}>
                      Manage tracking
                    </button>
                  )}
                </div>
              </section>
            )}
          </div>
        </>
      ) : (
        !error && <p>Checking current totals…</p>
      )}
    </div>
  )
}
