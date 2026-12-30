import { expect, it } from 'vitest'
import { defaultWebsite } from '../src/website-template'
import { visualOrder } from '../src/site-visual'
import { styleEdit, moveBlock, setText, removeItem } from '../src/site-design'

const draft = {
  ...defaultWebsite('Test', 'owner'),
  sections: [
    { heading: 'First', body: 'A' },
    { heading: 'Second', body: 'B' },
  ],
  services: [
    { name: 'One', description: 'A' },
    { name: 'Two', description: 'B' },
  ],
}
it('keeps styles and order with the surviving content after a deletion', () => {
  let d = moveBlock(draft, 'section.1', 0)
  for (const key of ['services.1.name', 'service.1', 'section.1', 'sections.1.heading'])
    d = styleEdit(d, key, { fontSize: 32 })
  d = styleEdit(d, 'sections.0.heading', { fontSize: 17 })
  d = removeItem(removeItem(d, 'sections', 0), 'services', 0)
  expect(visualOrder(d)[0]).toBe('section.0')
  expect(d.sections?.[0].heading).toBe('Second')
  expect(d.services[0].name).toBe('Two')
  expect(d.visual?.styles).toEqual(
    Object.fromEntries(
      ['services.0.name', 'service.0', 'section.0', 'sections.0.heading'].map((key) => [
        key,
        { fontSize: 32 },
      ]),
    ),
  )
})
it('keeps label overrides separate from page copy and excludes private fields', () => {
  const d = setText(draft, 'labels.footerCompany', 'New footer')
  expect(d.company).toBe('Test')
  expect(d.visual?.labels?.footerCompany).toBe('New footer')
  expect(setText(d, 'ownerId', 'other')).toBe(d)
  expect(styleEdit(d, '__proto__', { color: '#ffffff' })).toBe(d)
  expect(setText(d, 'sections.0.heading', 'x'.repeat(101)).sections?.[0].heading).toHaveLength(100)
})
