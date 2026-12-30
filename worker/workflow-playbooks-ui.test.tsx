import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { emptyWorkspace, type PageProps } from '../src/model'
import PlaybookBuilder from '../src/PlaybookBuilder'
import {
  allNodes,
  insertNode,
  membershipPlaybook,
  newNode,
  newPlaybook,
  previewPlaybook,
  removeNode,
  shiftNode,
  type BranchNode,
} from '../src/workflow-playbooks'
import Workflows from '../src/Workflows'

const me: PageProps['me'] = {
  id: 'administrator',
  name: 'Owner',
  email: 'owner@example.org',
  role: 'admin',
  quotaGB: 1,
  active: true,
  access: [],
}
const page: PageProps = {
  data: { ...emptyWorkspace(), members: [me] },
  me,
  save: async () => true,
  refresh: async () => {},
  go: () => {},
  notify: () => {},
  section: 'Workflows',
  demo: true,
}
const builder = (playbook = newPlaybook(), who = me) =>
  renderToStaticMarkup(
    <PlaybookBuilder
      initial={playbook}
      page={{ ...page, me: who }}
      destinations={[]}
      ai={{ refuseless: false, openrouter: false, cheaperinference: false }}
      save={async () => {}}
      close={() => {}}
    />,
  )

it('opens playbooks for administrators and managers with the needed sections only', () => {
  const open = (who: PageProps['me']) =>
    renderToStaticMarkup(<Workflows {...page} me={who} describe={() => {}} openId="playbooks" />)
  expect(open(me)).toContain('Membership example')
  const manager = { ...me, role: 'manager' as const, access: ['Workflows', 'Contacts', 'Pipeline'] as const }
  expect(open({ ...manager, access: [...manager.access] })).toContain('Membership example')
  expect(open({ ...manager, access: ['Workflows'] })).not.toContain('Membership example')
  expect(open({ ...me, role: 'member', access: [...manager.access] })).not.toContain('Playbooks')
})

it('draws both branch paths, loops and approval holds', () => {
  const html = builder(membershipPlaybook(page.data))
  expect(html).toContain('aria-label="Yes path"')
  expect(html).toContain('aria-label="No path"')
  expect(html).toContain('aria-label="Repeated steps"')
  expect(html).toContain('Needs approval')
  expect(html).toContain('Ready to turn on after saving.')
})

it('edits steps inside the chosen path without changing the original', () => {
  const branch = newNode('branch') as BranchNode
  const [first, second] = [newNode('action'), newNode('wait')]
  const start = [branch]
  let steps = insertNode(start, branch.id, 'no', 0, first)
  steps = insertNode(steps, branch.id, 'no', 1, second)
  expect((shiftNode(steps, second.id, -1)[0] as BranchNode).no.map(({ id }) => id)).toEqual([
    second.id,
    first.id,
  ])
  expect((steps[0] as BranchNode).yes).toEqual([])
  expect(allNodes({ steps: removeNode(steps, first.id) })).toHaveLength(2)
  expect(branch.no).toEqual([])
})

it('previews later branches with the changes made by earlier steps', async () => {
  const contact = {
    id: 'a',
    name: 'Avery Chen',
    company: '',
    email: '',
    phone: '',
    smsConsent: false,
    emailConsent: false,
    notes: '',
  }
  const branch = {
    ...newNode('branch'),
    conditions: [{ field: 'contact.tag', op: 'has', value: 'VIP' }],
    yes: [{ ...newNode('action'), action: 'contact_note', text: 'Hi {{contact.firstName}}' }],
  } as BranchNode
  const trace = await previewPlaybook(
    { ...newPlaybook(), steps: [{ ...newNode('action'), target: 'vip' } as never, branch] },
    { refs: page.data, context: { contact }, loadItems: () => [] },
  )
  expect(trace.map((row) => row.detail)).toEqual([
    'Tagged Avery Chen “vip”.',
    'Conditions match.',
    'Added a note to Avery Chen.',
  ])
  expect(contact).not.toHaveProperty('tags')
})
