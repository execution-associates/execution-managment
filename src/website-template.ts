import type { Contact } from './model'
import {
  checkedVisual,
  labelDefaults,
  visualOrder,
  type SiteVisual,
  type VisualStyle,
  type WebsiteSection,
} from './site-visual'
import { websiteStyles } from './website-public-style'

export {
  isWebsiteSectionOrder,
  websiteSectionLabels,
  websiteSectionOrder,
  type WebsiteSection,
} from './site-visual'

export const websiteTemplates = [
  { id: 'studio', name: 'Studio', description: 'Editorial layout with warm, high-contrast color' },
  { id: 'local', name: 'Local', description: 'Friendly, understated layout in natural greens' },
  { id: 'professional', name: 'Professional', description: 'Structured layout with a quiet blue palette' },
] as const

export const websiteLimits = {
  company: 100,
  headline: 125,
  introduction: 420,
  about: 1400,
  location: 100,
  serviceName: 85,
  serviceDescription: 320,
  action: 45,
  privacy: 600,
  name: 120,
  email: 254,
  phone: 40,
  message: 2000,
}

export interface WebsiteService {
  name: string
  description: string
}

export interface WebsiteDraft {
  visual?: SiteVisual
  sections?: { heading: string; body: string }[]
  heroColor?: string
  buttonColor?: string
  sectionOrder?: WebsiteSection[]
  template: (typeof websiteTemplates)[number]['id']
  company: string
  headline: string
  introduction: string
  about: string
  location: string
  services: WebsiteService[]
  action: string
  privacy: string
  dealStageId: string
  ownerId: string
  bookings: boolean
  timeZone: string
  durationMinutes: number
}

export interface WebsiteBooking {
  id: string
  contact?: Pick<Contact, 'id' | 'name'>
  ownerId: string
  start: string
  end: string
  timeZone: string
  createdAt: string
  status: 'pending' | 'confirmed' | 'declined'
  eventId: string | null
}

export interface WebsiteSettings {
  draft: WebsiteDraft | null
  revision: number
  publishedAt: string | null
  hasUnpublishedChanges: boolean
  publicUrl: string
  crmOrigin: string
  dedicatedDomain: boolean
  bookings: WebsiteBooking[]
  moreInquiries: boolean
  inquiries: {
    id: string
    contact?: Pick<Contact, 'id' | 'name'>
    createdAt: string
    notes: string
  }[]
}

export function defaultWebsite(company: string, ownerId: string): WebsiteDraft {
  return {
    template: 'studio',
    company: company.slice(0, websiteLimits.company),
    headline: '',
    introduction: '',
    about: '',
    location: '',
    services: [],
    action: 'Get in touch',
    privacy: 'We use the information you share to respond to your inquiry or booking request.',
    dealStageId: '',
    ownerId,
    bookings: false,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    durationMinutes: 30,
  }
}

function readableInk(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const n = parseInt(hex.slice(i, i + 2), 16) / 255
    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#000' : '#fff'
}

