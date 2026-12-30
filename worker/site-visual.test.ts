import { expect, it } from 'vitest'
import { checkedVisual, visualOrder } from '../src/site-visual'
import { defaultWebsite, renderWebsite, type WebsiteDraft } from '../src/website-template'

const draft: WebsiteDraft = {
  ...defaultWebsite('Sample', 'owner'),
  headline: 'A <test>',
  bookings: true,
  services: [
    { name: '', description: '' },
    { name: 'Design', description: 'Brand' },
  ],
  sections: [{ heading: 'Q&A', body: 'Answers' }],
  visual: {
    labels: { submit: 'Ask <us>' },
    styles: {
      headline: { fontSize: 40, width: 80, align: 'center', color: '#123456' },
      'labels.submit': { background: '#ffffff' },
    },
    order: ['section.0', 'aboutBlock', 'hero'],
  },
}

it('keeps a single working form and identical styling and order while isolating the editor', () => {
  const preview = renderWebsite(draft, { editable: true })
  const published = renderWebsite(draft, {
    submitPath: '/landing/demo/submit',
    token: 'safe',
    editable: true,
  })
  expect(visualOrder(draft)).toEqual(['section.0', 'hero', 'services', 'contact'])
  expect(preview).toContain('data-edit="services.1.name"')
  expect(preview).toContain('data-block="section.0"')
  expect(preview).not.toContain('<form')
  for (const html of [preview, published]) {
    expect(html).toContain('↗')
    expect(html).toContain('↑')
    expect(html).toContain('We’ll confirm availability separately.')
    expect(html.indexOf('Q&amp;A')).toBeLessThan(html.indexOf('A &lt;test&gt;'))
    expect(html).toContain('Ask &lt;us&gt;')
    for (const rule of [
      'color:#123456',
      'background:#ffffff',
      'font-size:40px',
      'width:80%',
      'text-align:center',
    ])
      expect(html).toContain(rule)
  }
  expect(published).not.toMatch(/data-(edit|block|style)=|<script/)
  expect(published.match(/<form /g)).toHaveLength(1)
  expect(published).toContain('method="post" action="/landing/demo/submit"')
  expect(published).toContain('name="token" value="safe"')
  expect(renderWebsite({ ...draft, visual: undefined })).toContain('Send inquiry')
})

it('rejects unknown targets, CSS injection, duplicate blocks and invalid visual values', () => {
  for (const invalid of [
    { order: ['hero', 'hero'] },
    { order: ['header'] },
    { labels: { token: 'test' } },
    { labels: { submit: ' ' } },
    { styles: { 'section.8': {} } },
    { styles: { constructor: {} } },
    ...[
      { color: '#ffffff;position:fixed' },
      { background: '</style>' },
      { fontSize: 145 },
      { width: 19 },
      { align: 'invalid' },
      { opacity: 0 },
    ].map((headline) => ({ styles: { headline } })),
  ])
    expect(() => checkedVisual(invalid)).toThrow()
})
