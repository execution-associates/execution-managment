import type { WebsiteDraft } from './website-template'

export interface VisualStyle {
  fontSize?: number
  color?: string
  background?: string
  width?: number
  align?: 'left' | 'center' | 'right'
}

export interface SiteVisual {
  styles?: Record<string, VisualStyle>
  order?: string[]
  labels?: Record<string, string>
}

export const websiteSectionLabels = {
  hero: 'Hero',
  services: 'Services',
  about: 'About',
  custom: 'Custom sections',
  contact: 'Contact form',
} as const
export type WebsiteSection = keyof typeof websiteSectionLabels
export const websiteSectionOrder = Object.keys(websiteSectionLabels) as WebsiteSection[]

export function isWebsiteSectionOrder(value: unknown): value is WebsiteSection[] {
  return (
    Array.isArray(value) &&
    value.length === websiteSectionOrder.length &&
    websiteSectionOrder.every((key) => value.includes(key))
  )
}

// The contact title and footer brand follow the page's own copy until edited independently.
export const labelDefaults: Record<string, string> = {
  navServices: 'Services',
  navAbout: 'About',
  navContact: 'Contact',
  servicesTitle: 'What we do',
  aboutTitle: 'About us',
  contactTitle: 'Get in touch',
  bookingIntro: 'Send an inquiry or request an appointment.',
  name: 'Name',
  email: 'Email',
  phone: 'Phone',
  appointment: 'Request an appointment',
  preferredDate: 'Preferred date',
  preferredTime: 'Preferred time',
  message: 'How can we help?',
  submit: 'Send inquiry',
  footerCompany: 'Your company',
  backToTop: 'Back to top',
}

const block = /^(?:hero|services|aboutBlock|section\.[0-7]|contact)$/
const textField = /^(?:company|location|headline|introduction|action|about|privacy)$/
const indexed =
  /^(?:service\.(?:[0-9]|1[01])|services\.(?:[0-9]|1[01])\.(?:name|description)|sections\.[0-7]\.(?:heading|body))$/

export function isVisualId(id: string) {
  return (
    block.test(id) ||
    id === 'header' ||
    id === 'footer' ||
    textField.test(id) ||
    indexed.test(id) ||
    (id.startsWith('labels.') && Object.hasOwn(labelDefaults, id.slice(7)))
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  )
}

function validStyle(key: string, value: unknown) {
  switch (key) {
    case 'fontSize':
      return typeof value === 'number' && Number.isInteger(value) && value >= 10 && value <= 144
    case 'width':
      return typeof value === 'number' && Number.isInteger(value) && value >= 20 && value <= 100
    case 'color':
    case 'background':
      return typeof value === 'string' && /^#[a-f\d]{6}$/i.test(value)
    case 'align':
      return value === 'left' || value === 'center' || value === 'right'
    default:
      return false
  }
}

// Used on both sides of the draft boundary. Never interpret CSS, markup or selectors from a request.
export function checkedVisual(input: unknown): SiteVisual {
  if (!isRecord(input) || Object.keys(input).some((key) => !['order', 'labels', 'styles'].includes(key)))
    throw Error('Use only section order, text labels and visual styles.')
  const { order, labels, styles } = input
  if (
    order !== undefined &&
    (!Array.isArray(order) ||
      order.length > 12 ||
      new Set(order).size !== order.length ||
      !order.every((id) => typeof id === 'string' && block.test(id)))
  )
    throw Error('Choose each page section at most once.')
  if (
    labels !== undefined &&
    (!isRecord(labels) ||
      Object.entries(labels).some(
        ([key, value]) =>
          !Object.hasOwn(labelDefaults, key) ||
          typeof value !== 'string' ||
          value.length > 120 ||
          !value.trim(),
      ))
  )
    throw Error('Use a valid page label between 1 and 120 characters.')
  if (
    styles !== undefined &&
    (!isRecord(styles) ||
      Object.entries(styles).some(
        ([key, style]) =>
          !isVisualId(key) || !isRecord(style) || Object.entries(style).some(([k, v]) => !validStyle(k, v)),
      ))
  )
    throw Error('Check the element, colors, alignment, font size (10–144 px) and width (20–100%).')
  return input as SiteVisual
}

type PageBlocks = Pick<WebsiteDraft, 'services' | 'about' | 'sections' | 'visual' | 'sectionOrder'>

function sectionForBlock(id: string): WebsiteSection {
  if (id === 'aboutBlock') return 'about'
  if (id.startsWith('section.')) return 'custom'
  return id as 'hero' | 'services' | 'contact'
}

function groupBlocks(ids: string[], order: WebsiteSection[]) {
  return order.flatMap((section) => ids.filter((id) => sectionForBlock(id) === section))
}

export function defaultBlockOrder(draft: PageBlocks): string[] {
  return [
    'hero',
    ...(draft.services.some((service) => service.name) ? ['services'] : []),
    ...(draft.about ? ['aboutBlock'] : []),
    ...(draft.sections ?? []).map((_, index) => 'section.' + index),
    'contact',
  ]
}

export function visualOrder(draft: PageBlocks): string[] {
  const defaults = defaultBlockOrder(draft)
  const existing = draft.sectionOrder ? groupBlocks(defaults, draft.sectionOrder) : defaults
  // Optional blocks may be hidden when their content is cleared. Order cannot hide the form or duplicate it.
  return [...new Set([...(draft.visual?.order ?? []).filter((id) => existing.includes(id)), ...existing])]
}

export function effectiveSectionOrder(draft: PageBlocks): WebsiteSection[] {
  const order = draft.sectionOrder ?? websiteSectionOrder
  if (!draft.visual?.order?.length) return order
  const shown = [...new Set(visualOrder(draft).map(sectionForBlock))]
  const visible = new Set(shown)
  return order.map((section) => (visible.has(section) ? shown.shift()! : section))
}

export function withSectionOrder(draft: WebsiteDraft, order: WebsiteSection[]): WebsiteDraft {
  if (!draft.visual?.order?.length) return { ...draft, sectionOrder: order }
  const blocks = [...new Set([...visualOrder(draft), 'services', 'aboutBlock'])]
  return {
    ...draft,
    sectionOrder: order,
    visual: { ...draft.visual, order: groupBlocks(blocks, order) },
  }
}
