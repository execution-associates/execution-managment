import { useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import type { PageProps } from '../model'
import { http, run } from '../client'
import { ReviewResult, StageVisits } from '../contracts'
import { day, type Question, type StageSample } from './operations'

const path = 'reports/operations'
const date = (n: number) =>
  new Date(n).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
type Visit = { stageId: string; entered: number; exited: number | null }
type Props = Pick<PageProps, 'go' | 'demo' | 'data' | 'refresh'> & {
  rows: StageSample[]
  stageId: string
  q: Question
}
function nextDay() {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('-')
}
function History({ id, data }: { id: string; data: PageProps['data'] }) {
  const [visits, set] = useState<Visit[]>()
  const [error, fail] = useState('')
  const [loading, wait] = useState(false)
  async function read() {
    if (loading) return
    fail('')
    wait(true)
    try {
      set(await run(http.post(StageVisits, path, { action: 'history', dealId: id })))
    } catch {
      fail('Could not read stage history. Close and reopen to retry.')
    } finally {
      wait(false)
    }
  }
  return (
    <details
      className="ops-visits"
      onToggle={(e) => {
        if (e.currentTarget.open) void read()
      }}
    >
      <summary>Stage history</summary>
      {loading ? (
        <small>Reading visits…</small>
      ) : error ? (
        <small role="alert">{error}</small>
      ) : visits?.length ? (
        <ol>
          {visits.map((visit, index) => {
            const s = data.stages.find((stage) => stage.id === visit.stageId)
            const pipeline = data.pipelines.find((p) => p.id === s?.pipelineId)
            const elapsed = Math.max(0, (visit.exited ?? Date.now()) - visit.entered)
            return (
              <li key={index}>
                <strong>{[pipeline?.name, s?.name || 'Removed stage'].filter(Boolean).join(' / ')}</strong>
                <small>
                  {date(visit.entered)} – {visit.exited ? date(visit.exited) : 'now'} ·{' '}
                  {elapsed < day / 24
                    ? 'Under an hour'
                    : elapsed < day
                      ? Math.floor((elapsed * 24) / day) + 'h'
                      : (elapsed / day).toFixed(1) + ' days'}
                </small>
              </li>
            )
          })}
        </ol>
      ) : (
        <small>No measured visits.</small>
      )}
      {visits?.length === 25 && <small>Showing the 25 latest visits.</small>}
    </details>
  )
}
export default function DealReviews({ rows, stageId, q, go, demo, data, refresh }: Props) {
  const [checked, choose] = useState<string[]>([])
  const [due, schedule] = useState(nextDay)
  const [review, preview] = useState<StageSample[]>()
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [done, finish] = useState<{ created: number; existing: number; firstProject: string }>()
  const selected = rows.filter((row) => checked.includes(row.id))
  async function commit() {
    if (!review || busy || !due) return
    wait(true)
    fail('')
    try {
      const result = await run(
        http.post(ReviewResult, path, {
          action: 'review',
          stageId,
          query: q,
          selected: review,
          due,
          confirm: true,
        }),
      )
      finish(result)
      choose([])
      preview(undefined)
      await refresh()
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Could not create review tasks.')
    } finally {
      wait(false)
    }
  }
  return (
    <div className="stack">
      <div className="ops-evidence">
        {rows.map((row) => (
          <div key={row.id}>
            <div className="ops-row">
              {!demo && (
                <input
                  type="checkbox"
                  aria-label={'Select ' + row.title}
                  checked={checked.includes(row.id)}
                  disabled={busy || !!review}
                  onChange={(e) => {
                    choose(e.target.checked ? [...checked, row.id] : checked.filter((id) => id !== row.id))
                    finish(undefined)
                  }}
                />
              )}
              <button onClick={() => go('Pipeline', row.id)}>
                <span>
                  <b>{row.title}</b>
                  <small>
                    {row.measured ? 'Entered' : 'Last updated'} {date(row.since)}
                  </small>
                </span>
                <strong>{row.value.toLocaleString('en-US', { style: 'currency', currency: 'USD' })}</strong>
                <ArrowUpRight size={15} />
              </button>
            </div>
            {!!row.measured && !demo && <History id={row.id} data={data} />}
          </div>
        ))}
      </div>
      {!demo &&
        (review ? (
          <section className="ops-action stack">
            <h4>Review tasks for me</h4>
            <ul>
              {review.map((r) => (
                <li key={r.id}>{r.title}</li>
              ))}
            </ul>
            <label>
              Review due date
              <input type="date" value={due} onChange={(e) => schedule(e.target.value)} disabled={busy} />
            </label>
            <small>
              Creates or reuses one linked review project per deal. Skips your open tasks there. Project
              access follows team permissions. No workflows or messages will run.
            </small>
            <div className="actions">
              <button
                className="btn"
                disabled={busy}
                onClick={() => {
                  preview(undefined)
                  fail('')
                }}
              >
                Cancel
              </button>
              <button className="btn primary" disabled={busy || !due} onClick={() => void commit()}>
                Create review tasks
              </button>
            </div>
            {error && <p role="alert">{error}</p>}
          </section>
        ) : done ? (
          <div role="status" className="stack">
            <small>
              {done.created} {done.created === 1 ? 'task' : 'tasks'} created · {done.existing} already open
            </small>
            <button className="btn" onClick={() => go('Projects', done.firstProject)}>
              View projects
            </button>
          </div>
        ) : (
          <div className="actions">
            <button
              className="btn small"
              onClick={() => choose(selected.length === rows.length ? [] : rows.map((r) => r.id))}
            >
              {selected.length === rows.length ? 'Clear selection' : 'Select displayed deals'}
            </button>
            <button className="btn small" disabled={!selected.length} onClick={() => preview(selected)}>
              Plan review tasks ({selected.length})
            </button>
          </div>
        ))}
    </div>
  )
}
