import {
  cell,
  isNumericColumn,
  matches,
  maxConditions,
  operators,
  tones,
  type Column,
  type Condition,
  type Layout,
  type Row,
  type Rule,
} from './record-views'

type SettingsProps = { columns: Column[]; layout: Layout; update: (patch: Partial<Layout>) => void }

export function RecordViewSettings({ columns, layout, update }: SettingsProps) {
  const labels = new Map(columns.map(({ key, label }) => [key, label]))
  const options = columns.map(({ key, label }) => (
    <option key={key} value={key}>
      {label}
    </option>
  ))
  const numericColumns = columns.filter(isNumericColumn)

  function move(index: number, offset: number) {
    const order = [...layout.order]
    const target = index + offset
    ;[order[index], order[target]] = [order[target], order[index]]
    update({ order })
  }

  return (
    <div className="record-views-settings">
      <fieldset>
        <legend>Columns</legend>
        <ul className="record-views-order">
          {layout.order.map((key, index) => {
            const label = labels.get(key) ?? key
            const shown = !layout.hidden.includes(key)
            return (
              <li key={key}>
                <label>
                  <input
                    type="checkbox"
                    checked={shown}
                    disabled={shown && layout.order.length - layout.hidden.length === 1}
                    onChange={() =>
                      update({
                        hidden: shown
                          ? [...layout.hidden, key]
                          : layout.hidden.filter((entry) => entry !== key),
                      })
                    }
                  />
                  {label}
                </label>
                <button
                  type="button"
                  aria-label={`Move ${label} earlier`}
                  disabled={!index}
                  onClick={() => move(index, -1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  aria-label={`Move ${label} later`}
                  disabled={index === layout.order.length - 1}
                  onClick={() => move(index, 1)}
                >
                  ↓
                </button>
              </li>
            )
          })}
        </ul>
      </fieldset>
      <fieldset>
        <legend>Sort and group</legend>
        <div className="record-views-fields">
          <label>
            Sort by{' '}
            <select
              value={layout.sort?.key ?? ''}
              onChange={(event) =>
                update({
                  sort: event.target.value
                    ? { key: event.target.value, direction: layout.sort?.direction ?? 'asc' }
                    : null,
                })
              }
            >
              <option value="">Original order</option>
              {options}
            </select>
          </label>
          <label>
            Direction{' '}
            <select
              disabled={!layout.sort}
              value={layout.sort?.direction ?? 'asc'}
              onChange={(event) => {
                if (layout.sort)
                  update({
                    sort: { ...layout.sort, direction: event.target.value === 'desc' ? 'desc' : 'asc' },
                  })
              }}
            >
              <option value="asc">Ascending</option>
              <option value="desc">Descending</option>
            </select>
          </label>
          <label>
            Group by{' '}
            <select
              value={layout.group ?? ''}
              onChange={(event) => update({ group: event.target.value || null })}
            >
              <option value="">No grouping</option>
              {options}
            </select>
          </label>
          <label>
            Calendar date{' '}
            <select
              value={layout.date ?? ''}
              onChange={(event) => update({ date: event.target.value || null })}
            >
              <option value="" disabled>
                Choose a date field
              </option>
              {options}
            </select>
          </label>
        </div>
      </fieldset>
      <fieldset>
        <legend>Filters</legend>
        <p>Records must match every filter.</p>
        {layout.filters.map((condition, index) => (
          <ConditionEditor
            key={index}
            index={index}
            condition={condition}
            columns={columns}
            onChange={(next) =>
              update({
                filters: layout.filters.map((filter, position) => (index === position ? next : filter)),
              })
            }
            onRemove={() => update({ filters: layout.filters.filter((_, position) => index !== position) })}
          />
        ))}
        <button
          type="button"
          disabled={!columns.length || layout.filters.length >= maxConditions}
          onClick={() =>
            update({ filters: [...layout.filters, { key: columns[0].key, operator: 'contains', value: '' }] })
          }
        >
          Add filter
        </button>
      </fieldset>
      <fieldset>
        <legend>Conditional highlighting</legend>
        <p>The first matching rule highlights the record.</p>
        {layout.rules.map((condition, index) => (
          <ConditionEditor
            key={index}
            index={index}
            condition={condition}
            columns={columns}
            onChange={(next) =>
              update({
                rules: layout.rules.map((rule, position) =>
                  index === position ? { ...rule, ...next } : rule,
                ),
              })
            }
            onRemove={() => update({ rules: layout.rules.filter((_, position) => index !== position) })}
            onTone={(tone) =>
              update({
                rules: layout.rules.map((rule, position) => (index === position ? { ...rule, tone } : rule)),
              })
            }
          />
        ))}
        <button
          type="button"
          disabled={!columns.length || layout.rules.length >= maxConditions}
          onClick={() =>
            update({
              rules: [
                ...layout.rules,
                { key: columns[0].key, operator: 'contains', value: '', tone: 'accent' },
              ],
            })
          }
        >
          Add rule
        </button>
      </fieldset>
      <fieldset>
        <legend>Totals</legend>
        {numericColumns.length ? (
          <div className="record-views-totals-options">
            {numericColumns.map(({ key, label }) => (
              <label key={key}>
                <input
                  type="checkbox"
                  checked={layout.totals.includes(key)}
                  onChange={(event) =>
                    update({
                      totals: event.target.checked
                        ? [...layout.totals, key]
                        : layout.totals.filter((entry) => entry !== key),
                    })
                  }
                />
                {label}
              </label>
            ))}
          </div>
        ) : (
          <p>Totals are available for numeric fields.</p>
        )}
      </fieldset>
    </div>
  )
}

function ConditionEditor({
  index,
  condition,
  columns,
  onChange,
  onRemove,
  onTone,
}: {
  index: number
  condition: Condition | Rule
  columns: Column[]
  onChange: (condition: Condition) => void
  onRemove: () => void
  onTone?: (tone: Rule['tone']) => void
}) {
  const name = `${onTone ? 'Rule' : 'Filter'} ${index + 1}`
  const needsValue = condition.operator !== 'empty' && condition.operator !== 'not empty'
  return (
    <div className="record-views-condition" role="group" aria-label={name}>
      <label>
        Field{' '}
        <select
          value={condition.key}
          onChange={(event) => onChange({ ...condition, key: event.target.value })}
        >
          {columns.map(({ key, label }) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Operator{' '}
        <select
          value={condition.operator}
          onChange={(event) => {
            const operator = operators.find((entry) => entry === event.target.value)
            if (operator)
              onChange({
                ...condition,
                operator,
                value: operator === 'empty' || operator === 'not empty' ? '' : condition.value,
              })
          }}
        >
          {operators.map((operator) => (
            <option key={operator}>{operator}</option>
          ))}
        </select>
      </label>
      {needsValue && (
        <label>
          Value{' '}
          <input
            value={condition.value}
            maxLength={200}
            onChange={(event) => onChange({ ...condition, value: event.target.value })}
          />
        </label>
      )}
      {onTone && 'tone' in condition && (
        <label>
          Color{' '}
          <select
            value={condition.tone}
            onChange={(event) => {
              const tone = tones.find((entry) => entry === event.target.value)
              if (tone) onTone(tone)
            }}
          >
            {tones.map((tone) => (
              <option key={tone}>{tone}</option>
            ))}
          </select>
        </label>
      )}
      <button type="button" aria-label={`Remove ${name.toLowerCase()}`} onClick={onRemove}>
        Remove
      </button>
    </div>
  )
}

export function recordTone(row: Row, layout: Layout, columns: Map<string, Column>) {
  return layout.rules.find(
    (rule) =>
      (rule.value.trim() || rule.operator === 'empty' || rule.operator === 'not empty') &&
      matches(row, rule, columns.get(rule.key)),
  )?.tone
}

export function recordTitle(row: Row, columns: Column[]) {
  return columns.map(({ key }) => cell(row, key)).find((value) => value.trim()) ?? 'Untitled record'
}
