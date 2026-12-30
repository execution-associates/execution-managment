import { useState } from 'react'
import { ArrowUpRight, ChevronDown } from 'lucide-react'
import type { PageProps } from './model'
import { has } from './dashboard'

export function ReviewDetails({ data, me, go }: Pick<PageProps, 'data' | 'me' | 'go'>) {
  const [tab, select] = useState<'deals' | 'projects'>('deals')
  const [expanded, expand] = useState(false)
  const canEdit = (id: string) => me.role !== 'member' || me.id === id
  const active = new Set(
    data.stages.filter((s) => s.outcome === 'open' && !/^on hold$/i.test(s.name)).map((s) => s.id),
  )
  const deals = has(me, 'Pipeline')
    ? data.deals
        .filter((d) => canEdit(d.ownerId) && active.has(d.stageId) && (!d.value || !d.contactId))
        .map((d) => ({
          id: d.id,
          title: d.title,
          question: !d.contactId ? 'Who is the main contact?' : 'What is the expected deal value?',
          open: () => go('Pipeline', d.id),
        }))
    : []
  const projects = has(me, 'Projects')
    ? data.projects
        .filter((p) => canEdit(p.ownerId) && !p.due)
        .map((p) => ({
          id: p.id,
          title: p.name,
          question: 'When is the next delivery due?',
          open: () => go('Projects', 'edit-project:' + p.id),
        }))
    : []
  if (!deals.length && !projects.length) return null
  const showDeals = deals.length > 0 && (tab === 'deals' || !projects.length)
  const rows = showDeals ? deals : projects
  const count = (n: number, name: string) => n + ' ' + name + (n === 1 ? '' : 's')
  return (
    <details className="missing-details">
      <summary>
        <span>Missing details</span>
        <small>
          {[deals.length && count(deals.length, 'deal'), projects.length && count(projects.length, 'project')]
            .filter(Boolean)
            .join(' Â· ')}
        </small>
        <ChevronDown size={17} />
      </summary>
      <div className="missing-details-body">
        <div className="missing-details-tabs">
          {!!deals.length && (
            <button
              aria-pressed={showDeals}
              onClick={() => {
                select('deals')
                expand(false)
              }}
            >
              Deals ({deals.length})
            </button>
          )}
          {!!projects.length && (
            <button
              aria-pressed={!showDeals}
              onClick={() => {
                select('projects')
                expand(false)
              }}
            >
              Projects ({projects.length})
            </button>
          )}
        </div>
        {rows.slice(0, expanded ? rows.length : 4).map((r) => (
          <button className="missing-details-line" key={r.id} onClick={r.open}>
            <strong>{r.title}</strong>
            <span>{r.question}</span>
            <ArrowUpRight size={16} />
          </button>
        ))}
        {rows.length > 4 && (
          <button className="link" onClick={() => expand(!expanded)}>
            {expanded ? 'Show fewer' : 'Show all ' + rows.length}
          </button>
        )}
      </div>
    </details>
  )
}
