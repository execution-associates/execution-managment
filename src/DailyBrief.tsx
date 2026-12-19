import { useState, useEffect } from 'react'
import { useDraft, clientNames } from './use-draft'
import { createPortal } from 'react-dom'
import { ArrowUpRight, CalendarClock, Check } from 'lucide-react'
import { http, run } from './client'
import { BriefingDeals } from './contracts'
import { Modal, CopyButton } from './ui'
import { has } from './dashboard'
import type { PageProps, CalendarEvent } from './model'
import {
  alreadyPlanned,
  calendarPlan,
  kinds,
  localDate,
  localDeals,
  marker,
  parsePolicy,
  policyPrompt,
  priorities,
  standard,
  suggestStart,
  type QuietDeal,
  type Policy,
} from './briefing'
import './briefing.css'
type Props = Pick<PageProps, 'me' | 'data' | 'demo' | 'go' | 'save'> & { onClose: () => void }
const clock = (s: string) => new Date(s).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
export default function DailyBrief({ data, me, go, demo, save, onClose }: Props) {
  const key = 'execution-brief:v1:' + (demo ? 'demo:' : '') + me.id
  const [rule, setRule] = useState<Policy>(() => {
    try {
      return parsePolicy(localStorage.getItem(key) || '')
    } catch {
      return standard
    }
  })
  const [remote, setRemote] = useState<QuietDeal[]>([])
  const [unavailable, warn] = useState(false)
  const [loading, load] = useState(false)
  const [selected, select] = useState<string[]>([])
  const [start, setStart] = useState(() => suggestStart())
  const [prompt, request] = useState('')
  const [provider, choose] = useState('')
  const drafter = useDraft(me.role === 'admin' && !demo)
  const [drafting, setDrafting] = useState(false)
  const client = drafter.clients.includes(provider) ? provider : drafter.clients[0]
  const [input, paste] = useState('')
  const [error, fail] = useState('')
  const [notice, note] = useState('')
  const [busy, working] = useState(false)
  const [added, record] = useState<CalendarEvent[]>([])
  const canPlan = has(me, 'Calendar')
  const sales = has(me, 'Pipeline') && rule.order.includes('deal')
  useEffect(() => {
    if (!sales || demo) return
    const c = new AbortController()
    warn(false)
    load(true)
    setRemote([])
    void run(http.get(BriefingDeals, 'briefing?days=' + rule.days, c.signal))
      .then((v) => {
        if (!c.signal.aborted) setRemote(v)
      })
      .catch(() => {
        if (!c.signal.aborted) warn(true)
      })
      .finally(() => {
        if (!c.signal.aborted) load(false)
      })
    return () => c.abort()
  }, [me.id, rule.days, sales, demo, data])
  const deals = demo ? localDeals(data, me, rule.days) : remote
  const items = priorities(data, me, localDate(new Date()), deals, rule)
  const available = items.filter((i) => !alreadyPlanned(data.events, me, i))
  const chosen = available.filter((i) => selected.includes(marker(i)))
  const slots = calendarPlan(data.events, me, chosen, start, rule.minutes)
  function change(next: Policy) {
    setRule(next)
    select([])
    fail('')
    note('')
  }
  async function interpret(external: boolean) {
    working(true)
    setDrafting(true)
    fail('')
    try {
      const p = external
        ? parsePolicy(input)
        : parsePolicy(JSON.stringify((await drafter.ask(client, 'briefing', prompt)).policy))
      change(p)
      note('Draft applied to this preview. Review the order, then save your preference if you like it.')
    } catch (e) {
      fail(
        external
          ? 'Paste the complete JSON rule from your agent.'
          : e instanceof Error
            ? e.message
            : 'Could not draft your rule.',
      )
    } finally {
      working(false)
      setDrafting(false)
    }
  }
  async function schedule() {
    if (!chosen.length || slots.length !== chosen.length || Date.parse(slots[0].start) < Date.now()) {
      fail('Choose a future time with room for every block.')
      return
    }
    working(true)
    try {
      const next = slots.map((slot) => ({ ...slot, id: crypto.randomUUID() }))
      if (await save({ events: [...data.events, ...next] })) {
        record(next)
        select([])
        fail('')
        note('')
      } else fail('No blocks confirmed. Check your calendar and try again.')
    } finally {
      working(false)
    }
  }
  async function undo() {
    const ids = new Set(added.map((e) => e.id))
    if (
      added.some(
        (a) =>
          !data.events.some(
            (e) =>
              e.id === a.id &&
              e.memberId === me.id &&
              e.start === a.start &&
              e.end === a.end &&
              e.title === a.title &&
              e.notes === a.notes &&
              !e.shared,
          ),
      )
    ) {
      fail('A block changed. Review it in Calendar.')
      return
    }
    working(true)
    try {
      if (await save({ events: data.events.filter((e) => !ids.has(e.id)) })) {
        record([])
        note('Removed the last set of blocks.')
        fail('')
      } else fail('Could not undo. Check Calendar.')
    } finally {
      working(false)
    }
  }
  return createPortal(
    <Modal
      wide
      title="Daily brief"
      onClose={() => {
        if (!busy || drafting) onClose()
      }}
    >
      <div className="daily stack">
        <div className="daily-intro">
          <span>
            {new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}
          </span>
          <h3>
            {loading && sales
              ? 'Checking your pipeline…'
              : items.length
                ? 'What needs your attention'
                : 'No matching priorities'}
          </h3>
          <p>
            Up to ten per category. Quiet deals have no deal update for {rule.days} days, even if you’ve been
            in touch.
          </p>
        </div>
        <div className="actions">
          <button className="btn small" disabled={busy} onClick={() => change(standard)}>
            Balanced
          </button>
          {has(me, 'Pipeline') && (
            <button
              className="btn small"
              disabled={busy}
              onClick={() => change({ ...rule, order: ['deal', 'payment', 'overdue', 'today'] })}
            >
              Sales first
            </button>
          )}
          {has(me, 'Projects') && (
            <button
              className="btn small"
              disabled={busy}
              onClick={() => change({ ...rule, order: ['overdue', 'today'] })}
            >
              My tasks only
            </button>
          )}
          <button
            className="btn small"
            disabled={busy}
            onClick={() => {
              try {
                localStorage.setItem(key, JSON.stringify(rule))
                note('Priorities saved in this browser.')
              } catch {
                fail('Browser storage unavailable.')
              }
            }}
          >
            Remember priorities
          </button>
        </div>
        <small>
          {rule.order.map((k) => kinds[k]).join(' → ')} · {rule.limit} × {rule.minutes} min
        </small>
        {sales && (
          <label>
            Days since last deal update
            <select
              value={rule.days}
              disabled={busy}
              onChange={(e) => change({ ...rule, days: Number(e.target.value) })}
            >
              {[7, 14, 30].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
        )}
        <details className="daily-options">
          <summary>Describe your ideal day</summary>
          <div className="stack">
            <label>
              How should we prioritize?
              <textarea
                rows={2}
                value={prompt}
                maxLength={800}
                onChange={(e) => request(e.target.value)}
                placeholder="Start with two 30-minute blocks for overdue tasks, then deal reviews."
              />
            </label>
            <small>
              AI receives only this instruction and the rule format. Keep private details out. The CRM applies
              the rule to your records here.
            </small>
            {!!drafter.clients.length && (
              <div className="actions">
                <select
                  aria-label="Planning assistant"
                  value={client}
                  onChange={(e) => choose(e.target.value)}
                >
                  {drafter.clients.map((k) => (
                    <option key={k} value={k}>
                      {clientNames[k]}
                    </option>
                  ))}
                </select>
                <button
                  className="btn"
                  disabled={busy || !prompt.trim()}
                  onClick={() => void interpret(false)}
                >
                  {drafting ? 'Waiting for draft…' : 'Draft priorities'}
                </button>
              </div>
            )}
            {drafting && (
              <button className="btn" onClick={drafter.cancel}>
                Cancel draft
              </button>
            )}
            {!drafter.clients.length && (
              <small>Use Connect AI for direct drafts, or copy the prompt to your own agent.</small>
            )}
            <CopyButton label="Copy for Claude or Codex" value={policyPrompt + '\nRequest: ' + prompt} />
            <label>
              Paste your agent’s JSON rule
              <textarea rows={2} value={input} maxLength={1500} onChange={(e) => paste(e.target.value)} />
            </label>
            <button className="btn" disabled={busy || !input.trim()} onClick={() => void interpret(true)}>
              Preview rule
            </button>
          </div>
        </details>
        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert">{error}</p>}
        {unavailable && sales && <p role="alert">Pipeline unavailable. Other priorities are still shown.</p>}
        {added.length > 0 && (
          <div className="daily-confirm">
            <strong>
              <Check size={16} /> {added.length} private blocks added
            </strong>
            <button className="btn small" onClick={() => go('Calendar', added[0].id)}>
              Open calendar
            </button>
            <button className="btn small" disabled={busy} onClick={() => void undo()}>
              Undo last plan
            </button>
          </div>
        )}
        {canPlan && !!available.length && (
          <div className="actions">
            <button
              className="btn"
              disabled={busy || (loading && sales)}
              onClick={() => select(available.slice(0, rule.limit).map(marker))}
            >
              Select top {Math.min(available.length, rule.limit)}
            </button>
            <button disabled={!selected.length || busy} className="btn" onClick={() => select([])}>
              Clear selection
            </button>
          </div>
        )}
        <div className="daily-list">
          {items.map((i) => {
            const id = marker(i),
              checked = selected.includes(id),
              planned = alreadyPlanned(data.events, me, i)
            return (
              <div key={id} className="daily-row">
                {canPlan &&
                  (planned ? (
                    <Check aria-label="Planned" size={18} />
                  ) : (
                    <input
                      aria-label={'Plan ' + i.title}
                      type="checkbox"
                      checked={checked}
                      disabled={busy || (!checked && chosen.length >= rule.limit)}
                      onChange={() => select(checked ? selected.filter((x) => x !== id) : [...selected, id])}
                    />
                  ))}
                <button disabled={busy} onClick={() => go(i.section, i.id)}>
                  <span>
                    <small>
                      {kinds[i.kind]} {planned ? '· Planned' : ''}
                    </small>
                    <strong>{i.title}</strong>
                    <small>{i.detail}</small>
                  </span>
                  <ArrowUpRight size={17} />
                </button>
              </div>
            )
          })}
        </div>
        {canPlan && items.length > 0 && (
          <div className="daily-planner stack">
            <h3>
              <CalendarClock size={19} /> Make time for it
            </h3>
            <div className="daily-fields">
              <label>
                Start after
                <input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
              </label>
              <label>
                Minutes per block
                <select
                  value={rule.minutes}
                  onChange={(e) => setRule({ ...rule, minutes: Number(e.target.value) })}
                >
                  {[10, 15, 20, 30, 45, 60].map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
              <label>
                Block limit
                <select
                  value={rule.limit}
                  onChange={(e) => change({ ...rule, limit: Number(e.target.value) })}
                >
                  {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
            </div>
            <small>
              Local time. Skips personal and shared CRM events. Blocks finish by 6 PM. No messages or
              invitations.
            </small>
            {slots.map((s) => (
              <div className="daily-time" key={s.start}>
                <strong>
                  {clock(s.start)} – {clock(s.end)}
                </strong>
                <span>{s.title}</span>
              </div>
            ))}
            {slots.length < chosen.length && (
              <p role="alert">
                Choose an earlier available time, a later date or fewer items to fit every block.
              </p>
            )}
            <button
              className="btn primary"
              disabled={busy || !slots.length || slots.length !== chosen.length || (sales && loading)}
              onClick={() => void schedule()}
            >
              Add private blocks
            </button>
          </div>
        )}
      </div>
    </Modal>,
    document.body,
  )
}
