import type { AppearancePatch, WebsiteCopy } from './assistant-review'
import { sameReviewValue } from './assistant-review'

const labels = {
  accent: 'Button accent',
  missingDetails: 'Missing details bar color',
  theme: 'Theme preference',
  menu: 'Navigation position',
  headline: 'Headline',
  introduction: 'Introduction',
  about: 'About',
  action: 'Call to action',
  heroColor: 'Hero color',
  services: 'Services',
  sections: 'Sections',
} as const

function ReviewValue({ value }: { value: WebsiteCopy[keyof WebsiteCopy] | string | undefined }) {
  if (value === 'deep-purple') return 'Deep purple'
  if (!Array.isArray(value)) return value || 'None'
  if (!value.length) return 'None'
  return (
    <ul>
      {value.map((item, index) => (
        <li key={index}>
          {'name' in item ? item.name : item.heading}
          <p>{'description' in item ? item.description : item.body}</p>
        </li>
      ))}
    </ul>
  )
}

export function AssistantReviewDiff({
  before,
  after,
}: {
  before: AppearancePatch & Partial<WebsiteCopy>
  after: AppearancePatch & Partial<WebsiteCopy>
}) {
  const keys = (Object.keys(after) as (keyof typeof labels)[]).filter(
    (key) => !sameReviewValue(before[key], after[key]),
  )
  if (!keys.length) return <p>These settings already match the proposal.</p>
  return (
    <>
      {keys.map((key) => (
        <div className="studio-step" key={key}>
          <b>{labels[key]}</b>
          <div>
            <small>Current</small>
            <ReviewValue value={before[key]} />
          </div>
          <div>
            <small>Proposed</small>
            <ReviewValue value={after[key]} />
          </div>
        </div>
      ))}
    </>
  )
}
