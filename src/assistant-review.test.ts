import { checkAppearanceScope, localAppearance } from './assistant'
import { describe, expect, it } from 'vitest'
import {
  changesOnly,
  selectReviewValues,
  undoCustomization,
  type AppearanceValues,
  type CustomizationUndo,
} from './assistant-review'
import { parseSuggestion } from './assistant'
import { emptyWorkspace } from './model'

const appearance: AppearanceValues = { accent: 'blue', theme: 'system', menu: 'auto' }
const pipeline = { id: 'pipeline', name: 'Reviewed pipeline' }
const stage = {
  id: 'stage',
  pipelineId: pipeline.id,
  name: 'New',
  outcome: 'open',
  color: '#123456',
} as const
const receipt: CustomizationUndo = {
  memberId: 'admin',
  before: { accent: 'default' },
  after: { accent: 'blue' },
  added: { pipelines: [pipeline], stages: [stage] },
}
const workspace = () => ({ ...emptyWorkspace(), pipelines: [pipeline], stages: [stage] })

describe('AI Studio customization review', () => {
  it('reviews only proposed preferences and ignores no-op differences', () => {
    const proposed = { accent: 'blue', menu: 'top' } as const
    expect(selectReviewValues(appearance, proposed)).toEqual({ accent: 'blue', menu: 'auto' })
    expect(changesOnly(appearance, proposed)).toEqual({ menu: 'top' })
  })

  it('preserves an explicit request to clear website sections', () => {
    const website = {
      headline: 'Example',
      introduction: 'Welcome',
      about: 'About us',
      action: 'Contact',
      services: [],
    }
    const parse = (copy: object) =>
      parseSuggestion(JSON.stringify({ reply: 'Review', website: copy }), workspace())
    expect(parse(website).website).not.toHaveProperty('sections')
    expect(parse({ ...website, sections: [] }).website).toHaveProperty('sections', [])
  })

  it('leaves unrelated pipelines and browser choices in place', () => {
    const other = { id: 'other', name: 'Unrelated' }
    const data = { ...workspace(), pipelines: [pipeline, other] }
    expect(undoCustomization(receipt, 'admin', data, { ...appearance, menu: 'side' })).toEqual({
      pipelines: [other],
      stages: [],
    })
  })

  it('rejects an undo after a reviewed setting or stage changes or a paged deal uses the stage', () => {
    expect(() => undoCustomization(receipt, 'other', workspace(), appearance)).toThrow(/person/)
    expect(() => undoCustomization(receipt, 'admin', workspace(), { ...appearance, accent: 'teal' })).toThrow(
      /appearance/,
    )
    const data = { ...workspace(), stages: [{ ...stage, name: 'Edited' }] }
    expect(() => undoCustomization(receipt, 'admin', data, appearance)).toThrow(/changed/)
    expect(() =>
      undoCustomization(receipt, 'admin', workspace(), appearance, { stage: { count: 1 } }),
    ).toThrow(/uses/)
  })
})

it('recognizes only compatible shortcuts and keeps the Missing details color local to its bar', () => {
  for (const input of ['Make the buttons light', 'Switch the menu to blue', 'Turn this violet'])
    expect(localAppearance(input, 'Overview')).toBeUndefined()
  expect(localAppearance('Switch to dark mode')?.appearance).toEqual({ theme: 'dark' })
  const input = 'Can you make this Missing details bar a more deep purple? Keep everything else blue.'
  const change = localAppearance(input, 'Overview')
  expect(change?.appearance).toEqual({ missingDetails: 'deep-purple' })
  expect(localAppearance(input, 'Pipeline')).toBeUndefined()
  expect(() =>
    checkAppearanceScope({ reply: 'Edit', appearance: { accent: 'violet' } }, input, 'Overview'),
  ).toThrow()
  expect(() => checkAppearanceScope(change!, input, 'Pipeline')).toThrow()
  expect(checkAppearanceScope(change!, input, 'Overview')).toEqual(change)
})
