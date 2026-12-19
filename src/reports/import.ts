import { describe, presets, readCards, type Card } from './spec'
export type Draft = { card: Card; origin: string }
const name = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 100) : '')
const list = (v: unknown): any[] => (Array.isArray(v) ? v : [])
function draft(tool: string, title: unknown, fields: unknown[], style: unknown): Draft {
  const labels = fields.map(name).filter(Boolean).slice(0, 12).join(' · ')
  const text = name(title) || labels.slice(0, 100) || 'Untitled chart'
  let card: Card
  let fallback = false
  try {
    card = describe(text + ' ' + labels)
  } catch {
    fallback = true
    card = { ...presets[0], formula: '' }
  }
  card.title = text
  if (/line|area/i.test(name(style))) card.kind = 'line'
  if (/table|grid|pivot|text/i.test(name(style))) card.kind = 'table'
  return {
    card,
    origin:
      tool +
      ' · ' +
      (labels || 'No field labels found') +
      (fallback ? ' · No match. Choose a metric manually.' : ' · Suggested mapping. Verify each field.'),
  }
}
function powerBI(container: any) {
  const visual = container?.visual ?? container?.singleVisual
  if (!visual?.visualType || /textbox|image|slicer|shape|actionButton/i.test(visual.visualType)) return []
  const axes = visual.query?.queryState ?? visual.projections
  const fields = Object.values(axes ?? {}).flatMap((axis: any) =>
    list(axis?.projections ?? axis).map(
      (p) => p?.queryRef ?? p?.nativeQueryRef ?? p?.field?.Column?.Property ?? p?.field?.Measure?.Property,
    ),
  )
  const title = visual.visualContainerObjects?.title?.[0]?.properties?.text?.expr?.Literal?.Value
  return [draft('Power BI', name(title).replace(/^'|'$/g, ''), fields, visual.visualType)]
}
export function importReport(text: string): Draft[] {
  if (text.length > 4_000_000) throw Error('Choose a report definition under 4 MB.')
  const raw = text.trim().replace(/^\x60{3}(?:json)?\s*|\x60{3}$/gi, '')
  let drafts: Draft[] = []
  if (raw.startsWith('<')) {
    if (/<!DOCTYPE|<!ENTITY/i.test(raw)) throw Error('Unsupported XML declarations.')
    const xml = new DOMParser().parseFromString(raw, 'application/xml')
    if (xml.documentElement.nodeName !== 'workbook' || xml.querySelector('parsererror'))
      throw Error('Use an unpackaged Tableau workbook (.twb).')
    drafts = Array.from(xml.querySelectorAll('worksheets > worksheet')).map((sheet) =>
      draft(
        'Tableau',
        sheet.getAttribute('name'),
        Array.from(sheet.querySelectorAll('table > rows, table > cols')).map((e) => e.textContent),
        sheet.querySelector('mark')?.getAttribute('class'),
      ),
    )
  } else {
    let root
    try {
      root = JSON.parse(raw)
    } catch {
      throw Error('Choose Power BI visual JSON, a Looker dashboard JSON, a Tableau .twb or a studio export.')
    }
    if ((root?.version === 1 && root.cards) || Array.isArray(root) || root?.formula) {
      const cards = readCards(root.cards ?? (Array.isArray(root) ? root : [root]))
      return cards.map((card) => ({ card, origin: 'Studio definition · Confirm the metric and grouping.' }))
    }
    if (root?.dashboard_elements || root?.elements) {
      for (const e of list(root.dashboard_elements ?? root.elements)) {
        const query = e?.query ?? e?.result_maker?.query ?? e?.look?.query
        if (query || e?.fields || e?.look_id)
          drafts.push(
            draft(
              'Looker',
              e.title,
              list(query?.fields ?? e.fields),
              e.vis_config?.type ?? query?.vis_config?.type,
            ),
          )
      }
    } else if (root?.sections) {
      for (const section of list(root.sections)) {
        for (const container of list(section?.visualContainers)) {
          drafts.push(
            ...powerBI(
              typeof container?.config === 'string' ? JSON.parse(container.config) : container?.config,
            ),
          )
        }
      }
    } else drafts = powerBI(root)
  }
  if (!drafts.length)
    throw Error(
      'No supported charts found. Choose visual.json, a Looker dashboard with query tiles or a Tableau .twb.',
    )
  if (drafts.length > 100) throw Error('Import a smaller selection of up to 100 charts.')
  return drafts
}
