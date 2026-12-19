import { useEffect, useState } from 'react'
import { FileSpreadsheet, Link2, Download } from 'lucide-react'
import { http, run, sendResponse } from '../client'
import {
  FileWriteResult,
  Ok,
  ReportFeedCreated,
  ReportFeeds,
} from '../contracts'
import { CopyButton } from '../ui'
import { hostedDemo } from '../AIConnections'
import { officeHref } from '../drive'
import { periods, type Card, type Row } from './spec'
import { csvDownload, editable, perSheet, workbook, type ResultSet } from './workbook'

type Feed = { id: string; card: Card; expires: number; ownerId: string; created: number }
type Created = { feed: Feed; token: string }
type Result = { card: Card; rows?: Row[] | string }
const message = (e: unknown) => (e instanceof Error ? e.message : 'Please try again.')
function definition(c: Card) {
  return [c.source, c.group, c.formula, c.format, periods[c.period ?? 'all']].join(' · ')
}
function FeedLinks({ feed }: { feed: Feed }) {
  const url = location.origin + '/api/report-data/' + feed.id
  return (
    <div className="stack">
      <strong>{feed.card.title}</strong>
      <small>
        {definition(feed.card)} · Expires {new Date(feed.expires).toLocaleDateString()}
      </small>
      <div className="actions">
        <CopyButton label="Copy CSV URL" value={url + '.csv'} />
        <CopyButton label="Copy JSON URL" value={url + '.json'} />
        <CopyButton
          label="Copy setup prompt"
          value={
            'Help me connect one read-only CRM report to my reporting tool. Ask which tool and where refresh should run. CSV feed ' +
            url +
            '.csv or JSON ' +
            url +
            '.json returns Group and Result. Guide me to enter the key privately in the credential store, never in chat, query text, logs or URLs. For Power Query use Basic authentication at this exact URL with username report. For scripts use a Bearer header. For Tableau or warehouse ingestion use scripts/report-sync.mjs with REPORT_FEED_URL and REPORT_FEED_KEY from the environment, a dedicated CSV path, and get permission before scheduling or modifying any data. Confirm a sample number with me before relying on it.'
          }
        />
      </div>
      <details>
        <summary>Show URLs</summary>
        <code>{url}.csv</code>
        <br />
        <code>{url}.json</code>
      </details>
    </div>
  )
}
function Connections({ card }: { card?: Card }) {
  const [feeds, list] = useState<Feed[]>([])
  const [issued, reveal] = useState<Created>()
  const [days, term] = useState(30)
  const [busy, working] = useState(true)
  const [error, fail] = useState('')
  const [approve, check] = useState('')
  const [confirm, revoke] = useState('')
  const signature = JSON.stringify(card)
  useEffect(() => {
    const controller = new AbortController()
    void run(http.get(ReportFeeds, 'reports/feeds', controller.signal))
      .then((value) => list(value.feeds))
      .catch((e) => {
        if (!controller.signal.aborted) fail(message(e))
      })
      .finally(() => working(false))
    return () => controller.abort()
  }, [])
  async function apply(id?: string) {
    if (!id && (!card || signature !== approve)) return
    working(true)
    fail('')
    try {
      if (id) {
        await run(http.post(Ok, 'reports/feeds', { action: 'revoke', id }))
        list((current) => current.filter((f) => f.id !== id))
        if (issued?.feed.id === id) reveal(undefined)
        revoke('')
      } else {
        const result = await run(
          http.post(ReportFeedCreated, 'reports/feeds', { action: 'create', card, days }),
        )
        reveal(result)
        check('')
        list((current) => [result.feed, ...current])
      }
    } catch (e) {
      fail(message(e))
    } finally {
      working(false)
    }
  }
  return (
    <>
      <div className="rp-card">
        <h3>
          <Link2 size={17} /> Connect a reporting tool
        </h3>
        <p>
          Refresh one chart through a read-only URL. For Excel or Power BI, choose From Web, paste the CSV URL
          and select Basic authentication. Use the username <code>report</code> and the generated key as the
          password. For a script, send the key as a Bearer token.
        </p>
        <small>
          Apply Basic credentials only to the specific feed URL. Never put the key in a URL, chat, query or
          workbook. Tools that require a database need a separate sync step.
        </small>
        {issued ? (
          <div className="rp-note stack">
            <FeedLinks feed={issued.feed} />
            <strong>Save this key now. It appears only once.</strong>
            <div className="actions">
              <CopyButton label="Copy reporting key" value={issued.token} />
              <button className="btn small" onClick={() => reveal(undefined)}>
                Hide key
              </button>
            </div>
            <details>
              <summary>Reveal for manual copy</summary>
              <code>{issued.token}</code>
            </details>
          </div>
        ) : (
          card && (
            <>
              <strong>{card.title}</strong>
              <small>{definition(card)}</small>
              <label>
                Access duration
                <select value={days} onChange={(e) => term(Number(e.target.value))}>
                  {[7, 30, 90].map((n) => (
                    <option value={n} key={n}>
                      {n} days
                    </option>
                  ))}
                </select>
              </label>
              <label className="rp-confirm">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={approve === signature}
                  onChange={(e) => check(e.target.checked ? signature : '')}
                />
                <span>
                  I understand anyone with this key and URL can read future group labels and results for this
                  definition
                  {card.group === 'owner'
                    ? ' including staff names'
                    : card.group === 'company'
                      ? ' including company names'
                      : ''}
                  . Editing or removing a chart leaves this connection unchanged until revoked.
                </span>
              </label>
              <div>
                <button
                  className="btn primary"
                  disabled={busy || approve !== signature}
                  onClick={() => void apply()}
                >
                  Create read-only connection
                </button>
              </div>
            </>
          )
        )}
        {error && <p role="alert">{error}</p>}
      </div>
      <h3>Reporting connections ({feeds.length})</h3>
      {feeds.map((f) => (
        <article key={f.id} className="rp-card">
          <FeedLinks feed={f} />
          <small>
            Created {new Date(f.created).toLocaleString()} · {f.id.slice(0, 8)}
          </small>
          <div className="actions">
            {confirm === f.id ? (
              <>
                <button disabled={busy} className="btn" onClick={() => revoke('')}>
                  Cancel
                </button>
                <button className="btn primary" disabled={busy} onClick={() => void apply(f.id)}>
                  Confirm revoke
                </button>
              </>
            ) : (
              <button className="btn small" disabled={busy} onClick={() => revoke(f.id)}>
                Revoke access
              </button>
            )}
          </div>
        </article>
      ))}
    </>
  )
}
export default function ExportPanel({
  results,
  demo,
  refresh,
}: {
  results: Result[]
  demo: boolean
  refresh: () => Promise<void>
}) {
  const [index, choose] = useState(0)
  const [page, part] = useState(0)
  const [busy, working] = useState(false)
  const [file, created] = useState('')
  const [error, fail] = useState('')
  const current = results[index]
  const all = results.filter((r): r is ResultSet => Array.isArray(r.rows))
  const ready = all.find((r) => r === current)
  function download(make: () => File) {
    try {
      const item = make()
      const a = document.createElement('a')
      a.href = URL.createObjectURL(item)
      a.download = item.name
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 3000)
      fail('')
    } catch (e) {
      fail(message(e))
    }
  }
  async function save() {
    if (!ready || demo) return
    working(true)
    created('')
    fail('')
    try {
      const body = new FormData()
      body.append('file', editable(ready, page))
      body.append('shared', 'false')
      const stored = await run(
        sendResponse(
          FileWriteResult,
          '/api/files',
          { method: 'POST', body },
          'Could not create spreadsheet.',
        ),
      )
      created(stored.file.id)
      await refresh()
    } catch (e) {
      fail(message(e))
    } finally {
      working(false)
    }
  }
  return (
    <>
      {current && (
        <>
          <label>
            Choose chart
            <select
              disabled={busy}
              value={index}
              onChange={(e) => {
                choose(Number(e.target.value))
                part(0)
                created('')
                fail('')
              }}
            >
              {results.map(({ card }, i) => (
                <option key={i} value={i}>
                  {i + 1}. {card.title}
                </option>
              ))}
            </select>
          </label>
          <div className="rp-card">
            <h3>
              <FileSpreadsheet size={18} /> Excel &amp; spreadsheets
            </h3>
            <small>
              Snapshot of all groups with numeric results and calculation inputs. Percentages use a 0–100
              scale. Blank results mean the calculation is undefined.
            </small>
            <div className="actions">
              <button
                className="btn primary"
                disabled={!all.length || all.length !== results.length}
                onClick={() => download(() => workbook(all))}
              >
                <Download size={16} />
                Dashboard .xlsx
              </button>
              <button
                className="btn"
                disabled={!ready}
                onClick={() => ready && download(() => workbook([ready]))}
              >
                Chart .xlsx
              </button>
              <button
                className="btn"
                disabled={!ready}
                onClick={() => ready && download(() => csvDownload(ready))}
              >
                Chart CSV
              </button>
            </div>
            {!ready ? (
              <p>{typeof current.rows === 'string' ? current.rows : 'Loading results…'}</p>
            ) : (
              !demo && (
                <>
                  <small>
                    Save a new private copy in Files with editable calculation cells. Changes to that copy
                    stay separate from the live report.
                  </small>
                  {ready.rows.length > perSheet && (
                    <label>
                      Rows to save in Files (editor limit)
                      <select
                        disabled={busy}
                        value={page}
                        onChange={(e) => {
                          part(Number(e.target.value))
                          created('')
                        }}
                      >
                        {Array.from({ length: Math.ceil(ready.rows.length / perSheet) }, (_, i) => (
                          <option key={i} value={i}>
                            {i * perSheet + 1}–{Math.min((i + 1) * perSheet, ready.rows.length)} of{' '}
                            {ready.rows.length}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <div className="actions">
                    <button className="btn" disabled={busy} onClick={() => void save()}>
                      Save private spreadsheet
                    </button>
                    {file && (
                      <a
                        href={officeHref('xlsx', file)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn primary"
                      >
                        Open spreadsheet ↗
                      </a>
                    )}
                  </div>
                </>
              )
            )}
            {error && <p role="alert">{error}</p>}
          </div>
        </>
      )}
      {!demo && !hostedDemo && <Connections card={ready?.card} />}
    </>
  )
}
