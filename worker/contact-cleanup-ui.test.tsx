import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import ContactCleanup from '../src/ContactCleanup'
import { sample } from '../src/demo'
import type { PageProps } from '../src/model'

const data = sample().workspace
const admin = data.members.find((m) => m.role === 'admin')!
const view = (over: Partial<PageProps> = {}, selected?: string[]) =>
  renderToStaticMarkup(
    <ContactCleanup
      data={data}
      me={admin}
      demo={false}
      section="Contacts"
      save={async () => true}
      refresh={async () => {}}
      go={() => {}}
      notify={() => {}}
      close={() => {}}
      selected={selected}
      {...over}
    />,
  )

it('offers cleanup to administrators only, outside the sample', () => {
  expect(view()).toContain('Find contacts with')
  expect(view({ me: { ...admin, role: 'manager' } })).toContain('Ask an administrator')
  expect(view({ demo: true })).toContain('not available in the sample')
})
it('starts with the selected contacts and only offers to withdraw consent', () => {
  const html = view({}, ['a', 'b'])
  expect(html).toContain('Only the 2 contacts selected')
  expect(html).toContain('Withdraw email consent')
  expect(html).not.toMatch(/(grant|record) (email|sms) consent/i)
})
