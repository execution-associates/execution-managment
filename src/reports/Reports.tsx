import { lazy, Suspense, useEffect, useState } from 'react'
import { ArrowUp, ArrowDown, GripVertical, Plus, RefreshCw } from 'lucide-react'
import { useDraft, clientNames } from '../use-draft'
import { api, CopyButton, Modal } from '../ui'
import type { PageProps } from '../model'
import {
  sources,
  periods,
  validPeriod,
  agingCard,
  interval,
  type Period,
  presets,
  describe,
  validateCard,
  readCards,
  formats,
  kinds,
  reportPrompt,
  type Card,
  type Source,
  type Row,
} from './spec'
import { aggregate } from './aggregate'
import { importReport, type Draft } from './import'
import Chart from './Chart'
import './reports.css'
import type { Question } from './operations'
const ExportPanel = lazy(() => import('./ExportPanel'))

const keyFor = (c: Card) => c.source + '/' + c.group + '/' + (c.period ?? 'all')
const message = (e: unknown) => (e instanceof Error ? e.message : 'Could not complete this step.')
type AgentDraft = { id: string; cards: Card[]; expiresAt: string }
type DraftUndo = { before: string | null; applied: string }

function cardsFromStorage(saved: string | null) {
  if (saved === null) return presets.slice(0, 2)
  return saved === '[]' ? [] : readCards(JSON.parse(saved))
}

