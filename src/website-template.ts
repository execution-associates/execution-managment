import type { Contact } from './model'
import { websiteStyles } from './website-public-style'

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

export interface WebsiteDraft {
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

export function renderWebsite(
  draft: WebsiteDraft,
  options: {
    submitPath?: string
    token?: string
    submitted?: boolean
    canonical?: string
    notice?: string
  } = {},
) {
  const escape = escapeHtml
  const company = escape(draft.company || 'Your company')
  const headline = escape(draft.headline || draft.company || 'Your website')
  const action = escape(draft.action || 'Get in touch')
  const theme = websiteTemplates.find((template) => template.id === draft.template)?.id || 'studio'
  const services = draft.services.filter((service) => service.name)
  const preview = !options.submitPath
  const formFields = `
    <div class="paired">
      <label>Name<input name="name" autocomplete="name" maxlength="${websiteLimits.name}" required></label>
      <label>Email<input name="email" type="email" autocomplete="email" maxlength="${websiteLimits.email}" required></label>
    </div>
    <label>Phone <span>(optional)</span><input name="phone" type="tel" autocomplete="tel" maxlength="${websiteLimits.phone}"></label>
    ${
      draft.bookings
        ? `<fieldset>
      <legend>Request an appointment <span>(optional)</span></legend>
      <p>Choose a preferred start time in ${escape(draft.timeZone.replaceAll('_', ' '))}. We’ll confirm availability separately.</p>
      <div class="paired">
        <label>Preferred date<input type="date" name="date"></label>
        <label>Preferred time<input type="time" name="time"></label>
      </div>
    </fieldset>`
        : ''
    }
    <label>How can we help?<textarea name="message" rows="4" maxlength="${websiteLimits.message}"></textarea></label>
    ${draft.privacy ? `<p class="privacy">${escape(draft.privacy)}</p>` : ''}
  `
  const order = isWebsiteSectionOrder(draft.sectionOrder) ? draft.sectionOrder : websiteSectionOrder
  const nav: Partial<Record<WebsiteSection, string>> = {
    services: services.length ? '<a href="#services">Services</a>' : '',
    about: draft.about ? '<a href="#about">About</a>' : '',
    contact: '<a href="#contact">Contact</a>',
  }
  const blocks: Record<WebsiteSection, string> = {
    hero: `<section class="hero">
      <div class="wrap hero-inner">
        <div class="hero-copy">
          ${draft.location ? `<p class="location">${escape(draft.location)}</p>` : ''}
          <h1>${headline}</h1>
          ${draft.introduction ? `<p class="intro">${escape(draft.introduction)}</p>` : ''}
          <a class="button" href="#contact">${action}<span aria-hidden="true">↗</span></a>
        </div>
      </div>
    </section>`,
    services: services.length
      ? `<section class="section wrap" id="services">
      <h2>What we do</h2>
      <div class="services">${services
        .map(
          (service) => `<article>
        <h3>${escape(service.name)}</h3>
        ${service.description ? `<p>${escape(service.description)}</p>` : ''}
      </article>`,
        )
        .join('')}</div>
    </section>`
      : '',
    about: draft.about
      ? `<section class="section about" id="about">
      <div class="wrap about-inner">
        <h2>About us</h2>
        <p>${escape(draft.about)}</p>
      </div>
    </section>`
      : '',
    custom: (draft.sections || [])
      .map(
        (s) =>
          `<section class="section wrap custom-section"><h2>${escape(s.heading)}</h2><p>${escape(s.body)}</p></section>`,
      )
      .join(''),
    contact: `<section class="section contact" id="contact">
      <div class="wrap contact-inner">
        <div>
          <h2>${action}</h2>
          ${draft.bookings ? '<p>Send an inquiry or request an appointment.</p>' : ''}
        </div>
        ${
          preview
            ? `<div class="contact-form"><fieldset disabled>${formFields}<button class="button" disabled>Send inquiry</button></fieldset></div>`
            : `
        <form class="contact-form" method="post" action="${escape(options.submitPath!)}">
          ${options.submitted ? '<p class="notice" role="status">Thanks for reaching out. Your request has been received.</p>' : ''}
          ${options.notice ? `<p class="notice error" role="alert">${escape(options.notice)}</p>` : ''}
          <input type="hidden" name="token" value="${escape(options.token || '')}">
          <div hidden aria-hidden="true"><label>Leave this blank<input name="companyWebsite" tabindex="-1" autocomplete="off"></label></div>
          ${formFields}
          <button class="button" type="submit">Send inquiry <span aria-hidden="true">↗</span></button>
        </form>`
        }
      </div>
    </section>`,
  }
  return `<!doctype html>
<html lang="en" data-template="${theme}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="${escape(draft.introduction || draft.company)}">
  ${options.canonical ? `<link rel="canonical" href="${escape(options.canonical)}">` : ''}
  <title>${company}</title>
  <style>${websiteStyles}
  ${/^#[a-f0-9]{6}$/i.test(draft.heroColor || '') ? `:root[data-template] {--hero:${draft.heroColor};--hero-ink:${readableInk(draft.heroColor!)}}` : ''}
  ${/^#[a-f0-9]{6}$/i.test(draft.buttonColor || '') ? `html[data-template] .button {background:${draft.buttonColor};color:${readableInk(draft.buttonColor!)}}` : ''}
  .custom-section {border-top:1px solid var(--line);display:grid;gap:1.1rem;}
  .custom-section p {white-space:pre-wrap;max-width:64ch;line-height:1.65;}
  </style>
</head>
<body>
  <header class="masthead" id="top">
    <div class="wrap nav">
      <a class="brand" href="#top">${company}</a>
      <nav aria-label="Main navigation">
        ${order.map((section) => nav[section] ?? '').join('\n')}
      </nav>
    </div>
  </header>
  <main>
    ${order.map((section) => blocks[section]).join('\n')}
  </main>
  <footer class="wrap footer"><a href="#top">${company}</a><a href="#top">Back to top <span aria-hidden="true">↑</span></a></footer>
</body>
</html>`
}
