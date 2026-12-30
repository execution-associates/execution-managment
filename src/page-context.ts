import { has, layoutOptions, metrics, panels, type Layout } from './dashboard'
import type { AppearancePatch, AppearanceValues } from './assistant-review'
import type { Member } from './model'

export type PageContext = { appearance: AppearanceValues; layout?: Layout }
export type PagePreview = { appearance?: AppearancePatch; layout?: Layout }

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function check(condition: unknown): asserts condition {
  if (!condition) throw Error('Invalid page preferences.')
}

export function parseLayoutPatch(value: unknown): Partial<Layout> {
  check(record(value) && Object.keys(value).length > 0)
  check(Object.keys(value).every((key) => ['metrics', 'panels', 'checklist'].includes(key)))
  if ('metrics' in value) {
    const list = value.metrics
    check(Array.isArray(list) && list.length <= 4 && new Set(list).size === list.length)
    check(list.every((id) => metrics.some(([key]) => id === key)))
  }
  if ('panels' in value) {
    const list = value.panels
    check(Array.isArray(list) && new Set(list).size === list.length)
    check(list.every((id) => panels.some(([key]) => id === key)))
  }
  if ('checklist' in value) check(typeof value.checklist === 'boolean')
  return value as Partial<Layout>
}

export function applyLayoutPatch(me: Member, current: Layout, input: unknown): Layout {
  const patch = parseLayoutPatch(input)
  const options = layoutOptions(me)
  check(!patch.metrics || patch.metrics.every((id) => options.metrics.some(([key]) => id === key)))
  check(!patch.panels || patch.panels.every((id) => options.panels.some(([key]) => id === key)))
  check(patch.checklist === undefined || has(me, 'Settings'))
  const layout = { ...current, ...patch }
  check(layout.metrics.length || layout.panels.length)
  return layout
}

export function pageInstructions(input: unknown, me: Member, section: string) {
  if (input === undefined) return ''
  check(record(input) && record(input.appearance))
  const { accent, theme, menu, missingDetails = 'default' } = input.appearance
  check(['default', 'blue', 'black', 'teal', 'violet'].some((option) => option === accent))
  check(['light', 'dark', 'system'].some((option) => option === theme))
  check(['top', 'side', 'auto'].some((option) => option === menu))
  check(missingDetails === 'default' || missingDetails === 'deep-purple')
  const appearance = { accent, theme, menu, ...(section === 'Overview' && { missingDetails }) }
  const lines = [
    'The current CRM page is ' + section + '.',
    'In addition to your other permitted actions, this person can preview and save their own appearance in this browser. Use "appearance":{"accent":"blue|black|teal|violet|default","theme":"light|dark|system","menu":"top|side|auto"}. Omit unchanged properties.',
    JSON.stringify({ appearance }),
    'Personal appearance and layout can be combined with each other. For other actions use a separate proposal. Never change site design, records, shared settings, page source or permissions using personal preferences. If a change is unsupported, state that and ask for a supported choice if appropriate.',
  ]
  if (section === 'Overview')
    lines.push(
      'The Missing details bar supports a browser-local color in "appearance":{"missingDetails":"deep-purple|default"}. This affects only its header. For a request about this bar, omit all other preference fields. Use accent for global button color, theme for the whole CRM, and menu for navigation position.',
    )
  if (input.layout !== undefined) {
    check(section === 'Overview')
    const options = layoutOptions(me)
    const layout = parseLayoutPatch(input.layout)
    check(layout.metrics && layout.panels && typeof layout.checklist === 'boolean')
    const current = applyLayoutPatch(
      me,
      { metrics: [], panels: [], checklist: false },
      {
        metrics: layout.metrics,
        panels: layout.panels,
        ...(has(me, 'Settings') ? { checklist: layout.checklist } : {}),
      },
    )
    lines.push(
      'On Overview, propose "layout" with only changed fields: metrics (complete ordered list of up to four visible total IDs), panels (complete ordered list of visible section IDs), checklist (boolean, only when allowed). Keep at least one total or section. Both lists control display order. In dark theme Agenda, Inbox and My tasks share the Up next area and their order there controls the filters and work groups. Do not promise positions outside these areas.',
      JSON.stringify({ layout: current, options, checklist: has(me, 'Settings') }),
    )
  }
  return lines.join('\n')
}
