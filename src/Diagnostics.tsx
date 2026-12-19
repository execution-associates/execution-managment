import { useEffect, useState } from 'react'
import type { Effect } from 'effect'
import type { HttpClient } from 'effect/http'
import { Activity, Download, ExternalLink, Trash2 } from 'lucide-react'
import { CopyButton, Toggle } from './ui'
import { http, run, type ClientError } from './client'
import { DiagnosticsSummary } from './contracts'
import { resumeDiagnostics } from './diagnostics-usage'
import './diagnostics.css'

export { useDiagnostics } from './diagnostics-usage'

type Module = DiagnosticsSummary['modules'][number]

// The issue form opens empty apart from this fixed text. The administrator pastes the report
// and submits it personally, so nothing leaves the installation by following the link.
const issueUrl =
  'https://github.com/execution-associates/execution-managment/issues/new?' +
  new URLSearchParams({
    title: 'Diagnostics report',
    body: 'What happened?\n\n\nDiagnostics report (paste the copied report between the marks):\n\n```json\n\n```\n',
  })

const sampleModules: Module[] = [
  ['Overview', 148, 0, 41, 0],
  ['Pipeline', 96, 1, 30, 0],
  ['Contacts', 71, 0, 18, 0],
  ['Inbox', 64, 2, 22, 1],
  ['Calendar', 38, 0, 9, 0],
  ['Workflows', 17, 1, 6, 0],
].map(([section, views, errors, views7, errors7]) => ({ section, views, errors, views7, errors7 }) as Module)

function sample(enabled: boolean, share: boolean): DiagnosticsSummary {
  const modules = enabled ? sampleModules : []
  return {
    enabled,
    share: enabled && share,
    collector: 'diagnostics.example.org',
    days: 30,
    modules,
    report: {
      report: 'execution-managment-diagnostics',
      schema: 1,
      generated: new Date().toISOString().slice(0, 10),
      days: 30,
      recording: enabled,
      modules: Object.fromEntries(modules.map(({ section, ...counts }) => [section, counts])),
    },
    shared: enabled
      ? {
          v: 1,
          day: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10),
          counts: { view: { Overview: 5, Pipeline: 1, Inbox: 1 }, error: { Inbox: 1 } },
        }
      : null,
  }
}