function load(key: string) {
  try {
    return { cards: cardsFromStorage(localStorage.getItem(key)), error: '' }
  } catch {
    return {
      cards: [] as Card[],
      error: 'Saved charts could not be read. Export any new work before closing.',
    }
  }
}
export default function Reports({
  storageKey,
  openOperations,
  openFinance,
  initialQuery,
  refresh,
  onClose,
  data,
  demo,
}: PageProps & {
  storageKey: string
  onClose: () => void
  openOperations?: () => void
  openFinance?: () => void
  initialQuery?: Question
}) {
  const [initial] = useState(() => load(storageKey))
  const [cards, setCards] = useState(initial.cards)
  const [error, fail] = useState(initial.error)
  const [prompt, request] = useState('')
  const [provider, choose] = useState('')
  const [busy, working] = useState(false)
  const [proposal] = useState<Draft | undefined>(() =>
    initialQuery
      ? {
          card: agingCard(initialQuery.quiet, initialQuery.rank === 'count'),
          origin: 'From Operations center · Review the threshold, calculation and grouping.',
        }
      : undefined,
  )
  const [mode, select] = useState<'dashboard' | 'export' | 'ask' | 'import' | 'edit' | 'agent'>(
    proposal ? 'edit' : 'dashboard',
  )
  const drafter = useDraft(!demo && mode === 'ask')
  const [raw, paste] = useState('')
  const [queue, setQueue] = useState<Draft[]>(proposal ? [proposal] : [])
  const [draft, update] = useState<Card>(proposal?.card ?? presets[0])
  const [editing, editIndex] = useState(-1)
  const [drag, dragging] = useState(-1)
  const [results, show] = useState<Record<string, Row[] | string>>({})
  const [revision, reload] = useState(0)
  const [agentDraft, setAgentDraft] = useState<AgentDraft | null>(null)
  const [appliedId, setAppliedId] = useState('')
  const [draftUndo, setDraftUndo] = useState<DraftUndo | null>(null)
  const visibleCards = mode === 'agent' ? (agentDraft?.cards ?? []) : cards
  const keys = ['dashboard', 'export', 'agent'].includes(mode)
    ? [...new Set(visibleCards.map(keyFor))].sort().join(',')
    : ''
  useEffect(() => {
    const controller = new AbortController()
    show({})
    async function fetchRows(key: string) {
      const [s, group, p] = key.split('/'),
        period = p as Period,
        source = s as Source
      let result: Row[] | string
      try {
        result = demo
          ? aggregate(data, source, group, undefined, interval(period))
          : await api<Row[]>('reports', { source, group, period }, 'POST', controller.signal)
      } catch (e) {
        result = message(e)
      }
      if (!controller.signal.aborted) show((prev) => ({ ...prev, [key]: result }))
    }
    if (keys) void Promise.all(keys.split(',').map(fetchRows))
    return () => controller.abort()
  }, [keys, revision, demo, data])
  function modeTo(next: typeof mode) {
    fail('')
    select(next)
  }
  function review(items: Draft[], index = -1) {
    if (!items.length) {
      modeTo('dashboard')
      return
    }
    editIndex(index)
    setQueue(items)
    update(items[0].card)
    modeTo('edit')
  }
  function save(next: Card[]) {
    setDraftUndo(null)
    setCards(next)
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
    } catch {
      fail('Browser storage unavailable. Export this dashboard before closing.')
    }
  }
  async function openAgentDraft() {
    working(true)
    modeTo('agent')
    show({})
    reload((value) => value + 1)
    setAgentDraft(null)
    try {
      const selected = await api<AgentDraft | null>('reports/dashboard-draft')
      setAgentDraft(selected)
    } catch (e) {
      fail(message(e))
    } finally {
      working(false)
    }
  }
  function applyAgentDraft() {
    if (!agentDraft || !canApplyAgentDraft) return
    try {
      if (Date.parse(agentDraft.expiresAt) <= Date.now()) throw Error('This draft has expired.')
      const before = localStorage.getItem(storageKey)
      if (JSON.stringify(cardsFromStorage(before)) !== JSON.stringify(cards))
        throw Error('The saved dashboard changed. Reopen Reporting studio and review the draft again.')
      const next = [...cards, ...agentDraft.cards]
      const applied = JSON.stringify(next)
      localStorage.setItem(storageKey, applied)
      setCards(next)
      setAppliedId(agentDraft.id)
      setDraftUndo({ before, applied })
      modeTo('dashboard')
    } catch (e) {
      fail(message(e))
    }
  }
  function undoAgentDraft() {
    if (!draftUndo) return
    try {
      if (localStorage.getItem(storageKey) !== draftUndo.applied) {
        setDraftUndo(null)
        throw Error('The saved dashboard changed after applying the draft.')
      }
      const previous = cardsFromStorage(draftUndo.before)
      if (draftUndo.before === null) localStorage.removeItem(storageKey)
      else localStorage.setItem(storageKey, draftUndo.before)
      setCards(previous)
      setAppliedId('')
      setDraftUndo(null)
      fail('')
    } catch (e) {
      fail(message(e))
    }
  }
  function apply() {
    try {
      if (editing < 0 && cards.length >= 24) throw Error('A dashboard holds 24 charts. Remove one first.')
      const c = validateCard(draft)
      review(queue.slice(1))
      save(editing < 0 ? [...cards, c] : cards.map((item, i) => (i === editing ? c : item)))
    } catch (e) {
      fail(message(e))
    }
  }
  function move(from: number, to: number) {
    if (from < 0 || to < 0 || from === to || to >= cards.length) return
    const next = cards.slice()
    next.splice(to, 0, ...next.splice(from, 1))
    save(next)
  }
  async function suggest() {
    if (!prompt.trim()) return
    working(true)
    try {
      const card = provider
        ? validateCard((await drafter.ask(provider, 'report', prompt)).report)
        : describe(prompt)
      review([{ card, origin: 'Suggested chart · Check the calculation and grouping before adding it.' }])
    } catch (e) {
      fail(message(e))
    } finally {
      working(false)
    }
  }
  async function files(input: FileList | null) {
    if (!input?.length) return
    working(true)
    try {
      const files = Array.from(input)
      if (files.length > 24 || files.reduce((n, f) => n + f.size, 0) > 4_000_000)
        throw Error('Select up to 24 definitions totalling 4 MB.')
      const drafts = (await Promise.all(files.map(async (f) => importReport(await f.text())))).flat()
      review(drafts)
    } catch (e) {
      fail(message(e))
    } finally {
      working(false)
    }
  }
  function download() {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(
      new Blob([JSON.stringify({ version: 1, cards }, null, 2)], { type: 'application/json' }),
    )
    link.download = 'reporting-studio.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
  const patch = (p: Partial<Card>) => update({ ...draft, ...p })
  const exceedsCapacity = !!agentDraft && cards.length + agentDraft.cards.length > 24
  const canApplyAgentDraft =
    agentDraft &&
    agentDraft.id !== appliedId &&
    !exceedsCapacity &&
    agentDraft.cards.every((card) => Array.isArray(results[keyFor(card)]))
  return (
    <Modal title="Reporting studio" wide onClose={onClose}>
      <div className="rp stack">
        {mode === 'dashboard' ? (
          <>
            <div className="actions">
              <button
                className="btn primary"
                onClick={() => review([{ card: { ...presets[0], title: '' }, origin: '' }])}
              >
                <Plus size={15} />
                New chart
              </button>
              {openFinance && (
                <button className="btn" onClick={openFinance}>
                  Financial reports
                </button>
              )}
              {openOperations && (
                <button className="btn" onClick={openOperations}>
                  Operations center
                </button>
              )}
              <button className="btn" onClick={() => modeTo('ask')}>
                Describe a report
              </button>
              <button className="btn" onClick={() => modeTo('import')}>
                Import reports
              </button>
              {!demo && (
                <button className="btn" onClick={openAgentDraft}>
                  Review agent draft
                </button>
              )}
              {draftUndo && (
                <button className="btn" onClick={undoAgentDraft}>
                  Undo agent draft
                </button>
              )}
              <button className="btn" onClick={() => modeTo('export')}>
                Excel &amp; connections
              </button>
              <button className="btn" disabled={!cards.length} onClick={download}>
                Export definitions
              </button>
              <button className="btn" onClick={() => reload(revision + 1)}>
                <RefreshCw size={14} />
                Refresh data
              </button>
            </div>
            <small>
              Drag charts to rearrange them. Definitions save in this browser. Refresh for current CRM totals.
              A dash means the calculation has no finite result.
            </small>
            {!cards.length && <p>Start with a chart or bring in a report you already use.</p>}
            <div className="rp-grid">
              {cards.map((card, i) => {
                const result = results[keyFor(card)]
                return (
                  <article
                    key={i}
                    className={'rp-card' + (drag === i ? ' moving' : '')}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault()
                      move(drag, i)
                      dragging(-1)
                    }}
                  >
                    <header>
                      <span
                        draggable
                        className="rp-grip"
                        title="Drag to rearrange"
                        onDragStart={(e) => {
                          e.dataTransfer.setData('text/plain', String(i))
                          dragging(i)
                        }}
                        onDragEnd={() => dragging(-1)}
                      >
                        <GripVertical size={18} />
                      </span>
                      <h3>{card.title}</h3>
                      <button
                        className="icon-btn"
                        aria-label={'Move up ' + card.title}
                        disabled={!i}
                        onClick={() => move(i, i - 1)}
                      >
                        <ArrowUp size={15} />
                      </button>
                      <button
                        className="icon-btn"
                        aria-label={'Move down ' + card.title}
                        disabled={i === cards.length - 1}
                        onClick={() => move(i, i + 1)}
                      >
                        <ArrowDown size={15} />
                      </button>
                      <button className="btn small" onClick={() => review([{ card, origin: '' }], i)}>
                        Edit
                      </button>
                    </header>
                    <small>
                      {card.source} ·{' '}
                      {card.group === 'month'
                        ? card.source === 'deals'
                          ? 'last updated month'
                          : 'creation month'
                        : card.group}{' '}
                      · {periods[card.period ?? 'all']} · {card.formula}
                    </small>
                    {!result ? (
                      <p>Loading totals…</p>
                    ) : typeof result === 'string' ? (
                      <p role="alert">{result}</p>
                    ) : (
                      <Chart key={keyFor(card) + i} card={card} rows={result} />
                    )}
                  </article>
                )
              })}
            </div>
          </>
        ) : (
          <>
            <div>
              <button
                className="btn small"
                disabled={busy}
                onClick={() => {
                  setQueue([])
                  modeTo('dashboard')
                }}
              >
                Back to dashboard
              </button>
            </div>
            {mode === 'agent' && (
              <>
                {busy && <p role="status">Loading dashboard draft…</p>}
                {!busy && !error && !agentDraft && <p>No active agent draft.</p>}
                {agentDraft && (
                  <>
                    <p>
                      Review {agentDraft.cards.length} proposed charts before adding them to this browser’s
                      dashboard.
                    </p>
                    {exceedsCapacity && (
                      <p>Remove charts from your dashboard first. A dashboard holds up to 24 charts.</p>
                    )}
                    {agentDraft.id === appliedId && <p>This draft was already added.</p>}
                    <div className="rp-grid">
                      {agentDraft.cards.map((card, index) => {
                        const result = results[keyFor(card)]
                        return (
                          <article className="rp-card" key={agentDraft.id + ':' + index}>
                            <h3>{card.title}</h3>
                            <small>
                              {card.source} · {card.group} · {periods[card.period ?? 'all']} · {card.formula}{' '}
                              · {card.kind} · {card.format}
                            </small>
                            {Array.isArray(result) ? (
                              <Chart card={card} rows={result} />
                            ) : result ? (
                              <p role="alert">{result}</p>
                            ) : (
                              <p>Loading totals…</p>
                            )}
                          </article>
                        )
                      })}
                    </div>
                    <div className="actions">
                      <button
                        className="btn primary"
                        disabled={!canApplyAgentDraft}
                        onClick={applyAgentDraft}
                      >
                        Add draft charts
                      </button>
                      <button className="btn" onClick={openAgentDraft}>
                        Reload draft
                      </button>
                    </div>
                  </>
                )}
              </>
            )}
            {mode === 'export' && (
              <Suspense fallback={<p>Opening exports…</p>}>
                <ExportPanel
                  demo={demo}
                  refresh={refresh}
                  results={cards.map((card) => ({ card, rows: results[keyFor(card)] }))}
                />
              </Suspense>
            )}
            {mode === 'ask' && (
              <>
                <label>
                  What do you want to measure?
                  <textarea
                    rows={3}
                    maxLength={900}
                    placeholder="Show win rate by owner as a bar chart"
                    value={prompt}
                    onChange={(e) => request(e.target.value)}
                  />
                </label>
                <div className="actions">
                  {[
                    'Win rate by owner',
                    'Average deal value by stage',
                    'Contacts by company',
                    'Paid by month',
                  ].map((p) => (
                    <button className="btn small" key={p} onClick={() => request(p)}>
                      {p}
                    </button>
                  ))}
                </div>
                <label>
                  Draft with
                  <select value={provider} onChange={(e) => choose(e.target.value)}>
                    <option value="">Local suggestions</option>
                    {drafter.clients.map((k) => (
                      <option key={k} value={k}>
                        {clientNames[k]}
                      </option>
                    ))}
                  </select>
                </label>
                <small>
                  {provider
                    ? 'Uses your chosen connection. Only this request and the chart schema go to the model. Leave out private information.'
                    : 'Local suggestions recognize common metrics and groups. Check the proposed fields. For Claude or Codex, copy the prompt and paste its JSON into Import reports.'}
                </small>
                <div className="actions">
                  <button
                    disabled={busy || !prompt.trim()}
                    className="btn primary"
                    onClick={() => void suggest()}
                  >
                    {busy ? 'Waiting for draft…' : 'Draft chart'}
                  </button>
                  {busy && (
                    <button className="btn" onClick={drafter.cancel}>
                      Cancel draft
                    </button>
                  )}
                  <CopyButton value={reportPrompt + '\nRequest: ' + prompt} label="Copy AI prompt" />
                  <button className="btn" disabled={busy} onClick={() => modeTo('import')}>
                    Import reports
                  </button>
                </div>
              </>
            )}
            {mode === 'import' && (
              <>
                <h3>Adapt an existing report</h3>
                <p>
                  Select Power BI project visual.json files or legacy report.json, a Tableau .twb workbook, a
                  Looker dashboard JSON with query tiles, or a studio export.
                </p>
                <small>
                  Open packaged workbooks in Tableau or Power BI and export definitions first. Only recognized
                  charts are offered. Fields are suggestions. Rebuild calculations, permissions and filters
                  manually. Data stays in the CRM.
                </small>
                <label>
                  Report files
                  <input
                    type="file"
                    multiple
                    accept=".json,.twb"
                    disabled={busy}
                    onChange={(e) => {
                      void files(e.target.files)
                      e.target.value = ''
                    }}
                  />
                </label>
                <label>
                  Or paste a definition
                  <textarea
                    rows={5}
                    maxLength={4000000}
                    value={raw}
                    onChange={(e) => paste(e.target.value)}
                  />
                </label>
                <div>
                  <button
                    className="btn primary"
                    disabled={busy || !raw.trim()}
                    onClick={() => {
                      try {
                        review(importReport(raw))
                        paste('')
                      } catch (e) {
                        fail(message(e))
                      }
                    }}
                  >
                    Review definition
                  </button>
                </div>
              </>
            )}
            {mode === 'edit' && (
              <>
                {queue[0]?.origin && (
                  <div className="rp-note">
                    {queue[0].origin}{' '}
                    {queue.length > 1 && <strong>{queue.length} charts left to review.</strong>}
                  </div>
                )}
                <label>
                  Chart title
                  <input
                    maxLength={100}
                    value={draft.title}
                    onChange={(e) => patch({ title: e.target.value })}
                  />
                </label>
                <div className="rp-grid">
                  <label>
                    Source
                    <select
                      value={draft.source}
                      onChange={(e) => {
                        const source = e.target.value as Source
                        if (source === 'aging') patch({ ...agingCard(14, true), title: draft.title })
                        else
                          patch({ source, period: 'all', group: 'total', formula: source, format: 'number' })
                      }}
                    >
                      {Object.keys(sources).map((s) => (
                        <option key={s}>{s}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Group by
                    <select value={draft.group} onChange={(e) => patch({ group: e.target.value })}>
                      {sources[draft.source].groups.map((g) => (
                        <option key={g} value={g}>
                          {g === 'month'
                            ? draft.source === 'payments'
                              ? 'Creation month'
                              : 'Last updated month'
                            : g}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Chart style
                    <select
                      value={draft.kind}
                      disabled={draft.group === 'total'}
                      onChange={(e) => patch({ kind: e.target.value as Card['kind'] })}
                    >
                      {kinds.map((k) => (
                        <option key={k}>{k}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Format
                    <select
                      value={draft.format}
                      onChange={(e) => patch({ format: e.target.value as Card['format'] })}
                    >
                      {formats.map((f) => (
                        <option key={f}>{f}</option>
                      ))}
                    </select>
                  </label>
                </div>
                {draft.source !== 'contacts' && (
                  <label>
                    {draft.source === 'aging'
                      ? 'Threshold and completed visit window'
                      : draft.source === 'deals'
                        ? 'Period · last deal update (UTC)'
                        : 'Period · payment creation (UTC)'}
                    <select
                      value={draft.period ?? 'all'}
                      onChange={(e) => patch({ period: e.target.value as Period })}
                    >
                      {Object.entries(periods)
                        .filter(([p]) => validPeriod(draft.source, p))
                        .map(([key, label]) => (
                          <option key={key} value={key}>
                            {label}
                          </option>
                        ))}
                    </select>
                  </label>
                )}
                <label>
                  Calculation
                  <input
                    maxLength={180}
                    value={draft.formula}
                    onChange={(e) => patch({ formula: e.target.value })}
                  />
                </label>
                <div className="actions">
                  {[...sources[draft.source].fields, '+', '-', '*', '/', '(', ')'].map((f) => (
                    <button
                      key={f}
                      className="btn small"
                      onClick={() => patch({ formula: (draft.formula + ' ' + f).trim() })}
                    >
                      {f}
                    </button>
                  ))}
                  <button className="btn small" onClick={() => patch({ formula: '' })}>
                    Clear
                  </button>
                </div>
                <small>
                  Calculations use totals per group. Multiply ratios by 100 for percentages.{' '}
                  {draft.source === 'deals'
                    ? 'Won, lost and open count deals. Example win rate = 100 * won / (won + lost).'
                    : draft.source === 'payments'
                      ? 'Paid, pending and failed sum amounts.'
                      : draft.source === 'aging'
                        ? 'Aged counts deals measured in the stage for at least the threshold. Quiet counts deals with no measured entry and no deal update for that long. For average completed days, use elapsedDays / exits.'
                        : ''}
                </small>
                <div className="actions">
                  <button className="btn primary" onClick={apply}>
                    {editing < 0 ? 'Add chart' : 'Save chart'}
                  </button>
                  {queue.length > 1 && (
                    <button className="btn" onClick={() => review(queue.slice(1))}>
                      Skip chart
                    </button>
                  )}
                  {editing >= 0 && (
                    <button
                      className="btn"
                      onClick={() => {
                        modeTo('dashboard')
                        save(cards.filter((_, i) => i !== editing))
                      }}
                    >
                      Remove chart
                    </button>
                  )}
                </div>
              </>
            )}
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  )
}
