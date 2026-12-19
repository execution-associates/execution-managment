import { useState } from 'react'
import { calculation, sources, type Card, type Row } from './spec'
export default function Chart({ card, rows }: { card: Card; rows: Row[] }) {
  const [page, change] = useState(0)
  const evaluate = calculation(card.formula, sources[card.source].fields)
  const points = rows.map((r) => ({ label: r.label, value: evaluate(r.values), values: r.values }))
  if (!points.length) return <p>No matching records yet.</p>
  const format = new Intl.NumberFormat('en-US', {
    style: card.format === 'currency' ? 'currency' : 'decimal',
    currency: 'USD',
    maximumFractionDigits: 2,
  })
  const display = (value: number | null) =>
    value === null ? '—' : format.format(value) + (card.format === 'percent' ? '%' : '')
  function math(rows: typeof points) {
    return (
      <details className="rp-math">
        <summary>Show calculation</summary>
        <p>{card.formula}</p>
        {rows.map(({ label, values, value }, i) => (
          <div key={i}>
            <b>{label}</b>
            <small>
              {card.formula.replace(/[a-zA-Z_]\w*/g, (key) => String(values[key] ?? 0))} = {display(value)}
            </small>
          </div>
        ))}
      </details>
    )
  }
  if (card.group === 'total')
    return (
      <>
        <div className="rp-stat">{display(points[0].value)}</div>
        {math(points)}
      </>
    )
  if (card.group !== 'month')
    points.sort((a, b) =>
      a.value === null ? (b.value === null ? 0 : 1) : b.value === null ? -1 : b.value - a.value,
    )
  const count = 8
  const index = Math.min(page, Math.floor((points.length - 1) / count))
  const visible = points.slice(index * count, index * count + count)
  const max = Math.max(...points.map((p) => Math.abs(p.value ?? 0))) || 1
  const xy = (i: number) => [
    10 + (i * 300) / Math.max(1, visible.length - 1),
    100 - ((visible[i].value ?? 0) * 90) / max,
  ]
  return (
    <>
      {card.kind === 'line' && (
        <svg
          className="rp-line"
          viewBox="0 0 320 200"
          role="img"
          aria-label={card.title + ' in listed order'}
        >
          <path d="M10 100 H310" stroke="var(--line)" />
          {visible.map(({ value }, i) =>
            value === null ? null : (
              <g key={i}>
                {i > 0 && visible[i - 1].value !== null && (
                  <line
                    x1={xy(i - 1)[0]}
                    y1={xy(i - 1)[1]}
                    x2={xy(i)[0]}
                    y2={xy(i)[1]}
                    stroke="currentColor"
                    strokeWidth="3"
                  />
                )}
                <circle cx={xy(i)[0]} cy={xy(i)[1]} r="4" fill="currentColor" />
              </g>
            ),
          )}
        </svg>
      )}
      {visible.map(({ label, value }, i) => (
        <div className="rp-point" key={i}>
          <span>{label}</span>
          <strong>{display(value)}</strong>
          {card.kind === 'bars' && value !== null && (
            <div>
              <div
                style={{
                  width: (Math.abs(value) / max) * 100 + '%',
                  background: value < 0 ? 'var(--danger)' : 'var(--gold)',
                }}
              />
            </div>
          )}
        </div>
      ))}
      {math(visible)}
      {points.length > count && (
        <div className="actions">
          <button className="btn small" disabled={!index} onClick={() => change(index - 1)}>
            Previous
          </button>
          <small>
            {index * count + 1}–{index * count + visible.length} of {points.length}
          </small>
          <button
            className="btn small"
            disabled={(index + 1) * count >= points.length}
            onClick={() => change(index + 1)}
          >
            Next
          </button>
        </div>
      )}
    </>
  )
}