export default function Diagnostics({ demo }: { demo: boolean }) {
  const [loaded, setLoaded] = useState<DiagnosticsSummary | null>(null)
  const [preview, setPreview] = useState({ enabled: true, share: false })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const data = demo ? sample(preview.enabled, preview.share) : loaded

  useEffect(() => {
    if (demo) return
    let current = true
    void run(http.get(DiagnosticsSummary, 'diagnostics'))
      .then((result) => current && setLoaded(result))
      .catch((reason: Error) => current && setError(reason.message))
    return () => {
      current = false
    }
  }, [demo])

  async function change(
    request: Effect.Effect<DiagnosticsSummary, ClientError, HttpClient.HttpClient>,
  ) {
    setBusy(true)
    setError('')
    try {
      const result = await run(request)
      setLoaded(result)
      if (result.enabled) resumeDiagnostics()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The change could not be saved.')
    } finally {
      setBusy(false)
    }
  }
  function configure(next: { enabled?: boolean; share?: boolean }) {
    if (demo) setPreview((previous) => ({ ...previous, ...next }))
    else void change(http.post(DiagnosticsSummary, 'diagnostics/settings', next))
  }
  function clear() {
    setConfirming(false)
    if (!demo) void change(http.delete(DiagnosticsSummary, 'diagnostics'))
  }

  if (!data) {
    return (
      <section className="card inset stack diagnostics" aria-label="Diagnostics">
        <div className="row">
          <Activity size={19} />
          <h2>Diagnostics</h2>
        </div>
        <p className={error ? 'diag-error' : 'diag-note'} role={error ? 'alert' : undefined}>
          {error || 'Loading…'}
        </p>
      </section>
    )
  }

  const report = JSON.stringify(data.report, null, 2)
  const used = data.modules.filter((entry) => entry.views || entry.errors)
  const most = Math.max(1, ...used.map((entry) => entry.views))
  return (
    <section className="card inset stack diagnostics" aria-label="Diagnostics">
      <div className="row">
        <Activity size={19} />
        <h2>Diagnostics</h2>
        <span className="pill push">
          {!data.enabled ? 'Off' : data.share ? 'Sharing daily totals' : 'Stored here only'}
        </span>
      </div>
      <p className="diag-note">
        Counts how often each module is opened and how many unexpected errors happen in it, as daily totals
        for the whole workspace. It never records who did what, customer records, messages, prompts, page
        addresses or error text. Counts stay in this installation and are removed after 35 days.
      </p>
      <div className="diag-options">
        <Toggle
          checked={data.enabled}
          onChange={(enabled) => !busy && configure({ enabled })}
          label="Record module usage and error counts on this installation"
        />
        <label className="check">
          <input
            type="checkbox"
            checked={data.share}
            disabled={busy || !data.enabled || !data.collector}
            onChange={(event) => configure({ share: event.target.checked })}
          />
          {data.collector
            ? 'Send rounded daily totals to ' + data.collector
            : 'Send rounded daily totals to your own collector (set DIAGNOSTICS_URL on the server first)'}
        </label>
      </div>
      {error && (
        <p className="diag-error" role="alert">
          {error}
        </p>
      )}
      {used.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Module</th>
                <th className="diag-number">Opened, {data.days} days</th>
                <th aria-hidden="true" />
                <th className="diag-number">Opened, 7 days</th>
                <th className="diag-number">Errors, {data.days} days</th>
                <th className="diag-number">Errors, 7 days</th>
              </tr>
            </thead>
            <tbody>
              {used.map((entry) => (
                <tr key={entry.section}>
                  <td>{entry.section}</td>
                  <td className="diag-number">{entry.views.toLocaleString()}</td>
                  <td aria-hidden="true">
                    <span className="diag-bar">
                      <span style={{ width: (entry.views / most) * 100 + '%' }} />
                    </span>
                  </td>
                  <td className="diag-number">{entry.views7.toLocaleString()}</td>
                  <td className={'diag-number' + (entry.errors ? ' diag-errors' : '')}>
                    {entry.errors.toLocaleString()}
                  </td>
                  <td className={'diag-number' + (entry.errors7 ? ' diag-errors' : '')}>
                    {entry.errors7.toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="empty">
          {data.enabled ? 'No activity has been counted yet.' : 'Recording is off. No counts are kept.'}
        </div>
      )}
      <div className="stack">
        <h3>Report</h3>
        <p className="diag-note">
          This is the complete report. It is sent nowhere unless you copy or download it and share it
          yourself, for example when you report a problem.
        </p>
        <pre tabIndex={0} aria-label="Diagnostics report">
          {report}
        </pre>
        <div className="actions">
          <CopyButton value={report} label="Copy report" />
          <button
            type="button"
            className="btn small"
            onClick={() => {
              const url = URL.createObjectURL(new Blob([report + '\n'], { type: 'application/json' }))
              const link = document.createElement('a')
              link.href = url
              link.download = 'diagnostics-report.json'
              link.click()
              setTimeout(() => URL.revokeObjectURL(url), 1000)
            }}
          >
            <Download size={15} /> Download
          </button>
          <a className="btn small" href={issueUrl} target="_blank" rel="noopener noreferrer">
            <ExternalLink size={15} /> Open a GitHub issue
          </a>
          {confirming ? (
            <>
              <button type="button" className="btn small" onClick={clear}>
                Delete all counts
              </button>
              <button type="button" className="btn small" onClick={() => setConfirming(false)}>
                Keep
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn small"
              disabled={busy || !used.length}
              onClick={() => setConfirming(true)}
            >
              <Trash2 size={15} /> Clear counts
            </button>
          )}
        </div>
        <p className="diag-note">
          The GitHub link opens an empty issue form. Paste the report there if you want to include it.
        </p>
      </div>
      <details>
        <summary>What sharing sends</summary>
        <p className="diag-note">
          When sharing is on, the server sends one message a day for the previous day to the collector named
          above. Each count is rounded down to a step between 1 and 10,000. The message carries no
          installation name, address or identifier. A delivery that fails is dropped.
        </p>
        <pre tabIndex={0} aria-label="Example of a shared message">
          {data.shared ? JSON.stringify(data.shared, null, 2) : 'No completed day has counts yet.'}
        </pre>
      </details>
    </section>
  )
}
