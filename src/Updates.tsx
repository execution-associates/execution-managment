import { useEffect, useRef, useState } from 'react'
import { Download, RefreshCw, ShieldCheck } from 'lucide-react'
import { version } from '../package.json'
import { http, run } from './client'
import { UpdateInfo } from './contracts'
import { CopyButton } from './ui'
import {
  categories,
  compareStable,
  readReceipt,
  releases,
  stableVersion,
  upgradePrompt,
  type Receipt,
  type InstallInfo,
} from './update-check'
import './updates.css'

export default function Updates({ sample, focus }: { sample: boolean; focus: boolean }) {
  const ref = useRef<HTMLDetailsElement>(null)
  const [info, set] = useState<InstallInfo>()
  const [latest, remote] = useState('')
  const [before, show] = useState<Receipt>()
  const [error, fail] = useState('')
  const [busy, working] = useState(false)
  const [invalid, warn] = useState('')
  const [visible, toggle] = useState(focus)
  async function check(github = false) {
    if (sample || busy) return
    working(true)
    fail('')
    if (github) remote('')
    try {
      const result = await run(
        github
          ? http.post(UpdateInfo, 'updates', { action: 'check' })
          : http.get(UpdateInfo, 'updates'),
      )
      if (github && !stableVersion(result.latest)) throw Error('Unable to verify a stable release.')
      const receipt = readReceipt(JSON.stringify(result.receipt))
      set({ host: result.host, receipt })
      if (github || info?.receipt.version !== receipt.version) remote(result.latest ?? '')
      return receipt
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Refresh and try again.')
    } finally {
      working(false)
    }
  }
  useEffect(() => {
    if (focus) {
      toggle(true)
      ref.current?.scrollIntoView({ block: 'start' })
    }
  }, [focus])
  useEffect(() => {
    if (visible && !sample && !info) void check()
  }, [visible, sample])
  const current = info?.receipt.version ?? 'v' + version
  const result = latest && info ? compareStable(latest, current) : null
  async function download() {
    const fresh = await check()
    if (!fresh) return
    const url = URL.createObjectURL(new Blob([JSON.stringify(fresh, null, 2)], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'crm-counts-' + fresh.version + '-' + fresh.captured + '.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  async function compare(file: File) {
    warn('')
    show(undefined)
    try {
      if (file.size > 4096) throw Error('Choose the small counts JSON file, never a database backup.')
      const prior = readReceipt(await file.text())
      show(prior)
      await check()
    } catch (e) {
      warn(e instanceof Error ? e.message : 'Could not read this file.')
    }
  }
  const changed = before && info ? categories.filter((k) => info.receipt.counts[k] !== before.counts[k]) : []
  return (
    <details
      ref={ref}
      className="card inset update-check"
      open={visible}
      onToggle={(e) => toggle(e.currentTarget.open)}
    >
      <summary>Software updates · {current}</summary>
      <div className="stack">
        {sample ? (
          <p>Open Settings on your own installation to check its version and compare record counts.</p>
        ) : (
          <>
            <div className="actions">
              <button className="btn primary" disabled={busy} onClick={() => void check(true)}>
                <RefreshCw size={15} />
                Check for updates
              </button>
              {info && (
                <span>
                  {info.host} · {current}
                </span>
              )}
            </div>
            <small>
              Checks GitHub only when you click. No CRM data or keys are sent. This never installs an update.
            </small>
            {info && current !== 'v' + version && (
              <p role="alert">The server and browser versions differ. Reload before continuing.</p>
            )}
            {busy && <p role="status">Checking…</p>}
            {result !== null && (
              <p role="status">
                {result > 0
                  ? 'Update available · ' + latest
                  : result === 0
                    ? 'You are on the latest stable release.'
                    : 'Your installation is ahead of the latest stable release. Do not downgrade.'}
              </p>
            )}
            {error && <p role="alert">{error}</p>}
          </>
        )}
        <div className="actions">
          <a
            href={latest ? releases + '/tag/' + latest : releases + '/latest'}
            target="_blank"
            rel="noreferrer"
          >
            See latest release ↗
          </a>
          <a
            href="https://github.com/execution-associates/execution-managment/blob/main/docs/updates.md"
            target="_blank"
            rel="noreferrer"
          >
            Upgrade guide ↗
          </a>
        </div>
        {!sample && (
          <CopyButton
            label="Copy upgrade prompt for Claude or Codex"
            value={upgradePrompt(info, result !== null && result > 0 ? latest : undefined)}
          />
        )}
        {info && (
          <section className="stack">
            <h3>
              <ShieldCheck size={17} /> Verify your upgrade
            </h3>
            <p>
              Before updating, pause writes, back up your installation and download these totals. After
              updating, return here and compare the file. Counts alone cannot verify individual records or
              restore a backup.
            </p>
            <div className="actions">
              <button className="btn" disabled={busy} onClick={download}>
                <Download size={15} />
                Download counts
              </button>
              <button className="btn" disabled={busy} onClick={() => void check()}>
                Refresh counts
              </button>
            </div>
            <label>
              Compare a saved counts file
              <input
                type="file"
                accept=".json,application/json"
                disabled={busy}
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  e.target.value = ''
                  if (file) void compare(file)
                }}
              />
            </label>
            <small>
              The file contains totals, time and version only. Comparison stays in this browser. Use a file
              from this same workspace.
            </small>
            {invalid && <p role="alert">{invalid}</p>}
            <small>Current totals · {new Date(info.receipt.captured).toLocaleString()}</small>
            {before && (
              <small>
                Saved totals · {before.version} · {new Date(before.captured).toLocaleString()}
              </small>
            )}
            {before && !busy && !error && (
              <p role="status">
                {changed.length ? 'Review changes in ' + changed.join(', ') + '.' : 'All ten counts match.'}
              </p>
            )}
            <table>
              <thead>
                <tr>
                  <th>Records</th>
                  {before && <th>Saved</th>}
                  <th>Current</th>
                  {before && <th>Change</th>}
                </tr>
              </thead>
              <tbody>
                {categories.map((k) => {
                  const count = info.receipt.counts[k]
                  const delta = before ? count - before.counts[k] : 0
                  return (
                    <tr key={k} className={delta ? 'changed' : ''}>
                      <th scope="row">{k}</th>
                      {before && <td>{before.counts[k].toLocaleString()}</td>}
                      <td>{count.toLocaleString()}</td>
                      {before && (
                        <td>
                          {delta > 0 ? '+' : ''}
                          {delta.toLocaleString()}
                        </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </section>
        )}
        <small>
          For release notifications on GitHub choose Watch → Custom → Releases. On the deployment host you can
          also run <code>node scripts/release-update.mjs check</code>.
        </small>
      </div>
    </details>
  )
}