function escapeHtml(value: string) {
  return value.replace(
    /[&<>"']/g,
    (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!,
  )
}

function styleRules(id: string, style?: VisualStyle) {
  if (!style) return ''
  const { fontSize, align, color, background, width } = style
  const button = id === 'action' || id === 'labels.submit'
  const css: string[] = []
  if (background) {
    css.push('background:' + background)
    if (id === 'hero') css.push('--hero:' + background)
    if (!color) css.push('color:' + readableInk(background))
  }
  if (color) css.push('color:' + color)
  if (fontSize) {
    // Keep large display type within a small screen and preserve exact sizes at desktop widths.
    css.push('font-size:' + (fontSize > 44 ? `min(${fontSize}px,max(44px,14vw))` : fontSize + 'px'))
  }
  if (align) {
    css.push('text-align:' + align)
    if (button)
      css.push(
        'justify-content:' + (align === 'center' ? 'center' : align === 'left' ? 'flex-start' : 'flex-end'),
      )
  }
  if (width) {
    css.push('width:' + width + '%', 'max-width:100%', 'min-width:0')
    if (['header', 'hero', 'contact', 'aboutBlock'].includes(id)) css.push('margin-inline:auto')
    if (!button && id.startsWith('labels.')) css.push('display:inline-block')
  }
  return css.join(';')
}

export function renderWebsite(
  draft: WebsiteDraft,
  options: {
    submitPath?: string
    token?: string
    submitted?: boolean
    canonical?: string
    notice?: string
    editable?: boolean
  } = {},
) {
  const escape = escapeHtml
  const preview = !options.submitPath
  const editing = preview && options.editable
  const visual = checkedVisual(draft.visual ?? {})
  const company = draft.company || 'Your company'
  const headline = draft.headline || draft.company || 'Your website'
  const action = draft.action || 'Get in touch'
  const theme = websiteTemplates.find((template) => template.id === draft.template)?.id || 'studio'
  const label = (key: string, fallback = labelDefaults[key]) => escape(visual.labels?.[key] ?? fallback)
  const styles = (id: string) => styleRules(id, visual.styles?.[id])
  const attrs = (id: string, kind: 'edit' | 'style' | 'block' = 'edit') => {
    let attributes = editing ? ` data-${kind}="${id}"` : ''
    if (editing && kind === 'block') attributes += ` data-style="${id}"`
    // The public form verifier matches the contact section and submit tags exactly.
    if (id !== 'contact' && id !== 'labels.submit') {
      const css = styles(id)
      if (css) attributes += ` style="${css}"`
    }
    return attributes
  }
  const field = (key: string) => `<span class="field-label"${attrs('labels.' + key)}>${label(key)}</span>`
  const disabled = preview ? ' disabled' : ''
  const arrow = editing ? '' : '<span aria-hidden="true">↗</span>'
  const formFields = `
    <div class="paired">
      <label>${field('name')}<input name="name" autocomplete="name" maxlength="${websiteLimits.name}" required${disabled}></label>
      <label>${field('email')}<input name="email" type="email" autocomplete="email" maxlength="${websiteLimits.email}" required${disabled}></label>
    </div>
    <label>${field('phone')} <span>(optional)</span><input name="phone" type="tel" autocomplete="tel" maxlength="${websiteLimits.phone}"${disabled}></label>
    ${
      draft.bookings
        ? `<fieldset>
      <legend>${field('appointment')} <span>(optional)</span></legend>
      <p>Choose a preferred start time in ${escape(draft.timeZone.replaceAll('_', ' '))}. We’ll confirm availability separately.</p>
      <div class="paired">
        <label>${field('preferredDate')}<input type="date" name="date"${disabled}></label>
        <label>${field('preferredTime')}<input type="time" name="time"${disabled}></label>
      </div>
    </fieldset>`
        : ''
    }
    <label>${field('message')}<textarea name="message" rows="4" maxlength="${websiteLimits.message}"${disabled}></textarea></label>
    ${draft.privacy ? `<p class="privacy"${attrs('privacy')}>${escape(draft.privacy)}</p>` : ''}
  `
  const blocks: Record<string, string> = {
    hero: `<section class="hero"${attrs('hero', 'block')}>
      <div class="wrap hero-inner">
        <div class="hero-copy">
          ${draft.location ? `<p class="location"${attrs('location')}>${escape(draft.location)}</p>` : ''}
          <h1${attrs('headline')}>${escape(headline)}</h1>
          ${draft.introduction ? `<p class="intro"${attrs('introduction')}>${escape(draft.introduction)}</p>` : ''}
          <a class="button" href="#contact"${attrs('action')}>${escape(action)}${arrow}</a>
        </div>
      </div>
    </section>`,
    contact: `<section class="section contact" id="contact"${attrs('contact', 'block')}>
      <div class="wrap contact-inner">
        <div>
          <h2${attrs('labels.contactTitle')}>${label('contactTitle', action)}</h2>
          ${draft.bookings ? `<p${attrs('labels.bookingIntro')}>${label('bookingIntro')}</p>` : ''}
        </div>
        ${
          preview
            ? `<div class="contact-form">${formFields}<button class="button" type="button"${editing ? '' : ' disabled'}${attrs('labels.submit')}>${label('submit')}${arrow}</button></div>`
            : `<form class="contact-form" method="post" action="${escape(options.submitPath!)}">
          ${options.submitted ? '<p class="notice" role="status">Thanks for reaching out. Your request has been received.</p>' : ''}
          ${options.notice ? `<p class="notice error" role="alert">${escape(options.notice)}</p>` : ''}
          <input type="hidden" name="token" value="${escape(options.token || '')}">
          <div hidden aria-hidden="true"><label>Leave this blank<input name="companyWebsite" tabindex="-1" autocomplete="off"></label></div>
          ${formFields}
          <button class="button" type="submit">${label('submit')} ${arrow}</button>
        </form>`
        }
      </div>
    </section>`,
  }
  const services = draft.services
    .map((service, i) =>
      service.name
        ? `<article${attrs('service.' + i, 'style')}>
      <h3${attrs('services.' + i + '.name')}>${escape(service.name)}</h3>
      ${service.description ? `<p${attrs('services.' + i + '.description')}>${escape(service.description)}</p>` : ''}
    </article>`
        : '',
    )
    .join('')
  if (services)
    blocks.services = `<section class="section wrap" id="services"${attrs('services', 'block')}>
    <h2${attrs('labels.servicesTitle')}>${label('servicesTitle')}</h2>
    <div class="services">${services}</div>
  </section>`
  if (draft.about)
    blocks.aboutBlock = `<section class="section about" id="about"${attrs('aboutBlock', 'block')}>
    <div class="wrap about-inner">
      <h2${attrs('labels.aboutTitle')}>${label('aboutTitle')}</h2>
      <p${attrs('about')}>${escape(draft.about)}</p>
    </div>
  </section>`
  draft.sections?.forEach((section, i) => {
    blocks['section.' + i] = `<section class="section wrap custom-section"${attrs('section.' + i, 'block')}>
      <h2${attrs('sections.' + i + '.heading')}>${escape(section.heading)}</h2>
      <p${attrs('sections.' + i + '.body')}>${escape(section.body)}</p>
    </section>`
  })
  const order = visualOrder(draft)
  const nav: Record<string, string> = {
    services: `<a href="#services"${attrs('labels.navServices')}>${label('navServices')}</a>`,
    aboutBlock: `<a href="#about"${attrs('labels.navAbout')}>${label('navAbout')}</a>`,
    contact: `<a href="#contact"${attrs('labels.navContact')}>${label('navContact')}</a>`,
  }
  return `<!doctype html>
<html lang="en" data-template="${theme}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="${escape(draft.introduction || draft.company)}">
  ${options.canonical ? `<link rel="canonical" href="${escape(options.canonical)}">` : ''}
  <title>${escape(company)}</title>
  <style>${websiteStyles}
  ${/^#[a-f0-9]{6}$/i.test(draft.heroColor || '') ? `:root[data-template] {--hero:${draft.heroColor};--hero-ink:${readableInk(draft.heroColor!)}}` : ''}
  ${/^#[a-f0-9]{6}$/i.test(draft.buttonColor || '') ? `html[data-template] .button {background:${draft.buttonColor};color:${readableInk(draft.buttonColor!)}}` : ''}
  .custom-section {border-top:1px solid var(--line);display:grid;gap:1.1rem;}
  .custom-section p {white-space:pre-wrap;max-width:64ch;line-height:1.65;}
  .field-label {color:inherit;font-weight:inherit;}
  .contact-inner > *, .paired > *, .button {min-width:0;max-width:100%;}
  ${styles('contact') ? `.section.contact {${styles('contact')}}` : ''}
  ${styles('labels.submit') ? `html[data-template] .contact-form .button {${styles('labels.submit')}}` : ''}
  ${editing ? '.button::after {content:"↗"} .footer a:last-child::after {content:" ↑"}' : ''}
  </style>
</head>
<body>
  <header class="masthead" id="top"${attrs('header', 'style')}>
    <div class="wrap nav">
      <a class="brand" href="#top"${attrs('company')}>${escape(company)}</a>
      <nav aria-label="Main navigation">
        ${order.map((id) => nav[id] ?? '').join('')}
      </nav>
    </div>
  </header>
  <main>
    ${order.map((id) => blocks[id]).join('\n    ')}
  </main>
  <footer class="wrap footer"${attrs('footer', 'style')}>
    <a href="#top"${attrs('labels.footerCompany')}>${label('footerCompany', company)}</a>
    <a href="#top"${attrs('labels.backToTop')}>${label('backToTop')}${editing ? '' : ' <span aria-hidden="true">↑</span>'}</a>
  </footer>
</body>
</html>`
}
